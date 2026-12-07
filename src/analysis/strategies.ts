// Strategi pemindai siap pakai (harian, dari harga penutupan). Setiap strategi juga DIUJI pada riwayat
// semua saham daftar pemindai: berapa sering harga naik 5 hari bursa setelah sinyal (setelah biaya),
// dibanding rata-rata semua hari (dasar). Strategi yang tidak lebih baik dari dasar ditandai jujur.
import { ROUND_TRIP_FEE_PCT, type Market } from './signal.ts';

export interface CloseSeries { symbol: string; close: number[]; last?: number | null }
interface Ctx { c: number[]; ma20: number[]; ma50: number[]; ma200: number[]; rsi: number[] }

const sma = (v: number[], n: number) => {
  const out = new Array(v.length).fill(NaN);
  let s = 0;
  for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) out[i] = s / n; }
  return out;
};
const rsi14 = (v: number[]) => {
  const out = new Array(v.length).fill(NaN);
  let g = 0, l = 0;
  for (let i = 1; i < v.length; i++) {
    const d = v[i] - v[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= 14) { g += up / 14; l += dn / 14; if (i === 14) out[i] = 100 - 100 / (1 + g / (l || 1e-9)); continue; }
    g = (g * 13 + up) / 14; l = (l * 13 + dn) / 14;
    out[i] = 100 - 100 / (1 + g / (l || 1e-9));
  }
  return out;
};
const maxOf = (v: number[], from: number, to: number) => { let m = -Infinity; for (let k = Math.max(0, from); k < to; k++) m = Math.max(m, v[k]); return m; };

export interface Strategy { id: string; icon: string; name: string; desc: string; hit: (x: Ctx, i: number) => boolean }

export const STRATEGIES: Strategy[] = [
  { id: 'uptrend', icon: '⏳', name: 'Tren naik jangka panjang', desc: 'Harga di atas MA50, MA50 di atas MA200, dan MA200 ikut naik.',
    hit: (x, i) => x.c[i] > x.ma50[i] && x.ma50[i] > x.ma200[i] && x.ma200[i] > x.ma200[i - 20] },
  { id: 'recovery', icon: '🧗', name: 'Pemulihan jangka pendek', desc: 'Masih di bawah MA20, tetapi RSI baru keluar dari jenuh jual (<30) dan harga naik 3 hari.',
    hit: (x, i) => x.c[i] < x.ma20[i] && Math.min(...x.rsi.slice(i - 5, i)) < 30 && x.rsi[i] > 35 && x.c[i] > x.c[i - 3] },
  { id: 'momentum', icon: '🚀', name: 'Momentum kuat', desc: 'Naik >8% dalam 20 hari, di atas MA20 & MA50, dekat harga tertinggi 1 tahun.',
    hit: (x, i) => x.c[i] > x.ma20[i] && x.ma20[i] > x.ma50[i] && x.c[i] / x.c[i - 20] > 1.08 && x.c[i] >= 0.95 * maxOf(x.c, i - 250, i + 1) },
  { id: 'emerging', icon: '🌋', name: 'Awal reli', desc: 'MA20 baru memotong ke atas MA50 dalam 5 hari terakhir dan harga di atas MA20.',
    hit: (x, i) => x.c[i] > x.ma20[i] && x.ma20[i] > x.ma50[i] && x.ma20[i - 5] <= x.ma50[i - 5] },
  { id: 'pullback', icon: '🧐', name: 'Koreksi dalam tren naik', desc: 'Di atas MA200, turun 4–10% dari puncak 20 hari, RSI 40–55 (beli saat koreksi).',
    hit: (x, i) => { const h = maxOf(x.c, i - 20, i + 1), dd = 1 - x.c[i] / h; return x.c[i] > x.ma200[i] && dd >= 0.04 && dd <= 0.1 && x.rsi[i] >= 40 && x.rsi[i] <= 55; } },
  { id: 'breakout', icon: '📈', name: 'Tembus tertinggi 20 hari', desc: 'Penutupan di atas harga tertinggi 20 hari sebelumnya, di atas MA50.',
    hit: (x, i) => x.c[i] > maxOf(x.c, i - 20, i) && x.c[i] > x.ma50[i] },
  { id: 'oversold', icon: '🎯', name: 'Jenuh jual (spekulatif)', desc: 'RSI di bawah 30: sudah turun dalam, kadang memantul, sering juga terus turun.',
    hit: (x, i) => x.rsi[i] < 30 },
];

export const HOLD_DAYS = 5;

export interface StrategyResult {
  id: string; icon: string; name: string; desc: string;
  matches: { symbol: string; price: number; chg20: number; rsi: number }[];
  test: { n: number; winRate: number | null; avgRetPct: number | null; baseWinRate: number | null; baseAvgPct: number | null; better: boolean };
}

export function runStrategies(series: CloseSeries[], market: Market): StrategyResult[] {
  const fee = ROUND_TRIP_FEE_PCT[market];
  const ctxs = series.filter((s) => s.close.length >= 260).map((s) => ({ s, x: { c: s.close, ma20: sma(s.close, 20), ma50: sma(s.close, 50), ma200: sma(s.close, 200), rsi: rsi14(s.close) } as Ctx }));
  // Dasar: semua hari (tanpa strategi), 5 hari bursa ke depan.
  let bn = 0, bw = 0, bs = 0;
  for (const { x } of ctxs) for (let i = 210; i < x.c.length - HOLD_DAYS; i++) { const r = (x.c[i + HOLD_DAYS] / x.c[i] - 1) * 100 - fee; bn++; bs += r; if (r > 0) bw++; }
  const baseWinRate = bn ? Math.round((bw / bn) * 1000) / 10 : null, baseAvg = bn ? Math.round((bs / bn) * 100) / 100 : null;
  return STRATEGIES.map((st) => {
    let n = 0, w = 0, sum = 0;
    const matches: StrategyResult['matches'] = [];
    for (const { s, x } of ctxs) {
      let next = 0; // satu sinyal per 5 hari per saham (tidak tumpang tindih)
      for (let i = 210; i < x.c.length; i++) {
        let ok = false;
        try { ok = st.hit(x, i); } catch { ok = false; }
        if (!ok) continue;
        if (i === x.c.length - 1) matches.push({ symbol: s.symbol, price: x.c[i], chg20: Math.round((x.c[i] / x.c[i - 20] - 1) * 1000) / 10, rsi: Math.round(x.rsi[i]) });
        if (i < next || i + HOLD_DAYS >= x.c.length) continue;
        const r = (x.c[i + HOLD_DAYS] / x.c[i] - 1) * 100 - fee;
        n++; sum += r; if (r > 0) w++;
        next = i + HOLD_DAYS;
      }
    }
    const winRate = n ? Math.round((w / n) * 1000) / 10 : null, avg = n ? Math.round((sum / n) * 100) / 100 : null;
    return {
      id: st.id, icon: st.icon, name: st.name, desc: st.desc,
      matches: matches.sort((a, b) => b.chg20 - a.chg20).slice(0, 12),
      test: { n, winRate, avgRetPct: avg, baseWinRate, baseAvgPct: baseAvg, better: n >= 30 && avg !== null && baseAvg !== null && avg > baseAvg + 0.1 && avg > 0 },
    };
  });
}
