-- Skema database "trading" (Cloudflare D1 / SQLite)

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,           -- PBKDF2-SHA256, format: iter$salt$hash (base64)
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('headadmin','user')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  token       TEXT PRIMARY KEY,           -- SHA-256 dari token cookie
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- Fitur yang bisa dibuka per lisensi
CREATE TABLE features (
  code        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);

-- Paket lisensi yang dijual headadmin
CREATE TABLE plans (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  price_idr     INTEGER NOT NULL DEFAULT 0,
  duration_days INTEGER NOT NULL DEFAULT 30,
  active        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE plan_features (
  plan_id      INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  feature_code TEXT NOT NULL REFERENCES features(code) ON DELETE CASCADE,
  PRIMARY KEY (plan_id, feature_code)
);

-- Lisensi yang dimiliki user (hasil pembelian, diaktifkan headadmin)
CREATE TABLE licenses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id     INTEGER NOT NULL REFERENCES plans(id),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  starts_at   TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL,
  paid_idr    INTEGER NOT NULL DEFAULT 0,
  payment_ref TEXT NOT NULL DEFAULT '',
  granted_by  INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_licenses_user ON licenses(user_id, status, expires_at);

-- Daftar saham yang dipantau
CREATE TABLE symbols (
  symbol          TEXT PRIMARY KEY,        -- format Yahoo: BBCA.JK, AAPL
  name            TEXT NOT NULL DEFAULT '',
  market          TEXT NOT NULL CHECK (market IN ('IDX','US')),
  active          INTEGER NOT NULL DEFAULT 1,
  last_intraday_at TEXT,
  last_daily_at    TEXT,
  last_news_at     TEXT
);

-- Riwayat harga (interval '15m' untuk intraday, '1d' untuk harian)
CREATE TABLE price_bars (
  symbol   TEXT NOT NULL,
  interval TEXT NOT NULL,
  ts       INTEGER NOT NULL,               -- unix detik (UTC)
  open     REAL NOT NULL,
  high     REAL NOT NULL,
  low      REAL NOT NULL,
  close    REAL NOT NULL,
  volume   REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (symbol, interval, ts)
);

-- Berita / isu per saham
CREATE TABLE news_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol       TEXT NOT NULL,
  title        TEXT NOT NULL,
  url          TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT '',
  published_at INTEGER NOT NULL,            -- unix detik
  sentiment    REAL NOT NULL DEFAULT 0,      -- -1 .. 1
  UNIQUE (symbol, url)
);
CREATE INDEX idx_news_symbol ON news_items(symbol, published_at DESC);

-- Hasil analisa terbaru per saham (satu baris per saham, ditimpa tiap update)
CREATE TABLE signals (
  symbol       TEXT PRIMARY KEY,
  generated_at INTEGER NOT NULL,
  price        REAL NOT NULL,
  action       TEXT NOT NULL CHECK (action IN ('BUY','SELL','HOLD')),
  score        REAL NOT NULL,                -- -100 .. 100
  confidence   TEXT NOT NULL,                -- rendah / sedang / tinggi
  entry        REAL,
  target       REAL,
  stop_loss    REAL,
  reasons      TEXT NOT NULL DEFAULT '[]',   -- JSON array alasan
  indicators   TEXT NOT NULL DEFAULT '{}'    -- JSON snapshot indikator
);

-- Riwayat sinyal untuk evaluasi akurasi
CREATE TABLE signal_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol       TEXT NOT NULL,
  generated_at INTEGER NOT NULL,
  action       TEXT NOT NULL,
  score        REAL NOT NULL,
  entry        REAL,
  target       REAL,
  stop_loss    REAL,
  outcome      TEXT                          -- target / stop / expired / NULL (belum)
);
CREATE INDEX idx_sighist_symbol ON signal_history(symbol, generated_at DESC);

CREATE TABLE watchlists (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol  TEXT NOT NULL REFERENCES symbols(symbol) ON DELETE CASCADE,
  PRIMARY KEY (user_id, symbol)
);

CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER,
  action     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ===== Data awal =====
INSERT INTO features (code, name, description) VALUES
  ('signals_idx',    'Sinyal saham IDX',        'Sinyal beli/jual dan rencana entry, target, stop-loss untuk saham Indonesia'),
  ('signals_global', 'Sinyal saham luar negeri', 'Sinyal untuk saham AS'),
  ('news',           'Berita & isu per saham',   'Berita terbaru dan skor sentimen per saham'),
  ('watchlist',      'Watchlist pribadi',        'Menyimpan daftar saham pilihan'),
  ('backtest',       'Uji akurasi (backtest)',   'Menguji strategi sinyal pada data 60 hari terakhir');

INSERT INTO plans (code, name, price_idr, duration_days) VALUES
  ('basic', 'Basic (IDX)', 99000, 30),
  ('pro',   'Pro (IDX + Global + Backtest)', 249000, 30);

INSERT INTO plan_features (plan_id, feature_code)
  SELECT p.id, f.code FROM plans p, features f
  WHERE p.code = 'basic' AND f.code IN ('signals_idx','news','watchlist');
INSERT INTO plan_features (plan_id, feature_code)
  SELECT p.id, f.code FROM plans p, features f WHERE p.code = 'pro';

INSERT INTO symbols (symbol, name, market) VALUES
  ('BBCA.JK','Bank Central Asia','IDX'),
  ('BBRI.JK','Bank Rakyat Indonesia','IDX'),
  ('BMRI.JK','Bank Mandiri','IDX'),
  ('BBNI.JK','Bank Negara Indonesia','IDX'),
  ('TLKM.JK','Telkom Indonesia','IDX'),
  ('ASII.JK','Astra International','IDX'),
  ('GOTO.JK','GoTo Gojek Tokopedia','IDX'),
  ('ANTM.JK','Aneka Tambang','IDX'),
  ('ADRO.JK','Alamtri Resources Indonesia','IDX'),
  ('UNVR.JK','Unilever Indonesia','IDX'),
  ('ICBP.JK','Indofood CBP','IDX'),
  ('MDKA.JK','Merdeka Copper Gold','IDX'),
  ('PGAS.JK','Perusahaan Gas Negara','IDX'),
  ('INCO.JK','Vale Indonesia','IDX'),
  ('AMMN.JK','Amman Mineral','IDX'),
  ('AAPL','Apple','US'),
  ('MSFT','Microsoft','US'),
  ('NVDA','NVIDIA','US'),
  ('TSLA','Tesla','US'),
  ('AMZN','Amazon','US');
