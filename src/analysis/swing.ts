// Trading harian, mingguan, bulanan (swing) dari grafik HARIAN — terpisah dari sinyal live intraday,
// jadi tidak mengubah BELI/TUNGGU yang sudah berjalan. Keadaan: tren (EMA20 vs EMA50), momentum 20 hari, RSI.
// Peluang naik per keadaan dipelajari di 60% awal riwayat, diuji sekali di 40% akhir. Arah hanya
// disebut (NAIK/TURUN) bila keadaan itu tepat >52% di latih DAN uji; selain itu "netral".
import { ema, rsi, type Bar } from './indicators.ts';
import type { Market } from './signal.ts';

export const SWING_H = { harian: 1, mingguan: 5, bulanan: 21 } as const;
export type SwingH = keyof typeof SWING_H;
export interface SwingState { n: number; pUp: number; avg: number; q25: number; q75: number }
export interface SwingKey { train: SwingState; test: SwingState; call: 'naik' | 'turun' | 'netral'; testAcc: number; trusted: boolean }
export interface SwingHModel { keys: Record<string, SwingKey>; test: { calls: number; acc: number; base: number; coverage: number; avgNaik: number } }
export interface SwingModel { trained: number; h: Record<SwingH, SwingHModel> }
export interface SwingCall { dir: 'naik' | 'turun' | 'netral'; p: number; avg: number; trusted: boolean; testAcc: number; n: number; target: number | null; stop: number | null }

const FEE: Record<Market, number> = { IDX: 0.4, US: 0.1, CRYPTO: 0.3 };
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const q = (a: number[], p: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const k = (s.length - 1) * p, lo = Math.floor(k); return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (k - lo); };

function keyAt(c: number[], e20: number[], e50: number[], rr: number[], i: number) {
  if (i < 60) return null;
  const tr = e20[i] >= e50[i] ? 'naik' : 'turun';
  const mom = c[i] >= c[i - 20] ? '+' : '-';
  const r = rr[i] ?? 50;
  const rs = r < 35 ? 'rendah' : r > 65 ? 'tinggi' : 'sedang';
  return `${tr}|${mom}|${rs}`;
}

interface Obs { ts: number; key: string; ret: number }
function observe(bars: Bar[], h: number): Obs[] {
  const c = bars.map((b) => b.close), e20 = ema(c, 20), e50 = ema(c, 50), rr = rsi(c, 14);
  const step = h >= 21 ? 5 : h >= 5 ? 2 : 1, out: Obs[] = [];
  for (let i = 60; i + h < c.length; i += step) {
    const k = keyAt(c, e20, e50, rr, i);
    if (k) out.push({ ts: bars[i].ts, key: k, ret: (c[i + h] / c[i] - 1) * 100 });
  }
  return out;
}

function st(o: Obs[]): SwingState {
  const r = o.map((x) => x.ret);
  return { n: o.length, pUp: o.length ? r1((r.filter((x) => x > 0).length / o.length) * 100) : 50, avg: r.length ? r2(r.reduce((a, b) => a + b, 0) / r.length) : 0, q25: r2(q(r, 0.25)), q75: r2(q(r, 0.75)) };
}

export function trainSwing(series: Bar[][], market: Market): SwingModel | null {
  const h: any = {};
  let trained = 0;
  for (const [name, H] of Object.entries(SWING_H) as [SwingH, number][]) {
    const all: Obs[] = [];
    for (const b of series) all.push(...observe(b, H));
    if (all.length < 300) continue;
    trained = Math.max(trained, all.length);
    all.sort((a, b) => a.ts - b.ts);
    const cut = all[Math.floor(all.length * 0.6)].ts;
    // Jarak H hari antara latih & uji supaya hasil latih tidak "mengintip" periode uji.
    const tr = all.filter((o) => o.ts < cut - H * 86400), te = all.filter((o) => o.ts >= cut);
    // Patokan jujur: "selalu bilang naik" di periode uji. Arah baru dipercaya bila lebih tepat dari patokan ini.
    const baseUp = (te.filter((o) => o.ret > 0).length / (te.length || 1)) * 100;
    const keys: Record<string, SwingKey> = {};
    let calls = 0, ok = 0, naikSum = 0, naikN = 0;
    for (const k of new Set(all.map((o) => o.key))) {
      const a = st(tr.filter((o) => o.key === k)), tObs = te.filter((o) => o.key === k), b = st(tObs);
      const call: SwingKey['call'] = a.n >= 60 && a.pUp >= 55 && a.avg > FEE[market] / 2 ? 'naik' : a.n >= 60 && a.pUp <= 45 && a.avg < 0 ? 'turun' : 'netral';
      const hit = call === 'naik' ? tObs.filter((o) => o.ret > 0).length : call === 'turun' ? tObs.filter((o) => o.ret < 0).length : 0;
      const testAcc = tObs.length && call !== 'netral' ? r1((hit / tObs.length) * 100) : 0;
      const trusted = call !== 'netral' && tObs.length >= 30 && testAcc > 52 && testAcc > (call === 'naik' ? baseUp : 100 - baseUp) + 1;
      keys[k] = { train: a, test: b, call, testAcc, trusted };
      if (trusted) { calls += tObs.length; ok += hit; if (call === 'naik') { naikSum += tObs.reduce((s, o) => s + o.ret, 0); naikN += tObs.length; } }
    }
    h[name] = { keys, test: { calls, acc: calls ? r1((ok / calls) * 100) : 0, base: r1((te.filter((o) => o.ret > 0).length / (te.length || 1)) * 100), coverage: r1((calls / (te.length || 1)) * 100), avgNaik: naikN ? r2(naikSum / naikN) : 0 } };
  }
  return Object.keys(h).length ? { trained, h } : null;
}

/** Arah harian/mingguan/bulanan saat ini (ringan, untuk analisa live). Tidak mengubah sinyal BELI/TUNGGU. */
export function swingNow(daily: Bar[], price: number, model: SwingModel | null): Record<SwingH, SwingCall | null> | null {
  if (!model || daily.length < 70) return null;
  const c = daily.map((b) => b.close);
  c[c.length - 1] = price || c[c.length - 1];
  const i = c.length - 1, k = keyAt(c, ema(c, 20), ema(c, 50), rsi(c, 14), i);
  if (!k) return null;
  const out: any = {};
  for (const name of Object.keys(SWING_H) as SwingH[]) {
    const m = model.h?.[name]?.keys?.[k];
    if (!m) { out[name] = null; continue; }
    const dir = m.trusted ? m.call : 'netral';
    out[name] = { dir, p: m.train.pUp, avg: m.train.avg, trusted: m.trusted, testAcc: m.testAcc, n: m.train.n,
      target: dir === 'naik' ? r2(price * (1 + Math.max(m.train.q75, FEE.US) / 100)) : null,
      stop: dir === 'naik' ? r2(price * (1 + Math.min(m.train.q25, -0.5) / 100)) : null };
  }
  out.key = k;
  return out;
}

export const SWING_KEY_LABEL = (k: string) => {
  const [tr, mom, rs] = k.split('|');
  return `tren ${tr}, momentum 20 hari ${mom === '+' ? 'positif' : 'negatif'}, RSI ${rs}`;
};
