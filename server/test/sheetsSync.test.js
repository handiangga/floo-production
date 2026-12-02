import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSheetsSync } from '../src/services/sheetsSync.js';
import { createSheetsGateway, sheetsFailure } from '../src/services/sheetsGateway.js';
import { SheetsStore } from '../src/services/sheetsStore.js';
import { mockSheets, apiError } from '../test-support/mockSheets.js';
import { saveLocalRefreshToken } from '../src/services/localAuthorization.js';

async function setup(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'floo-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = Date.now(), count = 0, fail = () => null;
  const client = mockSheets({ onRead: () => count++, failure: params => fail(params) });
  const options = { root, sheetIds: { Shopee: 'Shopee', TikTok: 'TikTok', WhatsApp: 'WhatsApp' },
    clientFactory: () => client, credentialIdentity: 'fixture', log: () => {}, now: () => clock,
    gatewayOptions: { sleep: async () => {}, random: () => 0 }, ...overrides };
  return { options, sync: createSheetsSync(options), root, client,
    count: () => count, advance: ms => { clock += ms; }, fail: fn => { fail = fn; } };
}
const worker = fileURLToPath(new URL('../test-support/sheetsWorker.js', import.meta.url));
function runWorker(root, mode) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, root, mode], { stdio: ['ignore', 'pipe', 'pipe'] });
    let error = ''; child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(error || `Worker exit ${code}`)));
  });
}

test('20 concurrent users share cache; dashboard, monitoring and reports reuse source data', async t => {
  const s = await setup(t);
  let baselineReads = 0;
  const baseline = mockSheets({ onRead: () => baselineReads++ });
  // Replay the former two calls per source/period (metadata + grid), for 20 users.
  await Promise.all(Array.from({ length: 20 }, async () => {
    for (const title of ['DES 26', 'NOV 26']) {
      await Promise.all(['Shopee', 'TikTok', 'WhatsApp'].map(async spreadsheetId => {
        await baseline.spreadsheets.get({ spreadsheetId }, { retry: false });
        await baseline.spreadsheets.get({ spreadsheetId, ranges: [`'${title}'!A1:Q30`] }, { retry: false });
      }));
    }
  }));
  assert.equal(baselineReads, 240);
  const results = await Promise.all(Array.from({ length: 20 }, () => s.sync.get('2026-12', { includeBacklog: true })));
  assert.equal(s.count(), 9, 'three metadata + three values batches + three format batches');
  assert.ok(results.every(result => result.items.length === 6 && result.items.every(item => item.qty === 2)));
  await Promise.all(Array.from({ length: 20 }, () => s.sync.get('2026-12')));
  await s.sync.get('2026-12', { includeBacklog: true });
  assert.equal(s.count(), 9, 'navigation/filter views require zero extra reads within TTL');
  s.advance(60001);
  await s.sync.get('2026-12', { includeBacklog: true });
  assert.equal(s.count(), 15, 'metadata remains cached across refresh intervals');
  assert.equal(results[0].items.filter(item => item.sourcePeriod === '2026-12').length, 3);
  t.diagnostic(`Mock load: baseline=${baselineReads}, optimized=9 cold reads, 0 warm reads, 6 reads next TTL.`);
});

test('one failing channel keeps persisted last-known-good through failure and backend recreation', async t => {
  const s = await setup(t);
  const first = await s.sync.get('2026-12', { includeBacklog: true });
  s.advance(60001);
  s.fail(params => params.spreadsheetId === 'TikTok' ? apiError(403, 'forbidden') : null);
  const next = await createSheetsSync(s.options).get('2026-12', { includeBacklog: true });
  assert.deepEqual(JSON.parse(JSON.stringify(next.items)), JSON.parse(JSON.stringify(first.items)));
  assert.ok(next.sync.filter(x => x.channel === 'TikTok').every(x => x.status === 'stale' && x.lastSuccessAt));
  assert.ok(next.sync.filter(x => x.channel !== 'TikTok').every(x => x.status === 'fresh'));
  const before = s.count();
  await s.sync.get('2026-12', { includeBacklog: true });
  assert.equal(s.count(), before, 'error cooldown prevents retries on every page view');
  assert.equal(next.updatedAt, first.updatedAt, 'request time is not presented as successful sync time');
});

test('invalid_grant blocks further Google reads until credentials change and never discards good data', async t => {
  const s = await setup(t);
  const first = await s.sync.get('2026-12');
  s.advance(60001);
  s.fail(() => apiError(400, 'invalid_grant'));
  const stale = await s.sync.get('2026-12');
  assert.deepEqual(JSON.parse(JSON.stringify(stale.items)), JSON.parse(JSON.stringify(first.items)));
  const before = s.count();
  s.advance(600000);
  await createSheetsSync(s.options).get('2026-12');
  assert.equal(s.count(), before, 'invalid_grant is not retried automatically');
  s.fail(() => null);
  const recovered = await createSheetsSync({ ...s.options, credentialIdentity: 'rotated-fixture' }).get('2026-12');
  assert.ok(recovered.sync.every(x => x.status === 'fresh'));
});

test('bounded quota retries use backoff and jitter and each retry consumes admission', async t => {
  const s = await setup(t);
  const waits = [], events = [];
  const request = createSheetsGateway({ store: new SheetsStore(s.root), authKey: 'test',
    sleep: async ms => waits.push(ms), random: () => .5, log: event => events.push(event) });
  let calls = 0;
  await assert.rejects(request('fixture', async () => { calls++; throw apiError(429); }), error => error.kind === 'quota');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1500, 2500]);
  assert.equal(events.filter(e => e.event === 'sheets_read').length, 3);
  await assert.rejects(request('fixture', () => { calls++; }), error => error.kind === 'quota');
  assert.equal(calls, 3, 'quota circuit suppresses a followup request');
});

test('cold-start failure is marked unavailable instead of a successful empty dataset', async t => {
  const s = await setup(t);
  s.fail(() => apiError(401));
  const result = await s.sync.get('2026-12');
  assert.equal(result.hasData, false);
  assert.equal(result.updatedAt, null);
  assert.ok(result.sync.every(source => source.status === 'unavailable' && source.lastSuccessAt === null));
});

test('quota failure preserves last-known-good channel values', async t => {
  const s = await setup(t);
  const first = await s.sync.get('2026-12');
  s.advance(60001);
  s.fail(params => params.spreadsheetId === 'TikTok' ? apiError(429) : null);
  const result = await s.sync.get('2026-12');
  assert.deepEqual(JSON.parse(JSON.stringify(result.items)), JSON.parse(JSON.stringify(first.items)));
  assert.equal(result.sync.find(source => source.channel === 'TikTok').status, 'stale');
});

test('manual refresh cooldown is shared globally across users, periods and service instances', async t => {
  const s = await setup(t);
  await s.sync.get('2026-12', { includeBacklog: true });
  s.advance(2000);
  const refreshes = await Promise.all(Array.from({ length: 20 }, (_, index) =>
    createSheetsSync(s.options).refresh('2026-12', { includeBacklog: index % 2 === 0 })));
  assert.equal(refreshes.filter(result => result.refresh.accepted).length, 1);
  assert.equal(s.count(), 15, 'one global refresh, six additional reads');
});

test('20 simulated users in separate processes share snapshots and single-flight locks', async t => {
  const s = await setup(t);
  await Promise.all(Array.from({ length: 20 }, () => runWorker(s.root, 'sync')));
  assert.equal((await readFile(join(s.root, 'reads.log'), 'utf8')).trim().split('\n').length, 9);
});

test('global rolling-minute read limiter caps multiple processes at 30 attempts', async t => {
  const s = await setup(t);
  await Promise.all(Array.from({ length: 4 }, () => runWorker(s.root, 'quota')));
  assert.equal((await readFile(join(s.root, 'reads.log'), 'utf8')).trim().split('\n').length, 30);
});

test('401, 403, timeout and network errors are classified without exposing upstream content', () => {
  assert.equal(sheetsFailure(apiError(401)), 'unauthorized');
  assert.equal(sheetsFailure(apiError(403)), 'forbidden');
  assert.equal(sheetsFailure({ code: 'ETIMEDOUT' }), 'timeout');
  assert.equal(sheetsFailure({ code: 'ECONNRESET' }), 'network');
  assert.equal(sheetsFailure(apiError(403, 'userRateLimitExceeded')), 'quota');
});

test('OAuth token is saved atomically without changing unrelated configuration', async t => {
  const s = await setup(t);
  const path = join(s.root, 'test.env');
  await writeFile(path, 'GOOGLE_CLIENT_ID=unchanged\nexport GOOGLE_REFRESH_TOKEN=old-fixture\nSESSION_SECRET=unchanged\n');
  await saveLocalRefreshToken(path, 'new-fixture');
  const content = await readFile(path, 'utf8');
  assert.ok(content.includes('GOOGLE_CLIENT_ID=unchanged'));
  assert.ok(content.includes('SESSION_SECRET=unchanged'));
  assert.equal(content.split('GOOGLE_REFRESH_TOKEN=').length, 2);
  assert.ok(!content.includes('old-fixture'));
});
