// Belajar dari riwayat HARIAN panjang (sebanyak yang tersedia gratis, ±10–25 tahun) per kondisi pasar.
// Dijalankan di GitHub Actions (terlalu berat untuk Worker gratis).
//
// - Setiap hari bursa diberi label kondisi: krisis/isu besar, bergejolak, tren turun, normal
//   (dari kalender peristiwa, VIX, volatilitas & posisi indeks terhadap rata-rata 200 hari).
// - Untuk tiap kondisi, faktor harian (tren, RSI, breakout, candlestick, akumulasi/distribusi,
//   arah indeks) dinilai: seberapa sering arahnya benar untuk hari bursa berikutnya.
// - Walk-forward: belajar dari data sebelum 2 tahun terakhir, diuji pada 2 tahun terakhir.
//   Bobot per kondisi hanya dipakai bila lolos uji.
// - Juga dicatat perilaku saham di setiap kondisi & peristiwa (pemilu, krisis, perang, demo).
import type { Bar } from './indicators.ts';
import { ema, rsi } from './indicators.ts';
import { buildFlow, flowAt } from './flow.ts';
import { detectPatterns, patternScore } from './patterns.ts';
import { EVENTS, KIND_LABEL, REGIME_LABEL, regimeOf } from './regime.ts';
import type { EventKind, Regime } from './regime.ts';
import { FACTOR_CATS } from './signal.ts';
import type { FactorCat, Market, Weights } from './signal.ts';

const DAILY_CATS: FactorCat[] = ['trend_daily', 'rsi_daily', 'breakout', 'candle_daily', 'flow', 'context'];
const REGIMES: Regime[] = ['krisis', 'volatil', 'turun', 'normal'];
const ymd = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

export interface RegimeStat {
  key: string;
  label: string;
  days: number;
  avgRetPct: number; // rata-rata perubahan harian
  upPct: number; // % hari naik
  volPct: number; // volatilitas harian
  signalAcc: number | null; // % arah skor faktor harian benar
}

export interface DailyLearnResult {
  years: number;
  from: string;
  days: number;
  currentRegime: Regime;
  weightsByRegime: Partial<Record<Regime, Weights>>;
  accepted: boolean;
  test: { from: string; calls: number; baseAcc: number | null; newAcc: number | null; baseExpPct: number; newExpPct: number };
  regimes: RegimeStat[];
  kinds: RegimeStat[]; // per jenis peristiwa (pemilu ID/AS, krisis, perang, demo, kebijakan)
  events: { name: string; kind: EventKind; start: string; end: string; changePct: number; maxDrawdownPct: number }[];
}

type S = { day: string; regime: Regime; kinds: EventKind[]; pts: Partial<Record<FactorCat, number>>; r: number };

function fitRegime(samples: S[]): Partial<Record<Regime, Weights>> {
  const out: Partial<Record<Regime, Weights>> = {};
  for (const reg of REGIMES) {
    const rs = samples.filter((x) => x.regime === reg && x.r !== 0);
    const w: Weights = {};
    for (const cat of DAILY_CATS) {
      const act = rs.filter((x) => (x.pts[cat] ?? 0) !== 0);
      const n = act.length;
      if (n < 30) continue;
      const h = act.filter((x) => Math.sign(x.pts[cat]!) === Math.sign(x.r)).length / n;
      const v = Math.round(Math.max(0, Math.min(2, 1 + 8 * (h - 0.5) * (n / (n + 150)))) * 20) / 20;
      if (v !== 1) w[cat] = v;
    }
    out[reg] = w;
  }
  return out;
}

const scoreOf = (x: S, w?: Weights) => DAILY_CATS.reduce((a, c) => a + (x.pts[c] ?? 0) * (w?.[c] ?? 1), 0);

function stat(key: string, label: string, list: S[]): RegimeStat {
  const n = list.length;
  const mean = n ? list.reduce((a, x) => a + x.r, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(list.reduce((a, x) => a + (x.r - mean) ** 2, 0) / (n - 1)) : 0;
  const calls = list.filter((x) => Math.abs(scoreOf(x)) >= 10 && x.r !== 0);
  const hit = calls.filter((x) => Math.sign(scoreOf(x)) === Math.sign(x.r)).length;
  return {
    key,
    label,
    days: n,
    avgRetPct: r2(mean * 100),
    upPct: n ? Math.round((list.filter((x) => x.r > 0).length / n) * 100) : 0,
    volPct: r2(sd * 100),
    signalAcc: calls.length >= 20 ? r1((hit / calls.length) * 100) : null,
  };
}

/**
 * @param daily riwayat harian saham (lama -> baru)
 * @param index riwayat harian indeks pasar (^JKSE untuk IDX, ^GSPC untuk AS)
 * @param vix riwayat harian ^VIX
 */
export function learnDaily(daily: Bar[], index: Bar[], vix: Bar[], market: Market): DailyLearnResult | null {
  const n = daily.length;
  if (n < 600) return null;
  const c = daily.map((b) => b.close);
  const e20 = ema(c, 20), e50 = ema(c, 50), rs = rsi(c, 14);
  const fl = buildFlow(daily);
  const vixBy = new Map(vix.map((b) => [ymd(b.ts), b.close]));
  const ic = index.map((b) => b.close);
  const iMa200: number[] = ic.map((_, k) => (k >= 199 ? ic.slice(k - 199, k + 1).reduce((a, b) => a + b, 0) / 200 : NaN));
  const iMa50: number[] = ic.map((_, k) => (k >= 49 ? ic.slice(k - 49, k + 1).reduce((a, b) => a + b, 0) / 50 : NaN));
  const iRet = ic.map((v, k) => (k ? Math.log(v / ic[k - 1]) : 0));
  const iVol20 = iRet.map((_, k) => {
    if (k < 20) return NaN;
    const w = iRet.slice(k - 19, k + 1), m = w.reduce((a, b) => a + b, 0) / 20;
    return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / 19);
  });
  const idxPos = new Map(index.map((b, k) => [ymd(b.ts), k]));
  let lastVix: number | null = null;

  const samples: S[] = [];
  let lastRegime: Regime = 'normal';
  for (let i = 60; i < n; i++) {
    const day = ymd(daily[i].ts);
    const k = idxPos.get(day);
    const vx: number | null = vixBy.get(day) ?? lastVix;
    lastVix = vx ?? lastVix;
    const below = k !== undefined && Number.isFinite(iMa200[k]) ? ic[k] < iMa200[k] : false;
    let volRatio: number | null = null;
    if (k !== undefined && k >= 270 && Number.isFinite(iVol20[k])) {
      const hist = iVol20.slice(k - 250, k).filter(Number.isFinite).sort((a, b) => a - b);
      volRatio = hist.length ? iVol20[k] / hist[Math.floor(hist.length / 2)] : null;
    }
    const regime = regimeOf(market, day, vx ?? null, below, volRatio);
    lastRegime = regime;
    if (i >= n - 1) break;
    const pts: Partial<Record<FactorCat, number>> = {};
    if (c[i] > e20[i] && e20[i] > e50[i]) pts.trend_daily = 20;
    else if (c[i] < e20[i] && e20[i] < e50[i]) pts.trend_daily = -20;
    if (rs[i] > 75) pts.rsi_daily = -8;
    else if (rs[i] < 25) pts.rsi_daily = 8;
    const hi20 = Math.max(...daily.slice(i - 20, i).map((b) => b.high));
    const lo20 = Math.min(...daily.slice(i - 20, i).map((b) => b.low));
    if (c[i] > hi20) pts.breakout = 8;
    else if (c[i] < lo20) pts.breakout = -8;
    const ps = patternScore(detectPatterns(daily, i), 10);
    if (ps) pts.candle_daily = ps;
    const f = flowAt(daily, fl, i);
    if (f && f.score) pts.flow = f.score;
    if (k !== undefined && Number.isFinite(iMa50[k])) pts.context = ic[k] > iMa50[k] ? 5 : -5;
    const kinds = EVENTS.filter((e) => e.markets.includes(market) && day >= e.start && day <= e.end).map((e) => e.kind);
    samples.push({ day, regime, kinds, pts, r: Math.log(c[i + 1] / c[i]) });
  }
  if (samples.length < 500) return null;

  // Walk-forward: 2 tahun terakhir (±500 hari bursa) sebagai data uji.
  const cut = Math.max(250, samples.length - 500);
  const train = samples.slice(0, cut), test = samples.slice(cut);
  const wTrain = fitRegime(train);
  let calls = 0, bHit = 0, nHit = 0, bExp = 0, nExp = 0, nCalls = 0;
  for (const x of test) {
    if (x.r === 0) continue;
    const b = scoreOf(x), w = scoreOf(x, wTrain[x.regime]);
    if (Math.abs(b) >= 10) { calls++; if (Math.sign(b) === Math.sign(x.r)) bHit++; bExp += Math.sign(b) * x.r; }
    if (Math.abs(w) >= 10) { nCalls++; if (Math.sign(w) === Math.sign(x.r)) nHit++; nExp += Math.sign(w) * x.r; }
  }
  const baseAcc = calls >= 30 ? r1((bHit / calls) * 100) : null;
  const newAcc = nCalls >= 30 ? r1((nHit / nCalls) * 100) : null;
  const accepted = baseAcc !== null && newAcc !== null && newAcc >= baseAcc && nExp > bExp;

  const kinds = (Object.keys(KIND_LABEL) as EventKind[])
    .map((k) => stat(k, KIND_LABEL[k], samples.filter((x) => x.kinds.includes(k))))
    .filter((s) => s.days > 0);
  const t0 = daily[0].ts;
  const events = EVENTS.filter((e) => e.markets.includes(market) && e.start >= ymd(t0))
    .map((e) => {
      const win = daily.filter((b) => ymd(b.ts) >= e.start && ymd(b.ts) <= e.end);
      if (win.length < 2) return null;
      let peak = win[0].close, mdd = 0;
      for (const b of win) { peak = Math.max(peak, b.close); mdd = Math.max(mdd, (peak - b.low) / peak); }
      return { name: e.name, kind: e.kind, start: e.start, end: e.end, changePct: r1((win[win.length - 1].close / win[0].close - 1) * 100), maxDrawdownPct: r1(-mdd * 100) };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);

  return {
    years: r1((daily[n - 1].ts - t0) / (365.25 * 86400)),
    from: ymd(t0),
    days: n,
    currentRegime: lastRegime,
    weightsByRegime: accepted ? fitRegime(samples) : {},
    accepted,
    test: { from: test[0]?.day ?? '', calls, baseAcc, newAcc, baseExpPct: r2((bExp / Math.max(1, calls)) * 100), newExpPct: r2((nExp / Math.max(1, nCalls)) * 100) },
    regimes: REGIMES.map((g) => stat(g, REGIME_LABEL[g], samples.filter((x) => x.regime === g))).filter((s) => s.days > 0),
    kinds,
    events,
  };
}

export const DAILY_FACTOR_CATS = DAILY_CATS;
export { FACTOR_CATS };
