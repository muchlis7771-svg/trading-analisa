# Analisa Trading Saham (versi gratis)

Web app responsif (HP & desktop) untuk analisa saham jangka pendek (5 jam – 1 hari), saham Indonesia (IDX) dan AS.
Semuanya berjalan di **Cloudflare paket gratis**: Workers (backend + tampilan), D1 (database `trading`), dan Cron (update otomatis).

> ⚠️ Analisa ini adalah alat bantu keputusan, **bukan jaminan profit**. Backtest pada BBCA 60 hari terakhir
> (Sep–Des 2026) menghasilkan win rate 46% dan total −6,8% setelah biaya. Selalu cek tombol
> "Uji akurasi" per saham sebelum mengikuti sinyalnya, dan selalu pakai stop-loss.

## Fitur

- **User**: dashboard sinyal (BELI / JUAL / TUNGGU) dengan entry, target, dan stop-loss, grafik 15 menit & harian,
  alasan sinyal, berita dan sentimen per saham, riwayat sinyal, watchlist, dan backtest 60 hari.
- **Headadmin**: aktivasi user, pemberian dan pencabutan lisensi (paket, durasi, pembayaran), pengaturan paket dan fitur
  per paket, daftar saham yang dipantau, tombol ambil data manual, akurasi sinyal live, dan log aktivitas.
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
| Sentimen berita 48 jam | ±15 |

Skor ≥ 35 = BELI, ≤ −35 = JUAL. Stop-loss = maks(2× ATR 15m, 0,4× ATR harian), target = 1,5× risiko,
dibulatkan ke fraksi harga BEI. Logika ini ada di `src/analysis/signal.ts`, dan backtest memakai fungsi yang sama.

## Batasan versi gratis

- Harga IDX **tertunda ±10–15 menit** (bukan feed resmi BEI).
- Yahoo Finance bukan API resmi dan bisa berubah atau membatasi akses. Semua akses harga ada di `src/data/yahoo.ts`, jadi mudah diganti.
- Workers gratis: 100 ribu request/hari, **50 fetch dan CPU 10 ms per eksekusi**. Karena itu tiap eksekusi cron hanya memproses
  ±12 saham secara bergiliran. Dengan 20 saham, tiap saham diperbarui kira-kira tiap 10–20 menit.
- D1 gratis: 5 GB, 100 ribu tulis/hari. Data 15 menit yang lebih tua dari 90 hari dihapus otomatis.
- Sentimen berita memakai kata kunci, bukan AI, jadi hasilnya kasar.
- Pembayaran lisensi masih dicatat manual oleh headadmin (belum ada payment gateway).

## Deploy (sekali saja)

Butuh Node.js 20+ dan akun Cloudflare gratis.

```bash
npm install
npx wrangler login                       # login Cloudflare di browser Anda
npx wrangler d1 create trading           # salin database_id ke wrangler.toml
# ubah ADMIN_EMAIL di wrangler.toml menjadi email Anda
npm run db:init:remote                   # membuat semua tabel di D1
npm run deploy                           # aplikasi online di https://trading-analisa.<akun>.workers.dev
```

Lalu buka alamat aplikasi, **daftar dengan email yang sama dengan ADMIN_EMAIL** (otomatis jadi headadmin),
buka menu Headadmin, dan tekan **Ambil data sekarang** untuk mengisi data awal.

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
