// Menyimpan hasil mesin belajar (dari GitHub Actions harian atau dari browser headadmin).
import { FACTOR_CATS } from './analysis/signal.ts';
import { Env, HttpError, nowSec } from './lib/http.ts';

const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Statement untuk menyimpan 1 hasil pelatihan; dijalankan dalam batch oleh pemanggil. */
export function learningStatements(env: Env, symbol: string, b: any): D1PreparedStatement[] {
  const weights: Record<string, number> = {};
  for (const [k, v] of Object.entries(b?.weights ?? {})) {
    if (!(k in FACTOR_CATS) || typeof v !== 'number' || !(v >= 0 && v <= 2)) throw new HttpError(400, 'Bobot tidak valid');
    weights[k] = Math.round(v * 100) / 100;
  }
  const t = b?.test ?? {};
  const accepted = b?.accepted ? 1 : 0;
  return [
    env.DB.prepare(
      `INSERT INTO learned_weights (symbol, weights, accepted, stats, trained_at) VALUES (?,?,?,?, datetime('now'))
       ON CONFLICT(symbol) DO UPDATE SET weights = excluded.weights, accepted = excluded.accepted, stats = excluded.stats, trained_at = excluded.trained_at`,
    ).bind(symbol, JSON.stringify(weights), accepted, JSON.stringify({ cats: (b?.cats ?? []).slice(0, 30), test: t, samples: num(b?.samples), note: String(b?.note ?? '').slice(0, 300) })),
    env.DB.prepare(
      `INSERT INTO learning_runs (symbol, samples, test_from, test_to, base_trades, base_win, base_pnl, new_trades, new_win, new_pnl, accepted)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(symbol, num(b?.samples), num(t.fromTs), num(t.toTs), num(t.base?.trades), num(t.base?.winRate), num(t.base?.totalPnlPct), num(t.learned?.trades), num(t.learned?.winRate), num(t.learned?.totalPnlPct), accepted),
  ];
}

/** Ambil hasil pelatihan harian (GitHub Actions) bila ada yang baru. Dicek paling sering tiap 30 menit. */
export async function syncLearning(env: Env): Promise<{ fetched: boolean; stored?: number; error?: string }> {
  if (!env.LEARNING_URL) return { fetched: false };
  const meta = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'learning_meta'").first<{ data: string }>();
  const m = meta ? JSON.parse(meta.data) : { lastCheck: 0, trainedAt: '' };
  if (nowSec() - m.lastCheck < 30 * 60) return { fetched: false };
  m.lastCheck = nowSec();
  const save = () =>
    env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('learning_meta', ?, ?)").bind(JSON.stringify(m), nowSec()).run();
  try {
    const res = await fetch(env.LEARNING_URL, { headers: { 'User-Agent': 'jtrading-worker' } });
    if (res.status === 404) { await save(); return { fetched: true }; } // belum ada pelatihan pertama
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j: any = await res.json();
    if (!j?.trainedAt || j.trainedAt <= m.trainedAt) { await save(); return { fetched: true }; }
    const active = await env.DB.prepare('SELECT symbol FROM symbols WHERE active = 1').all<{ symbol: string }>();
    const known = new Set(active.results.map((r) => r.symbol));
    const stmts: D1PreparedStatement[] = [];
    let stored = 0;
    for (const [sym, r] of Object.entries<any>(j.results ?? {})) {
      if (!known.has(sym)) continue;
      try { stmts.push(...learningStatements(env, sym, r)); stored++; } catch { /* lewati data rusak */ }
    }
    stmts.push(env.DB.prepare("DELETE FROM learning_runs WHERE trained_at < datetime('now', '-400 days')"));
    await env.DB.batch(stmts);
    m.trainedAt = j.trainedAt;
    m.error = null;
    await save();
    return { fetched: true, stored };
  } catch (e) {
    m.error = String(e).slice(0, 200);
    await save();
    return { fetched: true, error: 'belajar: ' + m.error };
  }
}
