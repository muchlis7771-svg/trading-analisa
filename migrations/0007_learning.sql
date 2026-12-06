-- Mesin belajar: bobot faktor per saham + riwayat pelatihan, dan catatan hasil sinyal live yang lebih lengkap.
CREATE TABLE IF NOT EXISTS learned_weights (
  symbol TEXT PRIMARY KEY,
  weights TEXT NOT NULL DEFAULT '{}',
  accepted INTEGER NOT NULL DEFAULT 0,
  stats TEXT NOT NULL DEFAULT '{}',
  trained_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS learning_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  trained_at TEXT NOT NULL DEFAULT (datetime('now')),
  samples INTEGER, test_from INTEGER, test_to INTEGER,
  base_trades INTEGER, base_win REAL, base_pnl REAL,
  new_trades INTEGER, new_win REAL, new_pnl REAL,
  accepted INTEGER
);
CREATE INDEX IF NOT EXISTS idx_runs_symbol ON learning_runs(symbol, id);
ALTER TABLE signal_history ADD COLUMN confidence TEXT;
ALTER TABLE signal_history ADD COLUMN factors TEXT DEFAULT '{}';
ALTER TABLE signal_history ADD COLUMN exit_price REAL;
ALTER TABLE signal_history ADD COLUMN closed_at INTEGER;
