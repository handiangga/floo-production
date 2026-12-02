const time = value => value ? new Date(value).toLocaleString('id-ID', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta'
}) : 'Belum ada sinkronisasi berhasil';

export default function SyncStatus({ sources = [] }) {
  if (!sources.length) return null;
  const issue = sources.some(source => source.status === 'stale' || source.status === 'unavailable');
  const labels = { fresh: 'Tersinkron', stale: 'Data terakhir (stale)', missing: 'Tab belum tersedia', unavailable: 'Belum tersedia' };
  return <details className="sync-status no-print" open={issue}>
    <summary>Status sinkronisasi sumber{issue ? ' · sebagian data belum berhasil diperbarui' : ''}</summary>
    <ul>{sources.map(source => <li key={`${source.channel}:${source.period}`}>
      <b>{source.channel} · {source.period}</b><span>{labels[source.status]}</span>
      <small>Terakhir berhasil: {time(source.lastSuccessAt)}</small>
    </li>)}</ul>
  </details>;
}
