-- Hanya boleh ada SATU headadmin di seluruh aplikasi.
CREATE UNIQUE INDEX IF NOT EXISTS idx_single_headadmin ON users(role) WHERE role = 'headadmin';
