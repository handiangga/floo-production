# FLOO Production Monitoring v1.3

Stack: Node.js/Express, React Vite, Tailwind CSS, SweetAlert2, Google Sign-In.

## Setup
1. `npm install` (root)
2. `npm run install:all`
3. Copy `server/.env.example` to `server/.env`.
4. Fill `GOOGLE_CLIENT_ID`, `ALLOWED_EMAILS`, `SESSION_SECRET` (random 32+ characters), and the three spreadsheet IDs. For Sheets choose the existing OAuth refresh-token setup or an explicitly configured service account. See `server/README-MVC.md`.
5. Only when using a service account, share all 3 Google Sheets with its `client_email` as **Viewer**. Do not change the production method automatically.
6. Google Cloud OAuth client must be of type **Web application**, with Authorized JavaScript origin `http://localhost:5173`.
7. `npm run dev`; visit http://localhost:5173.

**Important**: Google login and Google Sheets service-account credentials are different. No credentials are bundled. Do not commit `.env` to Git.

## Current limitations
- Source mappings for Shopee, TikTok and WhatsApp are defined separately in `server/src/utils/orders.js` (read range A:Q). Changes to source layouts require validation.
- Google Sheets formatting is read through `effectiveFormat.backgroundColor` and mapped using approximate color thresholds; verify actual shades and merged cells.
- Item completion without payet is determined from setor jahit; with payet from setor payet. Items that require payet but have not reached the payet column may be misclassified. Add explicit model configuration for production use.
- Report print uses browser print dialog. For best results choose Save as PDF.
- On 2 December 2026, renewed local OAuth credentials successfully read November and December tabs for all three configured sources. Production deployment remains a separate review.
- A service account may not have access to all Sheets until shared.
- Deploy behind HTTPS, set NODE_ENV=production, and set CLIENT_ORIGIN to actual HTTPS domain.

## Audit and deployment

Current production maintenance: [final hardening report, 3 December 2026](docs/FINAL-HARDENING-2026-12-03.md) and [staged deployment/recovery runbook](ops/README.md). These supersede the older deployment procedure below. Installation and production deployment remain operator actions.

See [audit report](docs/AUDIT-2026-12-02.md) and [server deployment/rollback instructions](docs/DEPLOYMENT-2026-12-02.md). Shared Sheets caching and the global read gate require all workers on one host to use the same private persistent directory.
