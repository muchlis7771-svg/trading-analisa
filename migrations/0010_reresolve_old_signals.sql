-- Sinyal lama yang ditandai "kedaluwarsa" sebelum harga keluar dicatat tidak punya hasil untung/rugi.
-- Buka lagi agar dihitung ulang otomatis (dengan harga keluar) dan ikut dipelajari mesin.
UPDATE signal_history SET outcome = NULL, closed_at = NULL WHERE outcome IS NOT NULL AND exit_price IS NULL;
