-- Analisa harian/mingguan/bulanan dicatat sekali sehari per aset & dinilai live saat jangka waktunya habis.
CREATE TABLE IF NOT EXISTS swing_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  horizon TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  dir TEXT NOT NULL,
  p REAL NOT NULL,
  trusted INTEGER NOT NULL DEFAULT 0,
  price REAL NOT NULL,
  ret REAL,
  closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_swing_calls_sym ON swing_calls(symbol, made_at);
CREATE INDEX IF NOT EXISTS idx_swing_calls_open ON swing_calls(closed_at, made_at);
