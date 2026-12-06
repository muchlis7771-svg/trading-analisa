# JTRADING – Analisa Trading Saham (versi gratis)

Web app responsif (HP & desktop) untuk analisa saham jangka pendek (5 jam – 1 hari), saham Indonesia (IDX) dan AS.
Semuanya berjalan di **Cloudflare paket gratis**: Workers (backend + tampilan), D1 (database `trading`), dan Cron (update otomatis).

> ⚠️ Analisa ini adalah alat bantu keputusan, **bukan jaminan profit**. Backtest pada BBCA 60 hari terakhir
> (Sep–Des 2026) menghasilkan win rate 46% dan total −6,8% setelah biaya. Selalu cek tombol
> "Uji akurasi" per saham sebelum mengikuti sinyalnya, dan selalu pakai stop-loss.
> Mode per jam (bar 5 menit) pada BBCA periode yang sama: win rate 28%, rugi besar setelah biaya,
> karena biaya transaksi IDX (±0,4% beli+jual) memakan hampir semua potensi untung jangka sangat pendek.

## Fitur

- **User**: dashboard sinyal (BELI / JUAL / TUNGGU) dengan entry, target, dan stop-loss, grafik 15 menit & harian,
  alasan sinyal, berita dan sentimen per saham, riwayat sinyal, watchlist, dan backtest 60 hari.
- **Headadmin**: aktivasi user, pemberian dan pencabutan lisensi (paket, durasi, pembayaran), pengaturan paket dan fitur
  per paket, daftar saham yang dipantau, tombol ambil data manual, akurasi sinyal live, dan log aktivitas.
- **Proyeksi 1 · 2 · 5 jam**: arah, peluang naik, perkiraan harga tengah, rentang 68% & 90%, dikalibrasi dan diuji pada data 60 hari tiap saham (dihitung di browser).
- **Pemindai saham**: ±50 saham IDX (likuid) + 20 saham AS + semua saham yang dipantau, dipindai tiap menit lewat 3–4 request
  (endpoint spark Yahoo). Daftar "berpotensi naik tinggi", "berpotensi turun tinggi", "paling liar", dan asing paling banyak beli/jual.
- **Prediksi detail per saham**: skenario untung/rugi untuk 30 menit, 1, 2, 3, 5 jam lengkap dengan perkiraan pukul berapa;
  jam yang historis cenderung naik/turun dan kapan harga tertinggi/terendah harian biasanya terjadi; perkiraan sesi besok
  (peluang naik, kisaran tertinggi/terendah) yang diuji pada 30% data terakhir.
- **Aliran dana asing (BEI)**: beli/jual investor asing harian per saham dari ringkasan saham BEI, disimpan ±25 hari bursa,
  ikut masuk skor sinyal. Indikasi pemain besar dari nilai rata-rata per transaksi.
- **Mesin belajar**: bobot 17 kelompok faktor dipelajari ulang tiap hari per saham dari data 60 hari terbaru, diuji walk-forward
  (60% data untuk belajar, 40% terakhir untuk uji) dan hanya dipakai jika hasil ujinya lebih baik. Dihitung di browser headadmin.
- **Halaman Akurasi**: hasil sinyal live apa adanya (menang/kalah/kedaluwarsa, untung-rugi setelah biaya) per saham, minggu,
  bulan, tingkat keyakinan, dan tren hasil pelatihan.
- **Kalender bursa**: libur resmi BEI & NYSE 2026–2027 (`src/analysis/calendar.ts`, perbarui tiap tahun).
- **Konteks pasar & isu makro**: IHSG, S&P 500, USD/IDR, VIX, berita ekonomi dalam negeri & global ikut masuk skor.
- **Mode per jam**: di halaman saham, harga terbaru dan sinyal dari bar 5 menit diperbarui otomatis tiap 1 menit selama halaman dibuka.
- **Headadmin hanya satu**: dikunci di aplikasi dan di database (unique index).
- **Lisensi**: setiap fitur (`signals_idx`, `signals_global`, `news`, `watchlist`, `backtest`) hanya terbuka jika
  paket lisensi user yang aktif memuatnya. Headadmin selalu punya semua fitur.

## Cara kerja analisa

Setiap 10 menit saat bursa buka, Worker mengambil bar 15 menit (Yahoo Finance), bar harian, dan berita (Google News RSS),
lalu menghitung skor −100…100 dari:

| Komponen | Bobot |
|---|---|
| Tren harian (harga vs EMA20 vs EMA50) | ±20 |
| RSI harian ekstrem | ±8 |
| EMA9 vs EMA21 (15 menit) | ±15 |
| Harga vs VWAP hari ini | ±10 |
| RSI 15 menit | −12…+10 |
| MACD histogram | ±15 |
| Lonjakan volume searah harga | ±10 |
| ADX (kekuatan tren) | ±6 |
| Stochastic cross di area jenuh | ±6 |
| Posisi terhadap Bollinger Band | ±4 |
| Breakout / jebol support-resistance 20 hari | ±8 |
| Pola candlestick harian + intraday (engulfing, hammer, morning/evening star, dll.) | ±16 |
| Akumulasi/distribusi harian (OBV, A/D, CMF, MFI, volume spike) | ±15 |
| Sentimen berita 48 jam | ±15 |

Skor ≥ 35 = BELI, ≤ −35 = JUAL (mode per jam: ±50). Riwayat harian 5 tahun diambil otomatis sekali per saham.
Akumulasi/distribusi adalah **proksi dari volume**, bukan data broker summary BEI (tidak tersedia gratis). Stop-loss = maks(2× ATR 15m, 0,4× ATR harian), target = 1,5× risiko,
dibulatkan ke fraksi harga BEI. Logika ini ada di `src/analysis/signal.ts`, dan backtest memakai fungsi yang sama.

## Batasan versi gratis

- Harga IDX **tertunda ±10–15 menit** (bukan feed resmi BEI).
- Yahoo Finance bukan API resmi dan bisa berubah atau membatasi akses. Semua akses harga ada di `src/data/yahoo.ts`, jadi mudah diganti.
- Workers gratis: 100 ribu request/hari, **50 fetch dan CPU 10 ms per eksekusi**. Karena itu tiap eksekusi cron hanya memproses
  ±12 saham secara bergiliran. Dengan 20 saham, tiap saham diperbarui kira-kira tiap 10–20 menit.
- D1 gratis: 5 GB, 100 ribu tulis/hari. Data 15 menit yang lebih tua dari 90 hari dihapus otomatis.
- Sentimen berita memakai kata kunci, bukan AI, jadi hasilnya kasar.
- Pembayaran lisensi masih dicatat manual oleh headadmin (belum ada payment gateway).

## Deploy dari HP (tanpa komputer)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/muchlis7771-svg/trading-analisa)

1. Tekan tombol di atas, login Cloudflare, dan hubungkan GitHub jika diminta.
2. Biarkan pengaturan bawaan (database D1 `trading` dibuat otomatis), lalu tekan **Create and deploy**.
3. Buka alamat `https://trading-analisa.<akun>.workers.dev` dan **langsung daftar**. Orang pertama yang mendaftar menjadi headadmin
   (atau isi `ADMIN_EMAIL` di `wrangler.toml`). Tabel database dibuat otomatis saat aplikasi pertama dibuka.
4. Di menu Headadmin, tekan **Ambil data sekarang** untuk mengisi data awal.

Setiap perubahan yang di-push ke repo hasil deploy akan otomatis di-deploy ulang oleh Cloudflare.

## Deploy dari komputer

```bash
npm install
npx wrangler login
npm run deploy
```

## Pengembangan lokal

```bash
npm run db:init:local
npm run dev        # http://localhost:8787
npm test           # uji indikator, sinyal, backtest, sentimen, parser RSS
npm run typecheck
```

## Struktur

```
migrations/0001_init.sql   skema D1 + data awal (fitur, paket, 20 saham)
src/index.ts               API + cron
src/auth.ts                login, sesi, role, cek lisensi fitur
src/ingest.ts              pengambilan data terjadwal + penyimpanan + analisa
src/analysis/              indikator, mesin sinyal & backtest, sentimen
src/data/                  sumber harga (Yahoo) dan berita (RSS)
public/                    tampilan web (HTML/CSS/JS, grafik lightweight-charts)
```

## Catatan lisensi data

Sumber gratis yang dipakai (Yahoo Finance, Bing/Google News RSS) pada umumnya hanya untuk **penggunaan pribadi**.
Data ringkasan saham BEI (idx.co.id) adalah milik BEI; untuk penggunaan komersial perlu izin/berlangganan data resmi BEI.
Jika JTRADING dijual ke pengguna lain, gunakan penyedia data dan berita berlisensi (cukup ganti `src/data/yahoo.ts` dan `src/data/news.ts`).
