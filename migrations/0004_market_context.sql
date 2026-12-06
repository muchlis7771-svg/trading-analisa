-- Data konteks pasar (IHSG, S&P 500, USD/IDR, VIX) dan jadwal berita makro.
CREATE TABLE IF NOT EXISTS market_context (
  key        TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
