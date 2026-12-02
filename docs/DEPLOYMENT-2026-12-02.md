# Deployment dan rollback — FLOO Production Monitoring

Dokumen ini berisi instruksi **untuk dijalankan sesudah audit, test, dan review disetujui**. Tidak ada perintah SSH/deploy yang dijalankan oleh audit lokal ini.

Lokasi yang dikonfirmasi pengelola:

- Server Linux: `floo-production`; user aplikasi: `flooapp`.
- Repository: `/home/flooapp/floo-production`.
- Script update: `/home/flooapp/update-floo-production.sh`.
- Perintah biasa: `cd /home/flooapp` lalu `bash update-floo-production.sh`.
- Service backend belum diketahui. Isi script update dan stash server belum tersedia untuk review lokal.

## 1. Temukan service dan statusnya

Di terminal server:

```sh
systemctl list-units --type=service --all --no-pager | grep -Ei 'floo|node|pm2'
systemctl list-unit-files --type=service --no-pager | grep -Ei 'floo|node|pm2'
ps -u flooapp -o pid,comm
command -v pm2 >/dev/null 2>&1 && pm2 list
```

Setelah nama unit diketahui, ganti placeholder berikut:

```sh
FLOO_SERVICE='nama-unit-yang-ditemukan.service'
systemctl status --no-pager "$FLOO_SERVICE"
systemctl show "$FLOO_SERVICE" -p User -p WorkingDirectory -p ActiveState -p FragmentPath
```

Gunakan status PM2 bila service ternyata dikelola PM2; jangan membuat unit baru atau menebak nama service. Jangan menyalin output environment/credential ke chat. `systemctl show -p Environment` tidak diperlukan.

## 2. Lindungi stash hardening di server

```sh
cd /home/flooapp/floo-production
git status --short
git branch --show-current
git rev-parse HEAD
git stash list
git stash show --stat 'stash@{0}'
```

Jika tidak ada stash, perintah terakhir boleh dilewati. Bila ada lebih dari satu, periksa stat masing-masing. Isi stash **tetap dipertahankan**; jangan otomatis `stash pop`, `stash drop`, `reset --hard`, atau `clean -fd` saat update.

Bandingkan file keamanan yang diketahui, tanpa menampilkan `.env` atau file credential:

```sh
git diff 'stash@{0}^1' 'stash@{0}' -- \
  server/index.js server/src/app.js server/src/routes/authRoutes.js \
  server/package.json server/package-lock.json
```

Pastikan target hasil review memuat binding `127.0.0.1`, `trust proxy = loopback`, dan limiter POST `/auth/google`: 30 percobaan/15 menit, draft-8, tanpa legacy headers. Commit hardening asal `0baa0c1` sudah menjadi bagian baseline lokal. Jika stash berisi hardening tambahan di luar lima file tersebut, review juga file yang relevan secara privat. Jangan menimpa perbaikan tambahan hanya karena tiga konfigurasi utama sudah cocok.

Jika ada perubahan tracked lokal yang belum disatukan, hentikan update dan buat rekonsiliasi patch yang direview. Pertahankan stash sampai smoke test production selesai. Audit lokal Windows tidak dapat membuktikan isi stash server aman atau sudah seluruhnya terserap.

## 3. Siapkan directory cache persisten

Sebagai user `flooapp`:

```sh
install -d -m 700 /home/flooapp/.local/share/floo-production/sheets-cache
```

Melalui editor environment server yang sudah dipakai deployment, tambahkan:

```dotenv
SHEETS_CACHE_DIR=/home/flooapp/.local/share/floo-production/sheets-cache
SHEETS_CACHE_TTL_SECONDS=60
```

Semua backend worker dan script pemeriksaan harus menggunakan directory yang sama, pada host/PID namespace yang sama. Jangan menaruhnya di web root, folder build frontend, atau directory release yang dibersihkan saat update. User backend harus bisa membaca/menulisnya. Directory dan snapshot berisi data pesanan internal; jangan membagikannya atau memasukkannya ke Git. Kuota 30/menit dan cooldown manual 60 detik memiliki batas tetap dalam kode.

Pertahankan `NODE_ENV=production`, HTTPS, `CLIENT_ORIGIN`, `SESSION_SECRET`, konfigurasi approval, ID spreadsheet, dan metode autentikasi yang sudah digunakan. Default `server/.runtime/sheets` bisa digunakan pada satu checkout, tetapi path eksternal di atas lebih aman untuk siklus deployment/rollback.

## 4. Refresh token production secara aman — hanya bila diperlukan

Token baru audit ini tersimpan di `.env` komputer lokal, **belum dikirim ke production**. Production tidak perlu diubah bila masih membaca Sheets dengan benar. Jika production memang gagal `invalid_grant`:

1. Pastikan token lokal baru diterbitkan untuk OAuth Client ID yang sama dengan production dan akun sumber punya akses ketiga file. Jangan mengubah Client ID/Secret untuk mengatasi token yang dicabut tanpa verifikasi.
2. Gunakan koneksi SSH/SFTP yang biasa dipakai. Buka `.env` lokal dan environment production melalui editor privat; pindahkan **hanya nilai `GOOGLE_REFRESH_TOKEN`** ke tempat konfigurasi backend yang benar, biasanya `/home/flooapp/floo-production/server/.env`. Pertahankan semua nilai lain. Jangan menyalin seluruh `.env` lokal ke server.
3. Jangan masukkan token sebagai argumen shell, perintah `echo`, URL, commit, issue, chat, atau log. Script `authorize:sheets` baru tidak mencetak token; consent dan penulisan dilakukan lokal. Jika memakai secret manager yang sudah ada, gunakan mekanisme tersebut.
4. Pastikan file environment dimiliki user backend dengan izin yang sesuai (contoh `chmod 600 server/.env`). Jangan menampilkan isinya untuk verifikasi.
5. Setelah source hasil review terpasang, verifikasi:

   ```sh
   cd /home/flooapp/floo-production
   npm run check:sheets --prefix server -- 2026-12
   ```

   Output yang diharapkan: status tiap channel/periode `fresh` atau tab yang memang tidak ada `missing`; tidak ada token. Script ini melewati cache dan quota gate yang sama, bukan load test.
6. Restart backend memakai mekanisme yang ditemukan di langkah 1 agar environment dan client OAuth dalam process diperbarui. Untuk systemd: `sudo systemctl restart "$FLOO_SERVICE"`, lalu `systemctl status --no-pager "$FLOO_SERVICE"`. Untuk PM2 ikuti nama process dan metode environment aktual pada script update; jangan menebak nama process.

Jika check gagal, jangan mengganti metode production ke service account secara spontan. Periksa status aman (`invalid_grant`, izin, kuota, atau koneksi) dan kecocokan Client ID. Last-known-good tetap disimpan saat rotasi credential. Circuit `invalid_grant` dibuka otomatis ketika fingerprint credential berubah; jangan menghapus seluruh cache untuk memaksa retry.

## 5. Review script server dan lakukan deployment

Source hasil audit harus ditinjau dan digabung ke branch yang benar-benar ditarik script server sebelum menjalankan update. Push/merge tidak termasuk deployment lokal ini.

Periksa script yang sudah ada secara privat:

```sh
less /home/flooapp/update-floo-production.sh
bash -n /home/flooapp/update-floo-production.sh
```

Pastikan script menjaga `.env`, cache persisten, file approval (`ACCESS_REQUESTS_FILE`), stash, dan hardening. Jika script melakukan `stash pop/drop`, reset perubahan lokal, menghapus runtime, atau melanjutkan ketika test/build gagal, sesuaikan script melalui review sebelum digunakan. Jangan membagikan isinya jika memuat rahasia. Audit ini tidak mengasumsikan script memiliki flag pemilihan commit tertentu.

Catat commit sebelum update di catatan operasional privat:

```sh
cd /home/flooapp/floo-production
git rev-parse HEAD
```

Sesudah semua persiapan dan approval review selesai, jalankan perintah deployment yang sudah dipakai:

```sh
cd /home/flooapp
bash update-floo-production.sh
```

Jika script belum menjalankan verifikasi, ulangi dari repository target:

```sh
npm ci --prefix server
npm ci --prefix client
npm run check --prefix server
npm test --prefix server
npm run build --prefix client
npm run test:frontend --prefix server
```

`test:frontend` membutuhkan dependency development frontend. Jalankan CI/test sebelum memangkas devDependencies pada deploy. Uji multi-process menggunakan fixture lokal, bukan Google API. Jangan menyalakan billing atau menaikkan kuota sebagai pengganti perbaikan cache.

## 6. Smoke test sesudah deployment

```sh
curl -fsS https://production.floofashionn.com/api/public-config >/dev/null
curl -I https://production.floofashionn.com/privacy.html
curl -I https://production.floofashionn.com/terms.html
curl -fsS https://production.floofashionn.com/privacy.html | grep -o '<h1>Privacy Policy</h1>'
curl -fsS https://production.floofashionn.com/terms.html | grep -o '<h1>Terms of Service</h1>'
```

Kedua halaman legal harus berstatus 200 dan berisi judul dokumen sebenarnya, bukan HTML login/SPA fallback. Pastikan reverse proxy/hosting mengambil file `client/dist/privacy.html`, `terms.html`, dan `legal.css`. Backend juga menyediakannya secara publik bila request diarahkan ke Express.

Login akun yang sudah diizinkan; cek Dashboard bulanan, Monitoring bulan yang sama, detail tahap, Laporan H-3/H-7, dan halaman approval sesuai role. Cek status sinkronisasi per channel, waktu berhasil terakhir, serta manual refresh dua kali untuk memastikan cooldown muncul. Tinjau legal desktop dan lebar mobile (misalnya 390 px), link login, navigasi legal, dan teks yang tidak terpotong. Jangan melakukan load test Google nyata dari 20 browser.

Periksa log JSON `sheets_read`, `sheets_cache_hit`, `sheets_retry`, dan `sheets_sync` melalui mekanisme log service. Pantau quota/auth error; jangan menyalin log lama yang mungkin berisi credential tanpa pemeriksaan privat.

## 7. Rollback bila gagal

Gunakan commit sebelum update yang tadi dicatat. Pertahankan `.env` valid, file approval, stash, dan directory cache eksternal. Tidak ada migrasi database atau perubahan struktur spreadsheet yang perlu dibatalkan.

Jika script server punya prosedur rollback yang sudah direview, gunakan prosedur tersebut. Jika belum, sebagai `flooapp`, dari working tree yang sudah dipastikan tidak memiliki perubahan tracked yang perlu diselamatkan:

```sh
cd /home/flooapp/floo-production
git status --short
# Ganti dengan hash yang dicatat sebelum update, bukan hash contoh:
PREVIOUS_COMMIT='HASH_SEBELUM_UPDATE'
git switch --detach "$PREVIOUS_COMMIT"
npm ci --prefix server
npm ci --prefix client
npm run build --prefix client
```

Restart backend dengan nama/metode service yang sudah diverifikasi, lalu cek status dan halaman aplikasi. Jangan memakai `reset --hard`, menghapus cache/approval, menghapus spreadsheet, atau mereset database. Token valid yang baru tidak perlu dikembalikan ke token lama yang sudah invalid. Setelah insiden diperiksa, koordinasikan perpindahan kembali ke branch deploy tanpa membuang perubahan lokal atau stash.

Rollback source tidak membatalkan akses Google di Cloud. Penghentian akses/rotasi credential adalah tindakan terpisah yang harus diputuskan pengelola.
