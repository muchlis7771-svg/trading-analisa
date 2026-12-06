// Pembelajaran langsung (online): setiap sinyal live yang selesai langsung mengubah bobot faktor,
// tanpa menunggu pelatihan harian. Faktor yang searah dengan sinyal yang MENANG naik sedikit,
// faktor yang searah dengan sinyal yang KALAH turun sedikit (dan sebaliknya untuk faktor yang menentang).
import { FACTOR_CATS, type FactorCat, type Weights } from './signal.ts';

export const ONLINE_RATE = 0.04; // ±4% per hasil
export const ONLINE_MIN = 0.5;
export const ONLINE_MAX = 1.5;

export interface OnlineState { adj: Partial<Record<FactorCat, number>>; n: number; wins: number; pnl: number; last: string | null }

export function emptyOnline(): OnlineState { return { adj: {}, n: 0, wins: 0, pnl: 0, last: null }; }

/** Terapkan satu hasil sinyal. pts = poin mentah per faktor saat sinyal dibuat; pnlPct = hasil bersih setelah biaya. */
export function applyOutcome(st: OnlineState, action: 'BUY' | 'SELL', pts: Partial<Record<FactorCat, number>>, pnlPct: number, label: string): OnlineState {
  const dir = action === 'BUY' ? 1 : -1;
  const win = pnlPct > 0;
  const adj = { ...st.adj };
  for (const [k, v] of Object.entries(pts)) {
    if (!(k in FACTOR_CATS) || !v) continue;
    const agreed = Math.sign(v) === dir; // faktor ini mendukung sinyal
    const good = agreed === win; // mendukung & menang, atau menentang & kalah = faktor benar
    const strength = Math.min(1, Math.abs(v) / 10);
    const cur = adj[k as FactorCat] ?? 1;
    adj[k as FactorCat] = Math.round(Math.max(ONLINE_MIN, Math.min(ONLINE_MAX, cur * Math.exp((good ? 1 : -1) * ONLINE_RATE * strength))) * 1000) / 1000;
  }
  return { adj, n: st.n + 1, wins: st.wins + (win ? 1 : 0), pnl: Math.round((st.pnl + pnlPct) * 100) / 100, last: label };
}

/** Gabungkan bobot hasil pelatihan dengan penyesuaian live (saham & pasar). */
export function combineWeights(base: Weights | null, sym: OnlineState | null, market: OnlineState | null): Weights | null {
  const useSym = sym && sym.n >= 3 ? sym.adj : {};
  const useMkt = market && market.n >= 10 ? market.adj : {};
  const keys = new Set([...Object.keys(base ?? {}), ...Object.keys(useSym), ...Object.keys(useMkt)]) as Set<FactorCat>;
  if (!keys.size) return null;
  const w: Weights = {};
  for (const k of keys) {
    const v = (base?.[k] ?? 1) * (useSym[k] ?? 1) * (useMkt[k] ?? 1);
    w[k] = Math.round(Math.max(0, Math.min(2, v)) * 100) / 100;
  }
  return w;
}
