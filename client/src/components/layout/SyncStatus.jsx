import { Check, ChevronDown, CircleAlert, CircleHelp, CircleX } from 'lucide-react';

const validDate = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value) : null;
const time = value => validDate(value)?.toLocaleTimeString('id-ID', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Jakarta'
}) + ' WIB';
const fullTime = value => validDate(value)?.toLocaleString('id-ID', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta'
}) + ' WIB';
const oldestSuccess = sources => sources.map(source => validDate(source.lastSuccessAt))
  .filter(Boolean).sort((a, b) => a - b)[0]?.toISOString();
const periodName = period => /^\d{4}-(0[1-9]|1[0-2])$/.test(period || '')
  ? new Date(`${period}-01T00:00:00Z`).toLocaleDateString('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  : 'Periode belum diketahui';
const labels = { fresh: 'Tersinkron', stale: 'Data terakhir (stale)', unavailable: 'Belum tersedia', missing: 'Tab tidak tersedia' };
const disruptions = {
  invalid_grant: 'Izin Google Sheets perlu diperbarui oleh pengelola.',
  unauthorized: 'Akses sumber perlu diperiksa oleh pengelola.',
  forbidden: 'Izin membaca sumber perlu diperiksa oleh pengelola.',
  quota: 'Pembaruan sumber sedang dibatasi. Aplikasi akan mencoba kembali secara berkala.',
  timeout: 'Sumber belum merespons tepat waktu.',
  network: 'Koneksi ke sumber sedang terganggu.',
  upstream: 'Layanan sumber sedang mengalami gangguan.',
  storage: 'Penyimpanan sinkronisasi sedang sibuk.',
  missing_tab: 'Tab periode ini tidak tersedia pada sumber.'
};

export default function SyncStatus({ sources = [] }) {
  if (!sources.length) return null;
  const channels = [...new Set(sources.map(source => source.channel))].map(channel => ({
    channel, periods: sources.filter(source => source.channel === channel)
  }));
  const healthy = sources.every(source => source.status === 'fresh');
  const partial = sources.some(source => ['unavailable', 'missing'].includes(source.status) || !labels[source.status]);
  const lastSuccess = oldestSuccess(sources);

  return <section className="sync-status no-print" aria-label="Status sinkronisasi sumber">
    {!healthy && <div className="sync-notices" role="status" aria-live="polite">
      {channels.filter(({ periods }) => periods.some(source => source.status !== 'fresh')).map(({ channel, periods }) => {
        const unavailable = periods.some(source => source.status === 'unavailable' || !labels[source.status]);
        const stale = periods.filter(source => source.status === 'stale');
        const missing = periods.filter(source => source.status === 'missing');
        const last = oldestSuccess(stale);
        const Icon = unavailable ? CircleX : stale.length ? CircleAlert : CircleHelp;
        return <div className={`sync-notice ${unavailable ? 'sync-notice-error' : 'sync-notice-warning'}`} key={channel}>
          <Icon size={16} aria-hidden="true" />
          <p>{unavailable
            ? <>Sinkronisasi {channel} belum tersedia. Sebagian periode belum memiliki data tersimpan.</>
            : stale.length > 0 && <>Sinkronisasi {channel} terganggu. Menampilkan data terakhir{last ? <> yang berhasil diperbarui pukul {time(last)}</> : ' yang tersimpan'}.</>}
            {missing.length > 0 && <> Tab {channel} untuk {missing.map(source => periodName(source.period)).join(', ')} tidak tersedia.</>}
          </p>
        </div>;
      })}
      {partial && <p className="sync-partial">Data belum lengkap. Angka dashboard merupakan data parsial.</p>}
    </div>}
    <details className="sync-disclosure">
      <summary>
        <span className={`sync-summary-label ${healthy ? 'sync-summary-healthy' : ''}`}>
          {healthy ? <Check size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
          {healthy ? 'Semua sumber tersinkron' : 'Detail sinkronisasi sumber'}
        </span>
        <span className="sync-summary-time">Terakhir berhasil: {lastSuccess
          ? <time dateTime={lastSuccess} title={fullTime(lastSuccess)}>{time(lastSuccess)}</time>
          : 'Belum ada'}</span>
        <ChevronDown className="sync-chevron" size={15} aria-hidden="true" />
      </summary>
      <div className="sync-channel-list">
        {channels.map(({ channel, periods }) => <div className="sync-channel" key={channel}>
          <h3>{channel}</h3>
          <dl>{periods.map(source => <div className="sync-period" key={source.period}>
            <dt>{periodName(source.period)}</dt>
            <dd>
              <span className={`sync-source-state sync-source-${labels[source.status] ? source.status : 'unavailable'}`}>{labels[source.status] || 'Belum tersedia'}</span>
              <small>Terakhir berhasil: {validDate(source.lastSuccessAt)
                ? <time dateTime={source.lastSuccessAt}>{fullTime(source.lastSuccessAt)}</time>
                : 'Belum ada sinkronisasi berhasil'}</small>
              {source.status !== 'fresh' && <small className="sync-source-note">{source.status === 'missing'
                ? 'Tab periode ini tidak tersedia pada sumber.'
                : disruptions[source.errorCode] || 'Pembaruan sumber belum berhasil. Pengelola dapat memeriksa koneksi dan izin sumber.'}</small>}
            </dd>
          </div>)}</dl>
        </div>)}
      </div>
    </details>
  </section>;
}
