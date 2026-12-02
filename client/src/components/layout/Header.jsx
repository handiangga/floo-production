import { CalendarDays, ChevronDown, RefreshCw } from 'lucide-react';
const titles = { Dashboard: ['Dashboard', 'Ringkasan produksi dan pengiriman pesanan dari Shopee, TikTok, dan WhatsApp'], 'Monitoring Pesanan': ['Monitoring Pesanan', 'Telusuri status setiap pesanan produksi'], 'Laporan Deadline': ['Laporan Deadline', 'Prioritaskan pesanan yang membutuhkan tindak lanjut'] };

function getMonthOptions(selectedMonth, availablePeriods) {
  const formatter = new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const months = new Set(availablePeriods);
  months.add(selectedMonth);
  return [...months].sort().reverse().map(value => [value, formatter.format(new Date(value + '-01T00:00:00Z'))]);
}

export default function Header({ page, month, setMonth, channel, setChannel, updated, user, availablePeriods = [], onRefresh, refreshing = false }) { const monthOptions = getMonthOptions(month, availablePeriods);
  const [title, subtitle] = titles[page] || titles.Dashboard; return <header className="topbar no-print"><div className="page-title"><h2>{title}</h2><p>{subtitle}</p></div><div className="header-actions"><label className="control" style={{ position: 'relative' }}>
      <CalendarDays size={17} aria-hidden="true" />
      <span aria-hidden="true">{monthOptions.find(([value]) => value === month)?.[1]}</span>
      <ChevronDown size={15} aria-hidden="true" />
      <select aria-label="Bulan" value={month} onChange={e => setMonth(e.target.value)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer' }}>
        {monthOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label><label className="control"><select value={channel} onChange={e => setChannel(e.target.value)}>{['Semua', 'Shopee', 'TikTok', 'WhatsApp'].map(x => <option key={x} value={x}>{x === 'Semua' ? 'Semua Channel' : x}</option>)}</select><ChevronDown size={15} /></label><div className="sync"><button type="button" aria-label="Perbarui data sumber" title="Perbarui data (maksimal sekali per menit untuk semua pengguna)" onClick={onRefresh} disabled={refreshing}><RefreshCw size={18} /></button><span>{refreshing ? 'Menyinkronkan…' : 'Terakhir berhasil'}<br /><b>{updated ? new Date(updated).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }) : 'Belum tersinkron'}</b></span></div><div className="profile"><span>{(user?.name || user?.email || 'F').slice(0, 2).toUpperCase()}</span><p>{user?.name || 'FLOO User'}<small>{user?.email}</small></p></div></div></header>; }
