export function mockSheets({ onRead = () => {}, failure = () => null } = {}) {
  const sheets = ['DES 26', 'NOV 26'].map(title => ({ properties: { title, gridProperties: { rowCount: 30 } } }));
  const titleFor = range => range.includes('DES 26') ? 'DES 26' : 'NOV 26';
  const rowsFor = (channel, title) => {
    const date = title === 'DES 26' ? '1 Desember 2026' : '1 November 2026';
    if (channel === 'WhatsApp') return [['730', date, 'Fixture', '', '', 'Atasan', 'Ivory', 'L', '2']];
    return [['730', 'fixture-order', date, 'Fixture', 'Atasan', 'Ivory', 'L', '2']];
  };
  function read(params, options) {
    if (options?.retry !== false) throw new Error('Implicit retries must be disabled');
    onRead(params);
    const error = failure(params); if (error) throw error;
  }
  return { spreadsheets: {
    async get(params, options) {
      read(params, options);
      if (!params.ranges) return { data: { sheets } };
      return { data: { sheets: params.ranges.map(range => ({
        properties: { title: titleFor(range) }, merges: [],
        data: [{ rowData: rowsFor(params.spreadsheetId, titleFor(range)).map(row => ({ values: row.map(() => ({
          effectiveFormat: { backgroundColor: { red: 1, green: 1, blue: 1 } }
        })) })) }]
      })) } };
    },
    values: { async batchGet(params, options) {
      read(params, options);
      return { data: { valueRanges: params.ranges.map(range => ({ range, values: rowsFor(params.spreadsheetId, titleFor(range)) })) } };
    } }
  } };
}
export function apiError(status, reason) {
  return { response: { status, data: { error: reason === 'invalid_grant' ? reason : { errors: [{ reason }] } } } };
}
