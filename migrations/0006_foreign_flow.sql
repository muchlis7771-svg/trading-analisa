-- Beli/jual investor asing harian per saham (sumber: ringkasan saham BEI).
CREATE TABLE IF NOT EXISTS foreign_flow (
  code TEXT NOT NULL,
  date TEXT NOT NULL,
  close REAL, prev REAL, volume REAL, value REAL, freq REAL,
  fbuy REAL, fsell REAL,
  PRIMARY KEY (code, date)
);
CREATE INDEX IF NOT EXISTS idx_foreign_date ON foreign_flow(date);
