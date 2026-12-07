-- Pembelian lisensi (transfer manual/QRIS) dan inbox pesan untuk headadmin.
CREATE TABLE IF NOT EXISTS orders (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id     INTEGER NOT NULL REFERENCES plans(id),
  amount_idr  INTEGER NOT NULL,          -- harga paket + kode unik 3 digit
  status      TEXT NOT NULL DEFAULT 'menunggu_bayar', -- menunggu_bayar, menunggu_cek, disetujui, ditolak, batal
  proof       TEXT,                      -- foto bukti transfer (data URL, diperkecil di HP)
  note        TEXT NOT NULL DEFAULT '',
  admin_note  TEXT NOT NULL DEFAULT '',
  license_id  INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at     TEXT,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER,
  name        TEXT NOT NULL DEFAULT '',
  contact     TEXT NOT NULL DEFAULT '',  -- no. WA / email balasan
  topic       TEXT NOT NULL DEFAULT 'umum', -- umum, registrasi, pembayaran, bantuan
  body        TEXT NOT NULL,
  order_id    INTEGER,
  status      TEXT NOT NULL DEFAULT 'baru', -- baru, diproses, selesai
  admin_note  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status, created_at);
INSERT OR IGNORE INTO settings (key, value) VALUES ('admin_wa', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('pay_info', '');
