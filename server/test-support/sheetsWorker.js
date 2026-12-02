import { appendFile } from 'node:fs/promises';
import { createSheetsSync } from '../src/services/sheetsSync.js';
import { mockSheets } from './mockSheets.js';
const [root, mode] = process.argv.slice(2);
if (mode === 'quota') {
  const { SheetsStore } = await import('../src/services/sheetsStore.js');
  const { createSheetsGateway } = await import('../src/services/sheetsGateway.js');
  const request = createSheetsGateway({ store: new SheetsStore(root), authKey: 'test', log: () => {} });
  for (let index = 0; index < 10; index++) {
    await request('test', () => appendFile(root + '/reads.log', 'read\n')).catch(() => {});
  }
} else {
  const client = mockSheets();
  const originalGet = client.spreadsheets.get;
  client.spreadsheets.get = async (...args) => { await appendFile(root + '/reads.log', 'read\n'); return originalGet(...args); };
  const originalBatch = client.spreadsheets.values.batchGet;
  client.spreadsheets.values.batchGet = async (...args) => { await appendFile(root + '/reads.log', 'read\n'); return originalBatch(...args); };
  const sync = createSheetsSync({ root, sheetIds: { Shopee: 'Shopee', TikTok: 'TikTok', WhatsApp: 'WhatsApp' },
    credentialIdentity: 'fixture', log: () => {}, clientFactory: () => client });
  const result = await sync.get('2026-12', { includeBacklog: true });
  if (result.items.length !== 6) process.exitCode = 1;
}
