import dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const configDirectory = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(configDirectory, '../../.env') });

const list = value => (value || '').split(',').map(item => item.trim()).filter(Boolean);
const port = Number(process.env.PORT || 3001);

export const env = {
  port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 3001,
  isProduction: process.env.NODE_ENV === 'production',
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  clientOrigins: list(process.env.CLIENT_ORIGIN || 'http://localhost:5173'),
  secret: process.env.SESSION_SECRET,
  clientId: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  refreshToken: process.env.GOOGLE_REFRESH_TOKEN,
  sheetsServiceAccount: process.env.GOOGLE_SERVICE_ACCOUNT_JSON,
  sheetsCacheDir: process.env.SHEETS_CACHE_DIR?.trim(),
  sheetsCacheTtlMs: Math.max(60000, Number(process.env.SHEETS_CACHE_TTL_SECONDS || 60) * 1000 || 60000),
  allowedEmails: list(process.env.ALLOWED_EMAILS).map(email => email.toLowerCase()),
  accessApproverEmail: process.env.ACCESS_APPROVER_EMAIL?.trim().toLowerCase(),
  accessRequestsFile: process.env.ACCESS_REQUESTS_FILE?.trim(),
  sheetIds: {
    Shopee: process.env.SHOPEE_SHEET_ID,
    TikTok: process.env.TIKTOK_SHEET_ID,
    WhatsApp: process.env.WA_SHEET_ID
  }
};

export const sessionCookie = {
  httpOnly: true,
  sameSite: 'lax',
  secure: env.isProduction,
  path: '/',
  maxAge: 12 * 60 * 60 * 1000
};
