-- Catatan perkembangan algoritma: setiap parameter yang ditambah, dikurangi, atau diubah (sebelum -> sesudah + hasil uji).
CREATE TABLE IF NOT EXISTS algo_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  before TEXT,
  after TEXT,
  result TEXT
);
CREATE INDEX IF NOT EXISTS idx_algo_changes_at ON algo_changes(at);
CREATE INDEX IF NOT EXISTS idx_algo_changes_scope ON algo_changes(scope, at);
