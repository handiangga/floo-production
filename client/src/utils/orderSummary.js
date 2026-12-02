export const sumQty = rows => rows.reduce((total, row) => total + (Number(row.qty) || 0), 0);

// Use the source tab period: dates entered in a monthly tab can belong to another month.
export const itemsForPeriod = (items, period) => items.filter(item => item.sourcePeriod === period);

export function orderSummary(items) {
  const active = items.filter(item => !item.cancelled && !item.emptyPackage);
  const production = active.filter(item => ['Atasan', 'Rok', 'Kemeja'].includes(item.category));
  return {
    rows: items.length,
    pcs: sumQty(items),
    production: sumQty(production),
    shipped: sumQty(active.filter(item => item.shipped)),
    unshipped: sumQty(active.filter(item => !item.shipped)),
    cancelled: sumQty(items.filter(item => item.cancelled)),
    emptyPackage: sumQty(items.filter(item => item.emptyPackage))
  };
}
