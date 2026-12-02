import assert from 'node:assert/strict';
import test from 'node:test';
import { itemsForPeriod, orderSummary } from '../../client/src/utils/orderSummary.js';

test('monthly production totals exclude backlog for December, November, October and year rollover', () => {
  const items = [
    { sourcePeriod: '2026-09', qty: 200, category: 'Atasan' },
    { sourcePeriod: '2026-10', qty: 4, category: 'Rok' },
    { sourcePeriod: '2026-11', qty: 269, category: 'Kemeja' },
    // The tab defines the reporting period even if the entered date is incorrect.
    { sourcePeriod: '2026-12', date: '2026-11-01', qty: 65, category: 'Atasan' },
    { sourcePeriod: '2026-12', qty: 12, category: 'Jilbab & Slendang' },
    { sourcePeriod: '2027-01', qty: 2, category: 'Rok' }
  ];
  assert.equal(orderSummary(items).production, 540);
  for (const [period, expected] of [['2026-10', 4], ['2026-11', 269], ['2026-12', 65], ['2027-01', 2]]) {
    assert.equal(orderSummary(itemsForPeriod(items, period)).production, expected);
  }
  assert.equal(orderSummary(itemsForPeriod(items, '2026-12')).pcs, 77);
  assert.equal(items.length, 6, 'backlog remains available for priorities and deadlines');
  assert.deepEqual(itemsForPeriod(items, '2027-02'), []);
});

test('monthly summary distinguishes item rows and pcs and excludes cancelled and empty packages from active totals', () => {
  const summary = orderSummary([
    { qty: 2, category: 'Atasan', shipped: true },
    { qty: 3, category: 'Rok' },
    { qty: 1, category: 'Kemeja', cancelled: true },
    { qty: 4, category: 'Atasan', emptyPackage: true },
    { qty: 5, category: 'Jilbab & Slendang' },
    { qty: 1, category: 'Bros', shipped: true }
  ]);
  assert.deepEqual(summary, {
    rows: 6, pcs: 16, production: 5, shipped: 3, unshipped: 8, cancelled: 1, emptyPackage: 4
  });
  assert.equal(summary.shipped + summary.unshipped + summary.cancelled + summary.emptyPackage, summary.pcs);
});
