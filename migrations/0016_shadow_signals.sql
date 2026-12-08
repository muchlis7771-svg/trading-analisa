-- Sinyal bayangan: BELI yang ditahan (gerbang pasar/filter/Mode Ketat) tetap dicatat dan dinilai,
-- supaya mesin terus belajar dari saham/koin yang sedang diblokir tanpa menyarankannya ke pengguna.
CREATE TABLE IF NOT EXISTS shadow_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  generated_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  why TEXT,
  score REAL,
  entry REAL NOT NULL,
  target REAL NOT NULL,
  stop_loss REAL NOT NULL,
  factors TEXT,
  outcome TEXT,
  exit_price REAL,
  closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_shadow_symbol_open ON shadow_signals(symbol, outcome);
CREATE INDEX IF NOT EXISTS idx_shadow_market_at ON shadow_signals(market, generated_at);
