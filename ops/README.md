# Deployment dan recovery FLOO

Runbook ini menggantikan petunjuk deployment lama untuk instalasi Ubuntu yang dikonfirmasi pengelola. Pemasangan dan deployment production belum dijalankan oleh audit lokal.

## Kontrak instalasi

| Komponen | Lokasi/nilai |
| --- | --- |
| User | `flooapp`, bukan root |
| Aplikasi | `/home/flooapp/floo-production` |
| Unit | `floo-monitoring.service` |
| Backend | `127.0.0.1:4020` |
| Website | `https://production.floofashionn.com` melalui Caddy |
| Approval | `/var/lib/floo/access-requests.json` |
| Backup | `/home/flooapp/backups` |
| State/tools/log deployment | `/home/flooapp/.local/state/floo-production` |
| Environment/cache yang dipertahankan | `/home/flooapp/.local/share/floo-production` |
| Release | `/home/flooapp/floo-production-releases` |

Memerlukan Node.js 22+, npm, Git, GNU tar, flock, sha256sum, curl, systemctl, ss, readlink. Service harus berjalan sebagai flooapp, WorkingDirectory menunjuk aplikasi atau `server` di bawahnya, serta mengikuti path symlink saat restart. Caddy harus membaca `client/dist` melalui path aplikasi tetap. Script memeriksa kontrak ini dan berhenti bila tidak cocok; tidak mengubah unit, Caddy atau firewall. Parent direktori website tetap harus dapat dilintasi user Caddy sesuai konfigurasi server yang ada.

## Pemasangan awal, tanpa mengganti aplikasi aktif

Login SSH sebagai flooapp. Periksa lokal secara privat:

```bash
cd /home/flooapp/floo-production
git status --short
git branch --show-current
git stash list
systemctl status --no-pager floo-monitoring.service
systemctl show floo-monitoring.service -p User -p WorkingDirectory -p FragmentPath
sudo -n -l /usr/bin/systemctl stop floo-monitoring.service
sudo -n -l /usr/bin/systemctl restart floo-monitoring.service
```

Jangan `stash pop/drop`, `reset --hard`, atau menghapus perubahan lokal. Hardening dalam stash harus dibandingkan dan direkonsiliasi dahulu bila ada perubahan aktif; stash tetap disimpan. Preflight menolak working tree kotor, branch selain master, history divergen, origin tak dikenal, disk kurang, dan environment yang tracked.

Jika izin stop/restart belum ada, administrator server perlu meninjau dan mengatur izin terbatas melalui `visudo`, lalu memvalidasinya dengan `visudo -c`. Contoh aturan hanya untuk dua operasi unit ini:

```sudoers
flooapp ALL=(root) NOPASSWD: /usr/bin/systemctl stop floo-monitoring.service, /usr/bin/systemctl restart floo-monitoring.service
```

Jangan beri sudo bebas untuk Bash, Node, npm, atau Git. Installer tidak mengubah sudoers. Stop diperlukan hanya setelah staging selesai untuk menghentikan penulis cache saat pemindahan pertama; update berikutnya juga memakai urutan stop/activate/restart agar pemulihan konsisten.

Ambil helper dari master tanpa `git pull` atau checkout aplikasi aktif:

```bash
cd /home/flooapp/floo-production
git fetch origin master
floo_install_dir=$(mktemp -d)
git archive origin/master ops | tar -x -C "$floo_install_dir"
bash "$floo_install_dir/ops/install.sh"
```

Installer menjalankan validasi syntax dan test deployment terisolasi, memasang bootstrap/home dan salinan recovery beku di state. Script lama disimpan sekali dengan permission 600. Installer tidak menghentikan service atau deploy aplikasi. Direktori sementara boleh dihapus manual setelah memeriksa path yang tercetak oleh `printf '%s\n' "$floo_install_dir"`.

## Satu perintah untuk update berikutnya

```bash
bash ~/update-floo-production.sh
```

Seluruh deploy/recovery memakai flock yang sama, termasuk child process. Urutan: preflight → fetch → identifikasi commit → backup tervalidasi → clone staging → npm ci backend/frontend → build frontend → backend test → frontend test → test helper deployment → syntax → stop → pin file operasional → switch release → restart → bounded health → promote tools → tandai sukses → retensi.

Build dan test tidak menyentuh aplikasi aktif. Setelah test selesai terdapat downtime singkat selama stop/switch/restart. Pada kegagalan sebelum aktivasi, aplikasi aktif tetap berjalan. Sesudah aktivasi, rollback memakai release sebelumnya beserta dependency dan dist yang sudah ada. Environment, refresh token, approval dan cache terbaru tetap digunakan.

Deployment pertama memindahkan checkout lama menjadi `legacy-*`, mempertahankan `.git` dan stash di sana, lalu menjadikan path aplikasi symlink. Lokasinya dicatat di `original-checkout.json`; legacy tidak dibersihkan otomatis. Environment menjadi private shared file dan cache default `.runtime/sheets` menjadi shared directory. Root `.runtime` tetap direktori agar aturan Git ignore tetap benar. Cache absolut di luar release tetap dipakai sesuai konfigurasi; relative/custom cache di dalam source yang tidak didukung ditolak.

State JSON ditulis atomik, permission 600, di luar Git. HEAD hasil fetch bukan bukti deploy berhasil. `last-successful.json` baru berubah setelah health lulus. HEAD sama tetap dicoba lagi bila status sebelumnya gagal atau health release tercatat tidak lagi baik. Setelah putus SSH/SIGKILL/reboot, jalankan lagi perintah update: journal aktivasi menentukan rollback sebelum percobaan baru. Tidak ada service recovery baru yang dipasang otomatis saat boot.

## Diagnosis baca saja

```bash
bash ~/update-floo-production.sh --status
bash ~/update-floo-production.sh --logs
bash ~/update-floo-production.sh --backups
bash ~/update-floo-production.sh --sheets24
bash ~/update-floo-production.sh --sheets-errors
systemctl status --no-pager floo-monitoring.service
```

Perintah laporan tidak memanggil Google Sheets. `--sheets24` membedakan admission gate dan request HTTP Sheets aktual, cache hit/miss, deduplication, retry, rolling-minute peak, 429/401/403/5xx, durasi sinkronisasi dan last success. HTTP counter dimulai setelah otorisasi berhasil; permintaan token bukan request Sheets. File metrics hanya field yang diizinkan, tanpa token, header, error API mentah, isi pesanan atau email. Metrics dibatasi 50 MiB/hari dan antrean 1000 event; laporan menandai data tidak lengkap, bukan menganggap event yang hilang bernilai nol.

Retensi metrics 7 hari berdasarkan file harian, dibersihkan saat ada penulisan berikutnya (batas hari dapat menyisakan sebagian hari ke-8). Log deployment default 30 hari, dibersihkan setelah deploy berhasil. Pengaturan opsional private `settings.json` di direktori state menerima `keepBackups` (14–365) dan `logRetentionDays` (7–365). Log server/journal hosting mengikuti konfigurasi host terpisah.

Health maksimal 6 percobaan dengan deadline 60 detik: unit aktif/stabil, bind loopback, PID/cwd sesuai release, `/health`, penolakan 401 `/api/orders` lokal/publik, HTML serta SHA asset build, dan halaman privacy/terms bila ada. Timeout command diakhiri TERM lalu KILL jika perlu. Health ini tidak mengakses Sheets, tidak membuktikan seluruh alur bisnis atau sesi login pengguna berhasil.

## Backup dan recovery

Backup otomatis mempunyai prefix `floo-production-auto-*`, SHA256 sidecar, manifest, source + Git + dependencies + dist. Environment/approval/cache snapshot ditempatkan di bagian **recovery-only** dan divalidasi checksum. Mode direktori 700 dan arsip 600; arsip mengandung rahasia sehingga hanya disimpan di server privat, tidak di Git/Drive publik. Backup tidak dienkripsi oleh helper.

Minimal 14 backup otomatis valid terbaru dipertahankan ditambah backup yang dirujuk deploy sekarang/sebelumnya. Backup manual, aplikasi lain, arsip tidak dikenal/corrupt tidak dihapus. Snapshot JSON cache memakai salinan file atomik; tidak merupakan transaksi global dengan approval, dan tidak menyertakan lock/metrics. Release staging lama yang terdaftar dibersihkan sesudah sukses, minimal umur 24 jam, mempertahankan current/previous dan dua terbaru. Release dengan stash/perubahan lokal, legacy atau yang belum memiliki backup terverifikasi tidak dihapus.

```bash
bash ~/update-floo-production.sh --backups
bash ~/recover-floo-production.sh --verify-backup /home/flooapp/backups/NAMA_BACKUP.tar.gz
bash ~/recover-floo-production.sh --rollback
# Untuk memilih backup tertentu, setelah verifikasi dan memeriksa status:
bash ~/recover-floo-production.sh --restore /home/flooapp/backups/NAMA_BACKUP.tar.gz
```

Ganti NAMA_BACKUP dengan file hasil daftar. Recovery beku berada di `tools/recovery` dan tidak diganti deployment berikutnya. Gunakan bila helper baru rusak; lock tetap sama. Restore memvalidasi SHA, manifest, isi, dependency dan build, lalu membuat release baru; tidak menimpa env/token/approval/cache yang aktif. Kegagalan health restore mencoba rollback ke release sebelumnya. Restore manual tidak mengarang marker deploy sukses; update berikutnya wajib memvalidasi ulang. Jika state rusak, backup terverifikasi tetap dapat digunakan selama path aplikasi dan file operasional hidup masih tersedia. Bila rollback gagal, baca status dan lakukan pemulihan operator; jangan terus mencoba tanpa diagnosis.

Untuk kehilangan total disk/file operasional, recovery-only snapshot memerlukan prosedur operator terpisah: pastikan aplikasi berhenti, lokasi tujuan benar-benar belum ada, simpan file terbaru yang masih tersisa, verifikasi SHA, pulihkan hanya file yang hilang dengan izin 600/700. Jangan mengekstrak snapshot lama ke atas token/approval/cache yang masih ada. Helper sengaja tidak melakukan pemulihan data operasional otomatis. Arsip lama tanpa manifest format ini memerlukan penanganan manual dan tidak masuk retensi otomatis.

## Refresh token production secara aman

Jangan mengirim token melalui chat, command line, GitHub atau log. Access token diperbarui SDK otomatis; refresh token yang dicabut/expired dengan `invalid_grant` memerlukan persetujuan Google lagi. Jika OAuth consent masih Testing, periksa masa berlaku refresh token dan publishing status sesuai konfigurasi Google. Jangan mengubah metode OAuth menjadi service account secara otomatis.

Gunakan helper `npm run authorize:sheets --prefix server` pada komputer terpercaya dengan OAuth client dan redirect localhost yang sudah sesuai. Browser menyetujui Sheets memakai akun pemilik yang diizinkan; helper menyimpan token langsung ke `.env`, tidak mencetaknya. Pindahkan hanya nilai token ke environment production melalui editor/secret tooling privat di sesi SSH, tanpa menulisnya ke argument command, shell history atau file tracked. Setelah migrasi gunakan file shared `environment.env` (symlink `server/.env` menunjuk ke sana); jangan mengganti symlink dengan file baru. Backup privat file terbaru dahulu, permission 600, restart unit memakai izin terbatas di atas, lalu periksa status sinkronisasi normal. Jangan menyalin seluruh env lokal ke server karena konfigurasi produksi berbeda. Helper otorisasi tidak dijalankan oleh deploy.

## Batas verifikasi

Test helper memakai Git/tar/flock/filesystem Linux nyata dan adapter systemd/npm/health pada fixture. Smoke aplikasi memakai backend FLOO nyata dan ss nyata, tetapi systemd dan proxy Caddy disimulasikan lokal. Tidak ada unit, sudoers, Caddy, deployment, beban atau injeksi kegagalan production yang diuji langsung. Prasyarat host harus diperiksa saat pemasangan. Cache/limiter tetap mensyaratkan satu host dengan direktori shared sama; ini bukan dukungan multi-host.
