-- Penanda riwayat harian 5 tahun sudah diambil, dan detail analisa (pola candle, aliran dana).
ALTER TABLE symbols ADD COLUMN history_backfilled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE signals ADD COLUMN details TEXT NOT NULL DEFAULT '{}';
