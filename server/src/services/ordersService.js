import { env } from '../config/env.js';
import { AppError } from '../utils/appError.js';
import { getSheetsClient } from './googleSheets.js';
import { loadSource } from './sheetReader.js';

async function loadChannel(sheets, [channel, spreadsheetId], month, year) {
  try {
    return await loadSource(sheets, spreadsheetId, channel, month, year);
  } catch (error) {
    console.error('Sheet source failed:', { channel, message: error.message });
    return { items: [], warning: `${channel}: ${error.message}`, tab: null };
  }
}

function sourceItems(source, period) {
  return source.items.map(item => ({ ...item, key: `${period}:${item.key}`, sourcePeriod: period }));
}

export async function getOrdersForPeriod(period, { includeBacklog = false } = {}) {
  const [year, month] = period.split('-').map(Number);
  const configuredSources = Object.entries(env.sheetIds);
  if (!configuredSources.some(([, id]) => id)) throw new AppError('ID spreadsheet belum dikonfigurasi', 503);
  const sheets = getSheetsClient();
  const sources = await Promise.all(configuredSources.map(source => loadChannel(sheets, source, month, year)));
  const items = sources.flatMap(source => sourceItems(source, period));
  const warnings = sources.flatMap(source => source.warning ? [source.warning] : []);
  if (includeBacklog) {
    const previousPeriod = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
    const [previousYear, previousMonth] = previousPeriod.split('-').map(Number);
    const previousSources = await Promise.all(configuredSources.map(source =>
      loadChannel(sheets, source, previousMonth, previousYear)
    ));
    for (const source of previousSources) {
      items.push(...sourceItems(source, previousPeriod).filter(item => !item.shipped && !item.cancelled && !item.emptyPackage));
      if (source.warning && !source.missingTab) warnings.push(source.warning);
    }
  }
  items.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.key.localeCompare(b.key));
  return {
    month: period, items, warnings: [...new Set(warnings)],
    availablePeriods: [...new Set(sources.flatMap(source => source.availablePeriods || []))].sort().reverse(),
    tabs: sources.map((source, index) => ({ channel: configuredSources[index][0], tab: source.tab || null })),
    updatedAt: new Date().toISOString(),
  };
}
