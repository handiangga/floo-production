import { createHash } from 'node:crypto';
import { SheetsStore } from './sheetsStore.js';
import { createSheetsGateway, sheetsFailure } from './sheetsGateway.js';
import { readChannelPeriods } from './sheetReader.js';
import { sheetsLog } from './sheetsTelemetry.js';

const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const messages = {
  invalid_grant: 'Otorisasi Google Sheets perlu diperbarui oleh pengelola.',
  unauthorized: 'Autentikasi Google Sheets ditolak.',
  forbidden: 'Izin membaca spreadsheet ditolak. Periksa akses akun sumber.',
  quota: 'Kuota baca Google Sheets sedang dibatasi.',
  timeout: 'Pembacaan Google Sheets melewati batas waktu.',
  network: 'Koneksi ke Google Sheets terganggu.',
  unavailable: 'Sinkronisasi Google Sheets belum tersedia.',
  upstream: 'Google Sheets sedang mengalami gangguan.'
};

export function createSheetsSync({ root, sheetIds, clientFactory, credentialIdentity,
  ttlMs = 60000, metadataTtlMs = 600000, now = Date.now,
  log = sheetsLog, gatewayOptions = {} }) {
  const store = new SheetsStore(root);
  const authKey = hash(credentialIdentity);
  const request = createSheetsGateway({ store, authKey, now, log, ...gatewayOptions });
  const flights = new Map();
  const keyFor = (channel, id) => hash(channel + ':' + id);
  function singleFlight(key, fn) {
    if (flights.has(key)) log({event:'sheets_deduplicated'});
    if (!flights.has(key)) flights.set(key, Promise.resolve().then(fn).finally(() => flights.delete(key)));
    return flights.get(key);
  }
  async function channelSources(channel, id, periods, force) {
    const key = keyFor(channel, id);
    return singleFlight(key + ':' + [...periods].sort().join(',') + ':' + force, () =>
      store.locked('channel-' + key, async () => {
        const started = now();
        const entries = Object.fromEntries(await Promise.all(periods.map(async period => [period, await store.read('source-' + key + '-' + period)])));
        const needed = periods.filter(period => {
          const entry = entries[period];
          // A manual refresh never bypasses error cooldowns or authentication blocks.
          if (entry && entry.authKey !== authKey) return true;
          return !(entry?.retryAt > now()) && (!entry || !entry.value || (force ? entry.lastAttempt < started - 1000 : now() - entry.lastSuccess >= ttlMs));
        });
        log({ event: needed.length ? 'sheets_cache_miss' : 'sheets_cache_hit', channel, periods });
        if (needed.length) {
          try {
            if (!id) throw new Error('Source not configured');
            const sheets = clientFactory();
            let meta = await store.read('meta-' + key);
            if (!meta || now() - meta.at >= metadataTtlMs) {
              const response = await request('metadata.get', () => sheets.spreadsheets.get({
                spreadsheetId: id, fields: 'sheets(properties(title,gridProperties(rowCount)))'
              }, { timeout: 10000, retry: false }));
              meta = { at: now(), sheets: response.data.sheets || [] };
              await store.write('meta-' + key, meta);
            }
            const sources = await readChannelPeriods(sheets, id, channel, needed, meta.sheets, request);
            for (const period of needed) {
              // A disappeared tab is not evidence that previously synced orders were deleted.
              if (sources[period].missingTab && entries[period]?.value && !entries[period].value.missingTab) {
                entries[period] = { ...entries[period], lastAttempt: now(), error: 'missing_tab', retryAt: now() + 60000 };
              } else {
                entries[period] = { value: sources[period], authKey, lastSuccess: now(), lastAttempt: now() };
              }
              await store.write('source-' + key + '-' + period, entries[period]);
              log({ event: 'sheets_sync', channel, period, status: entries[period].error ? 'stale' : 'success',
                durationMs: now() - started, lastSuccessAt: new Date(entries[period].lastSuccess).toISOString() });
            }
          } catch (error) {
            const kind = sheetsFailure(error);
            for (const period of needed) {
              entries[period] = { ...entries[period], authKey, lastAttempt: now(), error: kind,
                retryAt: now() + (['invalid_grant', 'unauthorized', 'forbidden'].includes(kind) ? 300000 : 60000) };
              await store.write('source-' + key + '-' + period, entries[period]);
            }
            log({ event: 'sheets_sync', channel, status: 'failed', kind, durationMs: now() - started });
          }
        }
        return periods.map(period => {
          const entry = entries[period];
          const value = entry?.value;
          const error = entry?.error;
          const stale = Boolean(value && error);
          if(stale) log({event:'sheets_stale_fallback',channel,period,lastSuccessAt:new Date(entry.lastSuccess).toISOString()});
          return {
            period, ...value, items: value?.items || [],
            warning: error ? `${channel} (${period}): ${error === 'missing_tab' ? 'Tab sumber hilang.' : messages[error] || messages.unavailable} ${value ? 'Data terakhir tetap ditampilkan.' : 'Belum ada data tersimpan.'}` : value?.warning,
            sync: { channel, period, status: !value ? 'unavailable' : error ? 'stale' : value.missingTab ? 'missing' : 'fresh',
              stale, errorCode: error || null, lastSuccessAt: value && !value.missingTab ? new Date(entry.lastSuccess).toISOString() : null,
              lastAttemptAt: entry?.lastAttempt ? new Date(entry.lastAttempt).toISOString() : null }
          };
        });
      })
    );
  }
  async function get(period, { includeBacklog = false, force = false } = {}) {
    const [year, month] = period.split('-').map(Number);
    const periods = [period];
    if (includeBacklog) periods.push(new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7));
    const channels = await Promise.all(Object.entries(sheetIds).map(async ([channel, id]) => {
      try { return await channelSources(channel, id, periods, force); }
      catch {
        // A lock timeout must still serve persisted last-known-good data.
        const key = keyFor(channel, id);
        return Promise.all(periods.map(async sourcePeriod => {
          const cached = await store.read('source-' + key + '-' + sourcePeriod).catch(() => null);
          if(cached?.value) log({event:'sheets_stale_fallback',channel,period:sourcePeriod,lastSuccessAt:new Date(cached.lastSuccess).toISOString()});
          return { ...cached?.value, period: sourcePeriod, items: cached?.value?.items || [],
            warning: `${channel}: penyimpanan sinkronisasi sibuk. ${cached?.value ? 'Data terakhir tetap ditampilkan.' : 'Data belum tersedia.'}`,
            sync: { channel, period: sourcePeriod, status: cached?.value ? 'stale' : 'unavailable', stale: Boolean(cached?.value), errorCode: 'storage',
              lastSuccessAt: cached?.value && !cached.value.missingTab ? new Date(cached.lastSuccess).toISOString() : null } };
        }));
      }
    }));
    const sources = channels.flat();
    const items = sources.flatMap(source => source.items
      .filter(item => source.period === period || (!item.shipped && !item.cancelled && !item.emptyPackage))
      .map(item => ({ ...item, key: `${source.period}:${item.key}`, sourcePeriod: source.period })));
    items.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.key.localeCompare(b.key));
    const current = sources.filter(source => source.period === period);
    const timestamps = sources.map(source => source.sync.lastSuccessAt).filter(Boolean).sort();
    return {
      month: period, items, warnings: [...new Set(sources.filter(source => !(source.period !== period && source.missingTab)).map(source => source.warning).filter(Boolean))],
      sync: sources.map(source => source.sync), hasData: sources.some(source => ['fresh', 'stale'].includes(source.sync.status)),
      availablePeriods: [...new Set(current.flatMap(source => source.availablePeriods || []))].sort().reverse(),
      tabs: current.map(source => ({ channel: source.sync.channel, tab: source.tab || null })),
      updatedAt: timestamps[0] || null
    };
  }
  async function refresh(period, options) {
    const allowed = await store.locked('manual-refresh', async () => {
      const previous = await store.read('manual-refresh');
      if (previous?.until > now()) return false;
      await store.write('manual-refresh', { until: now() + 60000 });
      return true;
    });
    return { ...await get(period, { ...options, force: allowed }), refresh: { accepted: allowed, cooldownSeconds: 60 } };
  }
  return { get, refresh };
}
