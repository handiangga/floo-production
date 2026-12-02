import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../client');
const require = createRequire(resolve(root, 'package.json'));
const { createElement: h } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { createServer, preview } = await import(new URL('../../client/node_modules/vite/dist/node/index.js', import.meta.url));
const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'custom' });
try {
  const { default: Dashboard } = await vite.ssrLoadModule('/src/pages/DashboardPage.jsx');
  const { default: Monitoring } = await vite.ssrLoadModule('/src/pages/MonitoringPage.jsx');
  const { default: Reports } = await vite.ssrLoadModule('/src/pages/ReportsPage.jsx');
  const { default: Status } = await vite.ssrLoadModule('/src/components/layout/SyncStatus.jsx');
  const { default: Login } = await vite.ssrLoadModule('/src/pages/LoginPage.jsx');
  const { itemsForPeriod } = await vite.ssrLoadModule('/src/utils/orderSummary.js');
  const noop = () => {};
  const old = { key: 'old', sourcePeriod: '2026-11', date: '2026-11-01', due: '2026-11-15', qty: 269,
    channel: 'Shopee', category: 'Atasan', model: 'Backlog Fixture', number: 'fixture-old', stage: 'Belum mulai', division: 'Belum Produksi' };
  const current = { ...old, key: 'current', sourcePeriod: '2026-12', date: '2026-12-01', due: '2026-12-15', qty: 65, model: 'Current Fixture' };
  const props = { items: [old, current], work: [old, current], ready: [], overdue: [old], deadlines: [], unstarted: [],
    today: '2026-12-02', month: '2026-12', query: '', onQuery: noop, onDetail: noop, onOpenMonitoring: noop };
  const dashboard = renderToStaticMarkup(h(Dashboard, props));
  assert.match(dashboard, /<p>Total Produksi<\/p><strong>65<\/strong>/);
  assert.ok(!dashboard.includes('<strong>334</strong>'));
  assert.ok(dashboard.includes('Backlog Fixture'), 'old unfinished orders stay visible in priorities');
  const monitoring = renderToStaticMarkup(h(Monitoring, { ...props, items: itemsForPeriod(props.items, props.month) }));
  assert.ok(monitoring.includes('Current Fixture') && !monitoring.includes('Backlog Fixture'));
  assert.ok(monitoring.includes('baris item'));
  const report = renderToStaticMarkup(h(Reports, { ...props, division: 'Semua', reportType: 'gabungan', reportFilter: 'deadline7' }));
  assert.ok(report.includes('Backlog Fixture') && !report.includes('Current Fixture'));
  const status = renderToStaticMarkup(h(Status, { sources: [{ channel: 'TikTok', period: '2026-12', status: 'stale', lastSuccessAt: '2026-12-01T00:00:00Z' }] }));
  assert.ok(status.includes('stale') && status.includes('Terakhir berhasil:'));
  const login = renderToStaticMarkup(h(Login, { onLogin: noop }));
  assert.ok(login.includes('/privacy.html') && login.includes('/terms.html'));
  console.log('Frontend regression OK: Dashboard totals/backlog, Monitoring monthly scope, H-7 reports, stale status, login legal links.');
} finally { await vite.close(); }

const server = await preview({ root, preview: { host: '127.0.0.1', port: 0, strictPort: false } });
try {
  const port = server.httpServer.address().port;
  for (const path of ['/privacy.html', '/terms.html']) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.ok((await response.text()).includes('<h1>'));
  }
  console.log('Built frontend: privacy.html and terms.html return public HTTP 200.');
} finally { await new Promise(resolve => server.httpServer.close(resolve)); }
