import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
  const goodSources = ['Shopee', 'TikTok', 'WhatsApp'].flatMap(channel => ['2027-03', '2027-02'].map(period => ({
    channel, period, status: 'fresh', lastSuccessAt: '2027-03-02T12:19:00Z'
  })));
  const renderStatus = sources => renderToStaticMarkup(h(Status, { sources }));
  const normal = renderStatus(goodSources);
  assert.ok(normal.includes('Semua sumber tersinkron') && normal.includes('19.19 WIB'));
  assert.equal((normal.match(/class="sync-channel"/g) || []).length, 3, 'group by channel, not six status cards');
  assert.match(normal, /maret 2027/i);
  assert.match(normal, /februari 2027/i);
  assert.ok(!normal.includes('November') && !normal.includes('Desember'), 'periods are dynamic');
  assert.ok(!normal.includes('sync-notice-warning') && !normal.includes('sync-notice-error'));
  assert.match(normal, /<details class="sync-disclosure">/, 'native disclosure starts collapsed');
  assert.match(normal, /<summary>.*<\/summary>/);
  assert.ok(normal.includes('sync-channel-list'), 'detail is already rendered, no lazy API request');

  const older = renderStatus(goodSources.map((source, index) => ({ ...source,
    lastSuccessAt: index === 0 ? '2027-03-02T11:19:00Z' : source.lastSuccessAt })));
  assert.match(older, /title="[^"]+">18\.19 WIB/, 'summary uses oldest successful source, not newest request');
  const staleOne = goodSources.map(source => source.channel === 'TikTok' ? { ...source, status: 'stale', errorCode: 'quota' } : source);
  const staleMarkup = renderStatus(staleOne);
  assert.ok(staleMarkup.includes('Sinkronisasi TikTok terganggu.') && staleMarkup.includes('pukul 19.19 WIB'));
  assert.ok(staleMarkup.includes('sync-notice-warning') && !staleMarkup.includes('Semua sumber tersinkron'));
  assert.ok(staleMarkup.indexOf('Sinkronisasi TikTok terganggu.') < staleMarkup.indexOf('<details'), 'warning visible outside collapsed detail');
  const multiStale = goodSources.map(source => source.channel !== 'WhatsApp' ? { ...source, status: 'stale' } : source);
  const multiMarkup = renderStatus(multiStale);
  assert.ok(multiMarkup.includes('Sinkronisasi Shopee terganggu.') && multiMarkup.includes('Sinkronisasi TikTok terganggu.'));
  const unavailableSources = goodSources.map(source => source.channel === 'TikTok'
    ? { ...source, status: 'unavailable', lastSuccessAt: null, errorCode: 'invalid_grant', warning: 'raw-token-error-secret-fixture' } : source);
  const unavailable = renderStatus(unavailableSources);
  assert.ok(unavailable.includes('sync-notice-error') && unavailable.includes('belum memiliki data tersimpan'));
  assert.ok(unavailable.includes('Angka dashboard merupakan data parsial.'));
  assert.ok(!unavailable.includes('invalid_grant') && !unavailable.includes('raw-token-error-secret-fixture'));
  assert.ok(!unavailable.includes('Semua sumber tersinkron'));
  const missingSources = goodSources.map(source => source.channel === 'WhatsApp' && source.period === '2027-02'
    ? { ...source, status: 'missing', lastSuccessAt: null } : source);
  const missing = renderStatus(missingSources);
  assert.match(missing, /Tab WhatsApp untuk februari 2027 tidak tersedia\./i);
  assert.ok(missing.includes('sync-source-missing') && missing.includes('data parsial'));
  assert.ok(!missing.includes('Semua sumber tersinkron'));
  const unknown = renderStatus([{ channel: 'TikTok', period: 'not-a-period', status: 'unknown', errorCode: 'sensitive-technical-error' }]);
  assert.ok(unknown.includes('Periode belum diketahui') && !unknown.includes('sensitive-technical-error'));
  assert.equal(renderStatus([]), '');
  assert.ok(!renderStatus([{ channel: 'TikTok', period: '2027-03', status: 'stale', lastSuccessAt: 'invalid' }]).includes('Invalid Date'));
  const statusSource = await readFile(resolve(root, 'src/components/layout/SyncStatus.jsx'), 'utf8');
  assert.doesNotMatch(statusSource, /\b(fetch|XMLHttpRequest|useEffect)\b|onToggle\s*=/,
    'expand/collapse remains a native local disclosure with no API handler/effect');
  const css = await readFile(resolve(root, 'src/rose-ivory.css'), 'utf8');
  assert.ok(css.includes('@media(max-width:1000px)') && css.includes('@media(max-width:600px)'));
  assert.ok(css.includes('.sync-disclosure[open] .sync-chevron'), 'native expand/collapse updates chevron through CSS');
  const previewDirectory = resolve(root, '../server/.runtime');
  await mkdir(previewDirectory, { recursive: true });
  const previews = [['Semua sumber tersinkron', normal], ['Beberapa channel stale', multiMarkup],
    ['Unavailable tanpa cache', unavailable], ['Tab tidak tersedia', missing]];
  await writeFile(resolve(previewDirectory, 'compact-sync-status-preview.html'),
    '<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Preview status sinkronisasi FLOO</title><style>' + css +
    'body{font:14px/1.6 system-ui;margin:0;padding:24px}main{max-width:1100px;margin:auto}article{margin:0 0 32px;padding:16px 20px;background:var(--paper);border-radius:12px}h1,h2{color:var(--burgundy)}h2{font-size:14px;margin:0 0 12px}@media(max-width:600px){body{padding:12px}article{padding:12px}}' +
    '</style><main><h1>FLOO · Preview status sinkronisasi</h1><p>Fixture pengujian, bukan data pelanggan. Klik baris ringkasan untuk membuka/menutup detail. Halaman ini tanpa JavaScript dan tanpa request API.</p>' +
    previews.map(([title, html]) => '<article><h2>' + title + '</h2>' + html + '</article>').join('') + '</main></html>');
  console.log('Compact sync UI OK: fresh, single/multiple stale, unavailable, partial, missing, dynamic periods, collapsed native detail, no API handlers, responsive CSS.');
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
