import {api} from './api';
export const getOrders = (month, includeBacklog = false) =>
  api('/api/orders?month=' + encodeURIComponent(month) + (includeBacklog ? '&includeBacklog=true' : ''));
