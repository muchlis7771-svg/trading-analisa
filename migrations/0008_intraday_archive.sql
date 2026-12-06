-- Arsip bar 5 menit per saham per hari (dipadatkan jadi 1 baris teks per hari) supaya riwayat intraday
-- terus bertambah melewati batas ±60 hari dari sumber gratis.
CREATE TABLE IF NOT EXISTS intraday_archive (
  symbol TEXT NOT NULL,
  day    TEXT NOT NULL,          -- tanggal bursa (YYYY-MM-DD, waktu bursa)
  bars   TEXT NOT NULL,          -- "ts0|menit,o,h,l,c,v;menit,o,h,l,c,v;..."
  n      INTEGER NOT NULL,
  PRIMARY KEY (symbol, day)
);
