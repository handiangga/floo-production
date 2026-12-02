import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

test('Google login is rate limited per client behind the loopback proxy', async t => {
  process.env.NODE_ENV = 'test';
  const { default: app } = await import('../src/app.js');
  assert.equal(app.get('trust proxy'), 'loopback');
  const trustProxy = app.get('trust proxy fn');
  assert.equal(trustProxy('127.0.0.1'), true);
  assert.equal(trustProxy('::1'), true);
  assert.equal(trustProxy('198.51.100.10'), false);

  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const login = (ip = '198.51.100.10') => fetch(base + '/auth/google', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: '{}'
  });

  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await login();
    assert.equal(response.status, 400);
    await response.text();
  }
  const blocked = await login();
  assert.equal(blocked.status, 429);
  assert.deepEqual(await blocked.json(), {
    error: 'Terlalu banyak percobaan login. Coba lagi nanti.'
  });
  assert.ok(blocked.headers.get('ratelimit'));
  assert.match(blocked.headers.get('ratelimit-policy'), /q=30; w=900/);
  assert.equal(blocked.headers.get('x-ratelimit-limit'), null);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);

  const otherClient = await login('198.51.100.11');
  assert.equal(otherClient.status, 400);
  await otherClient.text();
  for (const [path, method, status] of [
    ['/public-config', 'GET', 200],
    ['/logout', 'POST', 200],
    ['/orders', 'GET', 401],
    ['/access-requests', 'GET', 401],
    ['/orders/refresh', 'POST', 401]
  ]) {
    const response = await fetch(base + path, {
      method, headers: { 'X-Forwarded-For': '198.51.100.10' }
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('ratelimit'), null);
    await response.text();
  }
});
