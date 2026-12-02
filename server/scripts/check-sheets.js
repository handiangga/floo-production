import { getOrdersForPeriod } from '../src/services/ordersService.js';
import { requestedPeriod } from '../src/utils/period.js';

try {
  const data = await getOrdersForPeriod(requestedPeriod(process.argv[2]), { includeBacklog: true });
  for (const source of data.sync) {
    console.log(JSON.stringify({ channel: source.channel, period: source.period,
      status: source.status, lastSuccessAt: source.lastSuccessAt, errorCode: source.errorCode }));
  }
  if (data.sync.some(source => ['stale', 'unavailable'].includes(source.status))) process.exitCode = 1;
} catch (error) {
  console.error('Pemeriksaan Sheets belum berhasil:', error.status === 503 ? error.message : 'Periksa konfigurasi dan izin penyimpanan.');
  process.exitCode = 1;
}
