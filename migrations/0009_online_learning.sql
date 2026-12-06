-- Pembelajaran langsung: penyesuaian bobot faktor dari setiap sinyal live yang selesai (benar/salah).
-- scope = kode saham, atau 'IDX' / 'US' untuk seluruh pasar.
CREATE TABLE IF NOT EXISTS online_weights (
  scope      TEXT PRIMARY KEY,
  adj        TEXT NOT NULL DEFAULT '{}',
  n          INTEGER NOT NULL DEFAULT 0,
  wins       INTEGER NOT NULL DEFAULT 0,
  pnl        REAL NOT NULL DEFAULT 0,
  last       TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
