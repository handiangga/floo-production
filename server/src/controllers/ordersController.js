import { getOrdersForPeriod } from '../services/ordersService.js';
import { requestedPeriod } from '../utils/period.js';

export async function orders(req, res) {
  const data = await getOrdersForPeriod(requestedPeriod(req.query.month), { includeBacklog: req.query.includeBacklog === 'true' });
  res.set('Cache-Control', 'no-store');
  res.json(data);
}
