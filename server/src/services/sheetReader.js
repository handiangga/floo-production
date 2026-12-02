import { monthNames, abbrev, mapRows } from '../utils/orders.js';
export function selectMonthTab(titles, month, year){
 const monthName=monthNames[month-1], monthAbbrev=abbrev[month-1], fullYear=String(year), shortYear=fullYear.slice(-2);
 const normalize = title => title.toUpperCase().trim().replace(/[\s_-]+/g, '');
 const names = [monthName, monthAbbrev];
 const datedNames = names.flatMap(name => [name + fullYear, name + shortYear]);
 return titles.find(title => datedNames.includes(normalize(title)))
   || titles.find(title => names.includes(normalize(title)))
   || null;
}
export function availablePeriodsFor(sheetMetadata, year) {
 const titles=sheetMetadata.map(x=>x.properties.title);
 const availablePeriods = [];
 for (const candidateYear of [year, year - 1]) {
   for (let candidateMonth = 1; candidateMonth <= 12; candidateMonth++) {
     const title = selectMonthTab(titles, candidateMonth, candidateYear);
     if (title && (candidateYear === year || /\d/.test(title))) {
       availablePeriods.push(`${candidateYear}-${String(candidateMonth).padStart(2, '0')}`);
     }
   }
 }
 return availablePeriods;
}

export async function readChannelPeriods(sheets, id, channel, periods, metadata, request) {
 const targets = periods.map(period => {
   const [year, month] = period.split('-').map(Number);
   const title = selectMonthTab(metadata.map(x => x.properties.title), month, year);
   const rows = Math.min(metadata.find(x => x.properties.title === title)?.properties?.gridProperties?.rowCount || 5000, 12000);
   return { period, year, month, title, range: title ? `'${title.replace(/'/g, "''")}'!A1:Q${rows}` : null };
 });
 const ranges = targets.filter(x => x.range).map(x => x.range);
 let values = [], formats = [];
 if (ranges.length) {
   // values.batchGet cannot return cell colours/merges, which encode business statuses.
   const valueResponse = await request('values.batchGet', () => sheets.spreadsheets.values.batchGet({
     spreadsheetId: id, ranges, valueRenderOption: 'FORMATTED_VALUE'
   }, { timeout: 10000, retry: false }));
   values = valueResponse.data.valueRanges || [];
   if (values.length !== ranges.length) throw new Error('Incomplete Sheets values response');
   const formatResponse = await request('formats.get', () => sheets.spreadsheets.get({
     spreadsheetId: id, ranges, includeGridData: true,
     fields: 'sheets(properties(title),merges,data(startRow,startColumn,rowData(values(effectiveFormat(backgroundColor,backgroundColorStyle),userEnteredFormat(backgroundColor,backgroundColorStyle)))))'
   }, { timeout: 10000, retry: false }));
   formats = formatResponse.data.sheets || [];
 }
 let index = 0;
 return Object.fromEntries(targets.map(({ period, year, month, title }) => {
   const availablePeriods = availablePeriodsFor(metadata, year);
   if (!title) return [period, { items: [], tab: null, missingTab: true, availablePeriods,
     warning: `${channel}: tab bulan ${monthNames[month - 1]} ${year} tidak ditemukan` }];
   const data = values[index++]?.values || [];
   const format = formats.find(sheet => sheet.properties?.title === title);
   // Never silently interpret a missing format response as regular/unshipped orders.
   if (!format) throw new Error('Incomplete Sheets format response');
   const formatRows = format.data?.[0]?.rowData || [];
   const rows = data.map((row, rowIndex) => ({ values: row.map((value, colIndex) => ({
     ...formatRows[rowIndex]?.values?.[colIndex], formattedValue: String(value ?? '')
   })) }));
   return [period, { items: mapRows(rows, channel, year, format.merges || []), tab: title, availablePeriods }];
 }));
}
