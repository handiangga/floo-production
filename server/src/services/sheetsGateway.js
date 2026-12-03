import { delay } from './sheetsStore.js';
import { sheetsLog } from './sheetsTelemetry.js';

export function sheetsFailure(error) {
  const data = error?.response?.data;
  const status = Number(error?.response?.status || error?.status || error?.code);
  const reason = data?.error?.errors?.[0]?.reason;
  if (data?.error === 'invalid_grant' || error?.message === 'invalid_grant') return 'invalid_grant';
  if (status === 429 || ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded'].includes(reason)) return 'quota';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (['ETIMEDOUT', 'ECONNABORTED', 'ABORT_ERR'].includes(error?.code)) return 'timeout';
  if (['ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(error?.code)) return 'network';
  if (status >= 500) return 'upstream';
  return error?.kind || 'unavailable';
}

export class SheetsFailure extends Error {
  constructor(kind) { super(kind); this.kind = kind; }
}

export function createSheetsGateway({ store, authKey, now = Date.now, sleep = delay, random = Math.random,
  log = sheetsLog, maxRetries = 2, limit = 30 }) {
  // A hard ceiling even when someone accidentally configures a higher value.
  limit = Number.isFinite(Number(limit)) ? Math.min(30, Math.max(1, Math.floor(Number(limit)))) : 30;
  maxRetries = Math.min(2, Math.max(0, Math.floor(Number(maxRetries)) || 0));
  async function admit() {
    return store.locked('read-quota', async () => {
      const state = await store.read('read-quota') || { reads: [] };
      const time = now();
      const circuit = await store.read('auth-' + authKey);
      if (circuit?.blocked || circuit?.until > time) throw new SheetsFailure(circuit.kind);
      if (state.cooldownUntil > time) throw new SheetsFailure('quota');
      state.reads = state.reads.filter(timestamp => timestamp > time - 60000);
      if (state.reads.length >= limit) { log({ event: 'sheets_rate_limited', count: state.reads.length }); throw new SheetsFailure('quota'); }
      state.reads.push(time);
      await store.write('read-quota', state);
      log({ event: 'sheets_read', countLastMinute: state.reads.length });
    });
  }
  return async function request(operation, fn) {
    for (let attempt = 0; ; attempt++) {
      await admit();
      try { return await fn(); }
      catch (error) {
        const kind = sheetsFailure(error);
        log({ event: 'sheets_error', operation, kind, attempt });
        if (kind === 'invalid_grant' || kind === 'unauthorized') {
          await store.write('auth-' + authKey, { kind, blocked: kind === 'invalid_grant', until: now() + 300000 });
        }
        const retryable = ['quota', 'network', 'timeout', 'upstream'].includes(kind);
        if (!retryable || attempt >= maxRetries) {
          if (kind === 'quota') await store.locked('read-quota', async () => {
            const state = await store.read('read-quota') || { reads: [] };
            await store.write('read-quota', { ...state, cooldownUntil: now() + 60000 });
          });
          throw new SheetsFailure(kind);
        }
        const retryAfter = Math.min(60000, Math.max(0, Number(error?.response?.headers?.['retry-after']) * 1000 || 0));
        const waitMs = Math.max(retryAfter, Math.min(8000, 1000 * 2 ** attempt + Math.floor(random() * 1000)));
        log({ event: 'sheets_retry', operation, retry: attempt + 1, waitMs });
        await sleep(waitMs);
      }
    }
  };
}
