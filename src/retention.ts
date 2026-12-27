// Retensi data lama. Tidak ada penghapusan otomatis tanpa persetujuan headadmin:
// bawaan = DRY-RUN (hanya menghitung baris yang akan terdampak, sekali sehari).
// Penghapusan baru berjalan bila headadmin menyalakannya di Headadmin → Pemeliharaan data.
import type { Env } from './lib/http.ts';
import { nowSec } from './lib/http.ts';

export interface Policy { id: string; label: string; table: string; where: string; days: number; cut: (d: number) => string | number }
const epoch = (d: number) => nowSec() - d * 86400;
const iso = (d: number) => new Date(epoch(d) * 1000).toISOString().slice(0, 19).replace('T', ' ');
const ymd = (d: number) => iso(d).slice(0, 10);

/** Nama tabel & syarat hanya dari daftar tetap ini, tidak pernah dari masukan pengguna. */
export const POLICIES: Policy[] = [
  { id: 'bars15', label: 'Harga 15 menit', table: 'price_bars', where: "interval = '15m' AND ts < ?", days: 90, cut: epoch },
  { id: 'news', label: 'Berita', table: 'news_items', where: 'published_at < ?', days: 30, cut: epoch },
  { id: 'sessions', label: 'Sesi login kedaluwarsa', table: 'sessions', where: 'expires_at < ?', days: 0, cut: iso },
  { id: 'drops', label: 'Catatan penurunan harga', table: 'drop_events', where: 'at < ?', days: 400, cut: epoch },
  { id: 'trend', label: 'Penilaian tren pendek', table: 'trend_calls', where: 'at < ?', days: 120, cut: epoch },
  { id: 'swing', label: 'Penilaian harian/mingguan/bulanan', table: 'swing_calls', where: 'made_at < ?', days: 400, cut: epoch },
  { id: 'foreign', label: 'Aliran asing', table: 'foreign_flow', where: 'date < ?', days: 60, cut: ymd },
  { id: 'runs', label: 'Riwayat latihan mesin', table: 'learning_runs', where: 'trained_at < ?', days: 400, cut: iso },
  { id: 'changes', label: 'Catatan perubahan algoritma', table: 'algo_changes', where: 'at < ?', days: 400, cut: iso },
  { id: 'archive', label: 'Arsip harga 5 menit', table: 'intraday_archive', where: 'day < ?', days: 4 * 365, cut: ymd },
  { id: 'visits', label: 'Catatan kunjungan', table: 'visits', where: 'at < ?', days: 180, cut: epoch },
];

/** Batas hapus per tabel per hari supaya satu eksekusi tetap ringan dan bisa dihentikan. */
export const DELETE_LIMIT = 2000;
export interface RetentionRow { id: string; label: string; table: string; days: number; affected: number | null; deleted: number }
export interface RetentionReport { at: number; mode: 'dry-run' | 'aktif'; rows: RetentionRow[]; total: number }

export async function retentionMode(env: Env): Promise<'dry-run' | 'aktif'> {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = 'retention_mode'").first<{ value: string }>();
  return r?.value === 'aktif' ? 'aktif' : 'dry-run';
}

/** Hitung (dan bila mode aktif: hapus) data lama. `mode` 'dry-run' tidak pernah menulis ke tabel data. */
export async function runRetention(env: Env, mode: 'dry-run' | 'aktif'): Promise<RetentionReport> {
  const rows: RetentionRow[] = [];
  for (const p of POLICIES) {
    const row: RetentionRow = { id: p.id, label: p.label, table: p.table, days: p.days, affected: null, deleted: 0 };
    try {
      const cut = p.cut(p.days);
      row.affected = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${p.table} WHERE ${p.where}`).bind(cut).first<{ n: number }>())?.n ?? 0;
      if (mode === 'aktif' && row.affected > 0) {
        const r = await env.DB.prepare(`DELETE FROM ${p.table} WHERE rowid IN (SELECT rowid FROM ${p.table} WHERE ${p.where} LIMIT ${DELETE_LIMIT})`).bind(cut).run();
        row.deleted = r.meta?.changes ?? 0;
      }
    } catch (e) { console.log('retensi', p.id, String(e)); }
    rows.push(row);
  }
  const report: RetentionReport = { at: nowSec(), mode, rows, total: rows.reduce((a, r) => a + (r.affected ?? 0), 0) };
  await env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('retention', ?, ?)").bind(JSON.stringify(report), nowSec()).run();
  return report;
}

export async function lastRetention(env: Env): Promise<RetentionReport | null> {
  const r = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'retention'").first<{ data: string }>();
  return r ? JSON.parse(r.data) : null;
}

/** Dipanggil cron: sekali sehari, 03:08 WITA (19:08 UTC). */
export async function scheduledRetention(env: Env, d = new Date()) {
  if (d.getUTCHours() !== 19 || d.getUTCMinutes() !== 8) return null;
  return runRetention(env, await retentionMode(env));
}
