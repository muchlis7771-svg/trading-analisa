-- Penilaian live tren jangka pendek (naik & turun dinilai dengan cara yang sama, supaya bisa dibandingkan).
CREATE TABLE IF NOT EXISTS trend_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  at INTEGER NOT NULL,
  dir TEXT NOT NULL,
  strength TEXT NOT NULL,
  price REAL NOT NULL,
  r1 REAL,
  r3 REAL
);
CREATE INDEX IF NOT EXISTS idx_trend_calls_sym ON trend_calls(symbol, at);
CREATE INDEX IF NOT EXISTS idx_trend_calls_open ON trend_calls(r3, at);
