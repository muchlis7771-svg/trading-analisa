-- Pasar kripto (24 jam): tabel symbols dibuat ulang agar market boleh 'CRYPTO'.
-- Watchlist dicadangkan dulu karena DROP TABLE memicu ON DELETE CASCADE.
CREATE TABLE IF NOT EXISTS wl_backup AS SELECT * FROM watchlists;
CREATE TABLE symbols_new (
  symbol          TEXT PRIMARY KEY,
  name            TEXT NOT NULL DEFAULT '',
  market          TEXT NOT NULL CHECK (market IN ('IDX','US','CRYPTO')),
  active          INTEGER NOT NULL DEFAULT 1,
  last_intraday_at TEXT,
  last_daily_at    TEXT,
  last_news_at     TEXT,
  history_backfilled INTEGER NOT NULL DEFAULT 0
);
INSERT INTO symbols_new (symbol, name, market, active, last_intraday_at, last_daily_at, last_news_at, history_backfilled)
  SELECT symbol, name, market, active, last_intraday_at, last_daily_at, last_news_at, history_backfilled FROM symbols;
DROP TABLE symbols;
ALTER TABLE symbols_new RENAME TO symbols;
INSERT OR IGNORE INTO watchlists (user_id, symbol) SELECT user_id, symbol FROM wl_backup;
DROP TABLE wl_backup;
INSERT OR IGNORE INTO symbols (symbol, name, market) VALUES
  ('BTC-USD', 'Bitcoin', 'CRYPTO'),
  ('ETH-USD', 'Ethereum', 'CRYPTO'),
  ('SOL-USD', 'Solana', 'CRYPTO'),
  ('BNB-USD', 'BNB', 'CRYPTO'),
  ('XRP-USD', 'XRP', 'CRYPTO');
INSERT OR IGNORE INTO features (code, name, description) VALUES ('signals_crypto', 'Sinyal kripto (BTC & altcoin)', 'Analisa, sinyal, pemindai & mesin belajar kripto 24 jam');
INSERT OR IGNORE INTO plan_features (plan_id, feature_code) SELECT id, 'signals_crypto' FROM plans WHERE code = 'pro';
