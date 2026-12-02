import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';
import { AppError } from '../utils/appError.js';
import { getSheetsClient } from './googleSheets.js';
import { createSheetsSync } from './sheetsSync.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../.runtime/sheets');
const sync = createSheetsSync({
  root: env.sheetsCacheDir || root,
  ttlMs: env.sheetsCacheTtlMs,
  sheetIds: env.sheetIds,
  clientFactory: getSheetsClient,
  credentialIdentity: JSON.stringify([env.clientId, env.clientSecret, env.refreshToken, env.sheetsServiceAccount])
});

async function load(operation, period, options) {
  if (!Object.values(env.sheetIds).some(Boolean)) throw new AppError('ID spreadsheet belum dikonfigurasi', 503, { expose: true });
  const result = await sync[operation](period, options);
  if (!result.hasData && result.sync.every(source => source.status === 'unavailable')) {
    throw new AppError(result.warnings.join(' | ') || 'Sinkronisasi Google Sheets belum tersedia', 503, { expose: true });
  }
  return result;
}
export const getOrdersForPeriod = (period, options) => load('get', period, options);
export const refreshOrdersForPeriod = (period, options) => load('refresh', period, options);
