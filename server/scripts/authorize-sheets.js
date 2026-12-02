import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { google } from 'googleapis';
import { env } from '../src/config/env.js';
import { sheetsClientForAuth } from '../src/services/googleSheets.js';
import { createSheetsSync } from '../src/services/sheetsSync.js';
import { sheetsFailure } from '../src/services/sheetsGateway.js';
import { saveLocalRefreshToken } from '../src/services/localAuthorization.js';
import { nowMonth } from '../src/utils/orders.js';

if (!env.clientId || !env.clientSecret || Object.values(env.sheetIds).some(id => !id)) {
  console.error('Konfigurasi OAuth dan ketiga ID spreadsheet harus diisi di server/.env.'); process.exit(1);
}
const serverDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const redirect = 'http://localhost:4000/auth/google/callback';
const oauth = new google.auth.OAuth2(env.clientId, env.clientSecret, redirect);
const state = randomBytes(24).toString('hex');
const url = oauth.generateAuthUrl({ access_type: 'offline', prompt: 'consent',
  scope: ['https://www.googleapis.com/auth/spreadsheets.readonly', 'https://www.googleapis.com/auth/userinfo.email'], state });
let processing = false;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost:4000');
  if (req.method !== 'GET') { res.writeHead(405).end(); return; }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (u.pathname === '/') { res.writeHead(302, { Location: url }).end(); return; }
  if (u.pathname !== '/auth/google/callback') { res.writeHead(404).end(); return; }
  if (u.searchParams.get('state') !== state) { res.writeHead(400).end('State tidak valid'); return; }
  if (u.searchParams.get('error')) { res.writeHead(400).end('Otorisasi tidak diberikan. Tutup dan jalankan ulang script bila ingin mencoba lagi.'); return; }
  if (processing) { res.writeHead(409).end('Otorisasi sedang diproses.'); return; }
  processing = true;
  try {
    const { tokens } = await oauth.getToken(u.searchParams.get('code'));
    oauth.setCredentials(tokens);
    const userinfo = await google.oauth2({ version: 'v2', auth: oauth }).userinfo.get();
    if (!userinfo.data.verified_email || !env.allowedEmails.includes(userinfo.data.email?.toLowerCase())) throw new Error('account_not_allowed');
    if (!tokens.refresh_token) throw new Error('refresh_token_missing');
    const sync = createSheetsSync({ root: env.sheetsCacheDir || resolve(serverDirectory, '.runtime/sheets'),
      sheetIds: env.sheetIds, clientFactory: () => sheetsClientForAuth(oauth),
      credentialIdentity: JSON.stringify([env.clientId, env.clientSecret, tokens.refresh_token, env.sheetsServiceAccount]) });
    const result = await sync.get(nowMonth());
    if (result.sync.some(source => !['fresh', 'missing'].includes(source.status))) throw new Error('spreadsheet_access_failed');
    await saveLocalRefreshToken(resolve(serverDirectory, '.env'), tokens.refresh_token);
    console.log('Otorisasi berhasil. Token baru tersimpan di server/.env; akses ketiga spreadsheet berhasil diverifikasi. Token tidak dicetak.');
    if (env.sheetsServiceAccount) console.log('Service account yang sudah dikonfigurasi tetap menjadi metode aktif; tidak diubah oleh script ini.');
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Berhasil. Token disimpan secara lokal tanpa ditampilkan. Ketiga spreadsheet dapat diakses. Anda boleh menutup halaman ini.');
  } catch (error) {
    const known = ['account_not_allowed', 'refresh_token_missing', 'spreadsheet_access_failed'];
    const kind = known.includes(error.message) ? error.message : sheetsFailure(error);
    console.error('Otorisasi belum berhasil:', kind, '(token lama tidak diganti).');
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Otorisasi belum berhasil. Periksa status aman di terminal. Token lama tidak diganti.');
  } finally { server.close(); clearTimeout(expiration); }
});
const expiration = setTimeout(() => { console.log('Sesi otorisasi berakhir. Jalankan ulang bila diperlukan.'); server.close(); }, 10 * 60 * 1000);
server.on('error', () => { console.error('Port lokal 4000 tidak tersedia. Tutup sesi otorisasi lain lalu coba lagi.'); clearTimeout(expiration); process.exitCode = 1; });
server.listen(4000, '127.0.0.1', () => console.log('Buka http://127.0.0.1:4000/ untuk menyetujui akses Google Sheets. Token akan disimpan otomatis; jangan salin credential ke chat.'));
