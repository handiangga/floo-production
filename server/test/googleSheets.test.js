import assert from 'node:assert/strict';
import test from 'node:test';
import { env } from '../src/config/env.js';
import { createSheetsAuth, sheetsClientForAuth } from '../src/services/googleSheets.js';

test('Sheets OAuth and service account selection stay separate from application login', t => {
  const previous = { ...env };
  t.after(() => Object.assign(env, previous));
  Object.assign(env, { sheetsServiceAccount: '', clientId: 'fixture-client', clientSecret: 'fixture-secret', refreshToken: 'fixture-refresh' });
  const oauth = createSheetsAuth();
  assert.equal(oauth.credentials.refresh_token, 'fixture-refresh');
  env.sheetsServiceAccount = JSON.stringify({ type: 'service_account', client_email: 'fixture@example.invalid', private_key: 'test-only-placeholder' });
  const serviceAccount = createSheetsAuth();
  assert.deepEqual(serviceAccount.scopes, ['https://www.googleapis.com/auth/spreadsheets.readonly']);
  assert.equal(serviceAccount.email, 'fixture@example.invalid');
  env.sheetsServiceAccount = 'invalid-json';
  assert.throws(() => createSheetsAuth(), /bukan JSON yang valid/);
});

test('Sheets transport never implicitly replays a failed read outside the quota gate', async () => {
  let reads = 0;
  const client = sheetsClientForAuth({
    getRequestHeaders: async () => ({ Authorization: 'Bearer test-only-placeholder' }),
    transporter: { async request(options) {
      reads++;
      assert.equal(options.retry, false);
      throw { response: { status: 401, data: { error: 'fixture' } } };
    } }
  }, { log: () => {} });
  await assert.rejects(client.spreadsheets.get({ spreadsheetId: 'fixture' }, { retry: false }));
  assert.equal(reads, 1);
});
