import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';

test('privacy and terms are public HTTP 200 documents, not the SPA/login fallback', async t => {
  const { default: app } = await import('../src/app.js');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  for (const [path, title] of [['privacy.html', 'Privacy Policy'], ['terms.html', 'Terms of Service']]) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/${path}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.equal(response.headers.get('set-cookie'), null);
    const html = await response.text();
    assert.ok(html.includes(`<h1>${title}</h1>`));
    assert.ok(html.includes('handiangga19@gmail.com'));
    assert.ok(html.includes('name="viewport"'));
    assert.ok(!html.includes('<script'));
  }
  const login = await readFile(new URL('../../client/src/pages/LoginPage.jsx', import.meta.url), 'utf8');
  assert.ok(login.includes('href="/privacy.html"') && login.includes('href="/terms.html"'));
});
