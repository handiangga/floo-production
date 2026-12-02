import {api} from './api';
export const getOrders = (month, includeBacklog = false) =>
  api('/api/orders?month=' + encodeURIComponent(month) + (includeBacklog ? '&includeBacklog=true' : ''));
export const refreshOrders = (month, includeBacklog = false) => api('/api/orders/refresh', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month, includeBacklog })
});
