-- Pelacak penyebab penurunan: setiap penurunan saham/koin beserta dugaan penyebab dan apa yang terjadi sesudahnya.
CREATE TABLE IF NOT EXISTS drop_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  drop_pct REAL NOT NULL,
  hour_pct REAL,
  price REAL NOT NULL,
  action TEXT,
  causes TEXT NOT NULL,
  after_pct REAL,
  after_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_drop_symbol_at ON drop_events(symbol, at);
CREATE INDEX IF NOT EXISTS idx_drop_market_at ON drop_events(market, at);
