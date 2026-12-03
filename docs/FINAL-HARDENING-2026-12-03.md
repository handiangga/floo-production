# Final production hardening — 3 Desember 2026

Baseline `origin/master` 653af2c, branch pengerjaan `codex/final-production-hardening`. Tidak ada deployment production atau perubahan pesanan/spreadsheet. Runbook aktif: [ops/README.md](../ops/README.md).

## Audit dependency

Audit awal backend: 4 moderate pada rantai Google SDK, frontend 0. Temuan UUID [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq): versi sebelum 11.1.1 mempunyai masalah penulisan buffer pada API UUID tertentu. Jalur gaxios/googleapis-common yang diperiksa memakai v4; aplikasi memakai `crypto.randomUUID`. Ini membatasi jalur yang ditemukan, bukan klaim bahwa seluruh dependency tak mungkin dieksploitasi.

Remediasi: override transitive `uuid: 11.1.1`, regenerate lock v2, pertahankan googleapis 144 dan google-auth-library 9. Tidak memakai `npm audit fix --force` atau major upgrade Google SDK. Instalasi bersih npm ci berhasil termasuk npm Windows 8.3; CJS UUID dari kedua parent dependency dan buffer bounds diperiksa. Empat audit akhir (backend/frontend, lengkap/omit dev) tidak menemukan vulnerability.

## Perubahan

1. `server/package.json`, `server/package-lock.json`: dependency patch dan lock sinkron.
2. `ops/common.mjs`, `deploy.mjs`, `cli.mjs`, bootstrap/install/recovery Bash: staging, flock, preflight, activation, retry, bounded health, automatic rollback.
3. `ops/backup.mjs`: backup privat, manifest/SHA, validasi/restore aplikasi, retensi minimum 14 dan proteksi legacy/stash/manual.
4. State/logging di luar Git: jurnal atomik, last-successful setelah health, frozen recovery, pemulihan interupsi, retensi serta cleanup release terdaftar.
5. `server/src/services/sheetsTelemetry.js`, instrumentasi `googleSheets.js`, `sheetsGateway.js`, `sheetsSync.js`, `ops/sheets-report.mjs`: observability dengan sanitasi, retensi dan batas penyimpanan, tanpa mengubah algoritme cache/rate/retry/OAuth.
6. `ops/test/*`, `server/test/dependencyCompatibility.test.js`, `finalLoad.test.js`, `sheetsTelemetry.test.js`, penyesuaian logger mock `googleSheets.test.js`, dokumentasi dan `.gitattributes`: regression/simulation dan line ending Linux. `client/public/privacy.html` hanya kalimat retensi, dengan persetujuan eksplisit pengelola; tidak ada desain UI atau Terms diubah.

Binding 127.0.0.1, trust proxy loopback, login limiter 30/15 menit, read gate 30/menit, shared cache TTL 60 detik, single-flight/deduplication, exponential backoff, polling, perhitungan produksi/deadline/backlog, auth/approval/role dipertahankan. Instrumentasi mencatat request, tidak menambah request ketika laporan dibuka.

## Bukti pengujian

- npm ci backend dan frontend, frontend build **sebelum** seluruh backend test.
- 52 backend tests lulus, termasuk 37 pengujian sebelumnya dan 15 tambahan. Build dan backend suite juga diverifikasi pada Linux Node 22 terisolasi tanpa env atau data pelanggan.
- Frontend artifact test dan syntax seluruh backend lulus.
- 32 pengujian deployment native Linux lulus tanpa skip: success/no-update, Git kotor/branch/divergensi/perubahan saat staging, fetch/disk/backup/install/build/test gagal, restart/health/rollback gagal dan berhasil, backup corrupt/SHA/restore/retensi, update helper, state atomik, retry commit sama, SIGKILL setelah aktivasi dan recovery, flock termasuk child descriptor, permission dengan umask 077, cleanup aman dan timeout.
- Smoke backend FLOO nyata: loopback HTTP, ss/PID/cwd, 401 endpoint terlindungi, public build asset/halaman legal. systemd dan Caddy adalah adapter lokal, bukan production.
- Bash syntax divalidasi; ShellCheck tidak terpasang, sehingga lint ShellCheck tidak dijalankan.
- Tidak ada `.env`, token, private key, backup, node_modules, dist, cache atau log runtime yang ditambahkan ke Git.

## Simulasi beban Sheets

Semua angka berikut berasal dari transport **mock**, bukan Google quota production:

| Skenario | HTTP mock |
| --- | --- |
| 5 user serentak, cold / warm | 9 / 0 |
| 10 user, cold / warm | 9 / 0 |
| 20 user, cold / warm | 9 / 0 |
| 30 user, cold / warm | 9 / 0 |
| 50 user, cold / warm | 9 / 0 |
| 50 user berpindah periode | 9 pada run Linux akhir (9–11 pada run terpisah); batas assertion 15 |
| Manual refresh serentak setelahnya | 6; satu diterima secara global |
| 429 | 3 percobaan gagal, retry dibatasi, last-known-good dipertahankan |
| Timeout | 9 percobaan gagal, fallback dipertahankan |
| Upstream unavailable | 9 percobaan gagal, fallback dipertahankan |
| OAuth invalid_grant | 1 percobaan, tidak diulang, fallback dipertahankan |

Satu pemeriksaan baca lokal dengan kredensial lokal yang sudah diperbarui berhasil membaca November dan Desember untuk tiga channel: 6 status fresh, 9 HTTP 200, durasi sinkronisasi sekitar 4,4–5,3 detik. Ini bukan load test atau verifikasi token production. Data operasional 39 sync / 39 sukses / 0 gagal / 0 429 / durasi 1–6 detik untuk Oktober–Desember adalah laporan pengelola, tidak diverifikasi langsung oleh sesi audit ini.

## Risiko dan batas

Konfigurasi aktual systemd/Caddy/sudoers server belum diinspeksi dari sesi ini. Preflight menolak kontrak host yang berbeda; operator perlu pemeriksaan pemasangan awal. Transisi release memerlukan downtime restart singkat. Recovery terputus dilakukan pada pemanggilan berikutnya, bukan daemon baru saat boot. Rollback tidak menyembuhkan gangguan eksternal/OAuth dan bisa tetap gagal bila unit/host rusak; frozen recovery dan backup privat tersedia untuk operator.

Backup berisi snapshot rahasia privat, dilindungi permission namun tidak dienkripsi; penyimpanan luar server yang terenkripsi tetap tanggung jawab operator. Snapshot file operasional tidak merupakan transaksi global, dan tidak pernah dipulihkan otomatis di atas data aktif. Restore versi lama dapat membawa dependency lama sampai update tervalidasi berikutnya. Metrics dibatasi dan memiliki penanda incomplete; retensi bersifat lazy. Journal hosting mengikuti aturan host, bukan retensi metrics aplikasi. Cache dan admission gate tetap satu host; dukungan multi-host tidak ditambahkan.

## Instalasi dan status rilis

Ikuti [runbook pemasangan awal](../ops/README.md): fetch + extract hanya `ops` dari origin/master, jalankan installer sebagai flooapp, periksa unit dan izin stop/restart terbatas. Setelah pemasangan, update berikutnya cukup `bash ~/update-floo-production.sh`. Jangan langsung `git pull` aplikasi aktif sebelum staging. Status commit/push dan jumlah final test dicantumkan pada laporan akhir sesi; production tetap belum dideploy.
