import { getOrdersForPeriod, refreshOrdersForPeriod } from '../services/ordersService.js';
import { requestedPeriod } from '../utils/period.js';

export async function orders(req, res) {
  const data = await getOrdersForPeriod(requestedPeriod(req.query.month), { includeBacklog: req.query.includeBacklog === 'true' });
  res.set('Cache-Control', 'no-store');
  res.json(data);
}

export async function refreshOrders(req, res) {
  if (!req.is('application/json')) return res.status(415).json({ error: 'Gunakan application/json' });
  const data = await refreshOrdersForPeriod(requestedPeriod(req.body?.month), { includeBacklog: req.body?.includeBacklog === true });
  res.set('Cache-Control', 'no-store').json(data);
}
