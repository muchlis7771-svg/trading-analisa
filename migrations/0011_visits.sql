-- Monitoring pengunjung & penggunaan (tanpa alamat IP).
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  vid TEXT NOT NULL,          -- id acak per perangkat (localStorage), bukan identitas pribadi
  user_id INTEGER,            -- bila sudah masuk
  path TEXT NOT NULL,         -- halaman / fitur (mis. #/stock, #/scanner, #/register)
  detail TEXT,                -- mis. kode saham yang dibuka
  os TEXT, browser TEXT, device TEXT,
  country TEXT, region TEXT, city TEXT,
  ref TEXT,                   -- sumber link (domain asal atau ?ref=)
  screen TEXT
);
CREATE INDEX IF NOT EXISTS idx_visits_at ON visits(at);
CREATE INDEX IF NOT EXISTS idx_visits_vid ON visits(vid);
