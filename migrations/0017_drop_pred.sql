-- Perkiraan tren turun saat penurunan tercatat, dan titik terendah sesudahnya (untuk menilai perkiraan secara live).
ALTER TABLE drop_events ADD COLUMN pred TEXT;
ALTER TABLE drop_events ADD COLUMN low_pct REAL;
