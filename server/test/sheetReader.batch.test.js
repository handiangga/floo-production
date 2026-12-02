import assert from 'node:assert/strict';
import test from 'node:test';
import { readChannelPeriods } from '../src/services/sheetReader.js';
import { mapRows } from '../src/utils/orders.js';

test('batch values and colours produce exactly the existing parser result, including merged express/status rows', async () => {
  const cell = (formattedValue, backgroundColor = { red: 1, green: 1, blue: 1 }) => ({ formattedValue, effectiveFormat: { backgroundColor } });
  const orange = { red: 1, green: .43, blue: 0 };
  const purple = { red: .82, green: .63, blue: .72 };
  const red = { red: 1 };
  const rows = [
    { values: ['1', 'fixture-1', '1 Desember', 'Fixture', 'Atasan', 'Ivory', 'L', '2', '', '', 'fjr1/12'].map(value => cell(value, orange)) },
    { values: ['', '', '', '', 'Rok', 'Ivory', 'L', '1'].map(value => cell(value)) },
    { values: ['2', 'fixture-2', '2 Desember', 'Fixture', 'Hijab payet', 'Rose', '', '1'].map(value => cell(value, purple)) },
    { values: ['3', 'fixture-3', '2 Desember', 'Fixture', 'Atasan', 'Rose', '', '1'].map(value => cell(value, red)) }
  ];
  const merges = [{ startRowIndex: 0, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 4 }];
  const mock = { spreadsheets: {
    values: { batchGet: async () => ({ data: { valueRanges: [{ values: rows.map(row => row.values.map(c => c.formattedValue)) }] } }) },
    get: async () => ({ data: { sheets: [{ properties: { title: 'DESEMBER' }, merges,
      data: [{ rowData: rows.map(row => ({ values: row.values.map(({ formattedValue, ...format }) => format) })) }] }] } })
  } };
  const source = await readChannelPeriods(mock, 'fixture', 'Shopee', ['2026-12'], [{ properties: { title: 'DESEMBER' } }], (_, fn) => fn());
  assert.deepEqual(source['2026-12'].items, mapRows(rows, 'Shopee', 2026, merges));
  assert.equal(source['2026-12'].items[1].express, true);
  assert.equal(source['2026-12'].items[2].shipped, true);
  assert.equal(source['2026-12'].items[3].cancelled, true);
});

test('missing format response is an error instead of silently resetting shipment status', async () => {
  const mock = { spreadsheets: {
    values: { batchGet: async () => ({ data: { valueRanges: [{ values: [['fixture']] }] } }) },
    get: async () => ({ data: { sheets: [] } })
  } };
  await assert.rejects(readChannelPeriods(mock, 'fixture', 'Shopee', ['2026-12'], [{ properties: { title: 'DESEMBER' } }], (_, fn) => fn()), /Incomplete/);
});
