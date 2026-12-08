// Mesin belajar statistik untuk JTRADING (tanpa pustaka luar, jalan di GitHub Actions; prediksi ringan di Worker).
// Model: regresi linear, regresi logistik, SVM linear, Decision Tree, Random Forest, KNN, LSTM kecil, dan Ensemble.
// Setiap model belajar dari 60% data lama lalu diuji SEKALI di 40% data terbaru, setelah biaya & tunda 1 bar.
import type { Bar } from './indicators.ts';
import { series, type Series } from './methods.ts';
import { ROUND_TRIP_FEE_PCT, type Market } from './signal.ts';

export const FEATURES = ['ret1', 'ret4', 'ret16', 'ret96', 'rsi', 'ema20', 'ema20_50', 'bb', 'vol', 'atrPct', 'hi20', 'lo20', 'hourSin', 'hourCos'] as const;
export const FEATURE_LABEL: Record<string, string> = {
  ret1: 'Gerak 15 menit terakhir', ret4: 'Gerak 1 jam', ret16: 'Gerak 4 jam', ret96: 'Gerak ±1 hari', rsi: 'RSI', ema20: 'Jarak ke EMA20',
  ema20_50: 'EMA20 vs EMA50 (tren)', bb: 'Posisi Bollinger', vol: 'Volume vs rata-rata', atrPct: 'Volatilitas (ATR%)', hi20: 'Jarak ke tertinggi 20 bar',
  lo20: 'Jarak ke terendah 20 bar', hourSin: 'Jam (siklus)', hourCos: 'Jam (siklus 2)',
};
export const SEQ_FEATURES = [0, 4, 7, 8, 9]; // ret1, rsi, bb, vol, atrPct untuk LSTM
export const SEQ_LEN = 16;
const NF = FEATURES.length;
const fin = (v: number) => (Number.isFinite(v) ? v : 0);
const clip = (v: number, a = 5) => Math.max(-a, Math.min(a, fin(v)));

/** Fitur pada bar i (hanya memakai data sampai bar i). */
export function featuresAt(bars: Bar[], s: Series, i: number): number[] | null {
  if (i < 100 || !(s.atr[i] > 0)) return null;
  const c = s.c, a = s.atr[i], p = c[i];
  let hi = -Infinity, lo = Infinity;
  for (let k = i - 20; k < i; k++) { hi = Math.max(hi, bars[k].high); lo = Math.min(lo, bars[k].low); }
  const h = new Date(bars[i].ts * 1000).getUTCHours() + new Date(bars[i].ts * 1000).getUTCMinutes() / 60;
  return [
    clip((p - c[i - 1]) / a), clip((p - c[i - 4]) / a), clip((p - c[i - 16]) / a / 2), clip((p - c[i - 96]) / a / 4),
    fin(s.rsi[i] / 100 - 0.5) * 2, clip((p - s.e20[i]) / a), clip((s.e20[i] - s.e50[i]) / a), clip((p - s.bbM[i]) / Math.max(1e-9, s.bbM[i] - s.bbL[i]), 3),
    clip(Math.log(Math.max(1, bars[i].volume) / Math.max(1, s.vAvg[i])), 3), clip((a / p) * 100, 5), clip((hi - p) / a), clip((p - lo) / a),
    Math.sin((2 * Math.PI * h) / 24), Math.cos((2 * Math.PI * h) / 24),
  ];
}

/** Hasil satu transaksi bila beli di harga buka bar berikutnya (stop 1,5×ATR, target 1,5×risiko, maks 24 bar), setelah biaya. */
export function tradeFrom(bars: Bar[], s: Series, i: number, market: Market, k = 1.5, rr = 1.5, hold = 24): { pnl: number; end: number } | null {
  if (i + 2 >= bars.length || !(s.atr[i] > 0)) return null;
  const e = bars[i + 1].open, stop = e - k * s.atr[i], tgt = e + rr * k * s.atr[i];
  let j = i + 1;
  for (; j < Math.min(bars.length, i + 1 + hold); j++) {
    if (bars[j].low <= stop) return { pnl: ((stop - e) / e) * 100 - ROUND_TRIP_FEE_PCT[market], end: j };
    if (bars[j].high >= tgt) return { pnl: ((tgt - e) / e) * 100 - ROUND_TRIP_FEE_PCT[market], end: j };
  }
  if (j - (i + 1) < hold) return null; // data belum cukup untuk menilai
  return { pnl: ((bars[j - 1].close - e) / e) * 100 - ROUND_TRIP_FEE_PCT[market], end: j - 1 };
}

export interface Sample { x: number[]; seq: number[][]; y: number; pnl: number; ts: number; item: number; i: number; end: number }

/** Bangun data latih/uji dari banyak saham/koin; dibagi per aset pada 60% waktunya. */
export function buildDataset(items: Bar[][], market: Market, step = 2) {
  const train: Sample[] = [], test: Sample[] = [];
  items.forEach((bars, item) => {
    if (bars.length < 300) return;
    const s = series(bars);
    const cut = bars[Math.floor(bars.length * 0.6)].ts;
    const feats: (number[] | null)[] = bars.map((_, i) => featuresAt(bars, s, i));
    for (let i = 100 + SEQ_LEN; i < bars.length - 2; i += step) {
      const x = feats[i];
      if (!x) continue;
      const t = tradeFrom(bars, s, i, market);
      if (!t) continue;
      const seq: number[][] = [];
      for (let k = i - SEQ_LEN + 1; k <= i; k++) { const f = feats[k]; seq.push(SEQ_FEATURES.map((j) => (f ? f[j] : 0))); }
      const smp = { x, seq, y: t.pnl > 0 ? 1 : 0, pnl: t.pnl, ts: bars[i].ts, item, i, end: t.end };
      // Data latih hanya yang transaksinya sudah selesai sebelum batas uji (tidak bocor ke masa depan).
      if (bars[t.end].ts < cut) train.push(smp); else if (bars[i].ts >= cut) test.push(smp);
    }
  });
  return { train, test };
}

// ---------- utilitas ----------
export function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const sig = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
export function standardizer(xs: number[][]) {
  const mu = new Array(NF).fill(0), sd = new Array(NF).fill(0);
  for (const x of xs) for (let j = 0; j < NF; j++) mu[j] += x[j] / xs.length;
  for (const x of xs) for (let j = 0; j < NF; j++) sd[j] += (x[j] - mu[j]) ** 2 / xs.length;
  return { mu: mu.map(r4), sd: sd.map((v) => r4(Math.sqrt(v) || 1)) };
}
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const z = (x: number[], st: { mu: number[]; sd: number[] }) => x.map((v, j) => (v - st.mu[j]) / st.sd[j]);

// ---------- model linear: regresi linear (target = hasil %), logistik, SVM ----------
export interface Linear { kind: 'linreg' | 'logreg' | 'svm'; w: number[]; b: number; st: { mu: number[]; sd: number[] } }
export function trainLinear(kind: Linear['kind'], data: Sample[], seed = 1, epochs = 6): Linear {
  const st = standardizer(data.map((d) => d.x));
  const X = data.map((d) => z(d.x, st));
  const w = new Array(NF).fill(0); let b = 0;
  const r = rng(seed), lam = 1e-3;
  const yMean = data.reduce((a, d) => a + d.pnl, 0) / data.length;
  for (let ep = 0; ep < epochs; ep++) {
    const lr = 0.05 / (1 + ep);
    for (let n = 0; n < X.length; n++) {
      const k = Math.floor(r() * X.length), x = X[k], d = data[k];
      const f = x.reduce((a, v, j) => a + v * w[j], b);
      let g: number;
      if (kind === 'linreg') g = f - (Math.max(-5, Math.min(5, d.pnl)) - yMean) / 2;
      else if (kind === 'logreg') g = sig(f) - d.y;
      else { const yy = d.y ? 1 : -1; g = yy * f < 1 ? -yy : 0; }
      for (let j = 0; j < NF; j++) w[j] -= lr * (g * x[j] + lam * w[j]);
      b -= lr * g;
    }
  }
  return { kind, w: w.map(r4), b: r4(b), st };
}
export const predictLinear = (m: Linear, x: number[]) => { const f = z(x, m.st).reduce((a, v, j) => a + v * m.w[j], m.b); return m.kind === 'logreg' ? sig(f) : sig(f * (m.kind === 'svm' ? 1 : 2)); };

// ---------- Decision Tree & Random Forest ----------
export type Node = [number, number, Node | number, Node | number]; // [fitur, ambang, kiri, kanan]; daun = peluang menang
export function trainTree(data: Sample[], depth: number, minLeaf: number, r: () => number, featFrac = 1): Node | number {
  const p = data.reduce((a, d) => a + d.y, 0) / Math.max(1, data.length);
  if (depth === 0 || data.length < 2 * minLeaf) return Math.round(p * 1000) / 1000;
  const feats = [...Array(NF).keys()].filter(() => r() < featFrac);
  if (!feats.length) feats.push(Math.floor(r() * NF));
  let best: { f: number; t: number; g: number } | null = null;
  const gini = (n1: number, p1: number, n2: number, p2: number) => n1 * p1 * (1 - p1) + n2 * p2 * (1 - p2);
  for (const f of feats) {
    const vals = data.map((d) => d.x[f]).sort((a, b) => a - b);
    for (let q = 1; q < 10; q++) {
      const t = vals[Math.floor((vals.length * q) / 10)];
      let n1 = 0, y1 = 0, n2 = 0, y2 = 0;
      for (const d of data) if (d.x[f] <= t) { n1++; y1 += d.y; } else { n2++; y2 += d.y; }
      if (n1 < minLeaf || n2 < minLeaf) continue;
      const g = gini(n1, y1 / n1, n2, y2 / n2);
      if (!best || g < best.g) best = { f, t, g };
    }
  }
  if (!best) return Math.round(p * 1000) / 1000;
  const L = data.filter((d) => d.x[best!.f] <= best!.t), R = data.filter((d) => d.x[best!.f] > best!.t);
  return [best.f, r4(best.t), trainTree(L, depth - 1, minLeaf, r, featFrac), trainTree(R, depth - 1, minLeaf, r, featFrac)];
}
export function predictTree(n: Node | number, x: number[]): number {
  let cur: any = n;
  while (typeof cur !== 'number') cur = x[cur[0]] <= cur[1] ? cur[2] : cur[3];
  return cur;
}
export function trainForest(data: Sample[], trees = 25, depth = 5, seed = 7): (Node | number)[] {
  const r = rng(seed), out: (Node | number)[] = [];
  const m = Math.min(data.length, 6000);
  for (let t = 0; t < trees; t++) {
    const bag: Sample[] = [];
    for (let k = 0; k < m; k++) bag.push(data[Math.floor(r() * data.length)]);
    out.push(trainTree(bag, depth, 60, r, 0.45));
  }
  return out;
}
export const predictForest = (f: (Node | number)[], x: number[]) => f.reduce((a: number, t) => a + predictTree(t, x), 0) / f.length;

// ---------- KNN (k tetangga terdekat pada data acuan terstandar) ----------
export interface Knn { k: number; st: { mu: number[]; sd: number[] }; ref: number[][]; y: number[] }
export function trainKnn(data: Sample[], refN = 600, k = 40, seed = 3): Knn {
  const st = standardizer(data.map((d) => d.x));
  const r = rng(seed), ref: number[][] = [], y: number[] = [];
  for (let n = 0; n < Math.min(refN, data.length); n++) { const d = data[Math.floor(r() * data.length)]; ref.push(z(d.x, st).map((v) => Math.round(v * 100) / 100)); y.push(d.y); }
  return { k, st, ref, y };
}
export function predictKnn(m: Knn, x: number[]): number {
  const q = z(x, m.st);
  const dist = m.ref.map((r, i) => [r.reduce((a, v, j) => a + (v - q[j]) ** 2, 0), m.y[i]]);
  dist.sort((a, b) => a[0] - b[0]);
  const k = Math.min(m.k, dist.length);
  return dist.slice(0, k).reduce((a, d) => a + d[1], 0) / Math.max(1, k);
}

// ---------- LSTM kecil (1 lapis, h=8) dengan Adam & BPTT ----------
export interface Lstm { H: number; D: number; W: number[][]; b: number[]; v: number[]; c: number }
export function lstmForward(m: Lstm, seq: number[][]) {
  const { H, D } = m;
  let h = new Array(H).fill(0), c = new Array(H).fill(0);
  const cache: any[] = [];
  for (const x of seq) {
    const inp = [...x, ...h];
    const g = new Array(4 * H);
    for (let r = 0; r < 4 * H; r++) { let s = m.b[r]; const W = m.W[r]; for (let j = 0; j < D + H; j++) s += W[j] * inp[j]; g[r] = s; }
    const ig = [], fg = [], og = [], gg = [], cn = [], hn = [];
    for (let k = 0; k < H; k++) {
      ig[k] = sig(g[k]); fg[k] = sig(g[H + k]); og[k] = sig(g[2 * H + k]); gg[k] = Math.tanh(g[3 * H + k]);
      cn[k] = fg[k] * c[k] + ig[k] * gg[k]; hn[k] = og[k] * Math.tanh(cn[k]);
    }
    cache.push({ inp, ig, fg, og, gg, cPrev: c, c: cn });
    h = hn; c = cn;
  }
  const out = sig(h.reduce((a, v, k) => a + v * m.v[k], m.c));
  return { out, h, cache };
}
export const predictLstm = (m: Lstm, seq: number[][]) => lstmForward(m, seq).out;
export function trainLstm(data: Sample[], H = 8, epochs = 3, seed = 11, maxN = 12000): Lstm {
  const D = SEQ_FEATURES.length, r = rng(seed);
  const m: Lstm = { H, D, W: [...Array(4 * H)].map(() => [...Array(D + H)].map(() => (r() - 0.5) * 0.3)), b: [...Array(4 * H)].map((_, i) => (i >= H && i < 2 * H ? 1 : 0)), v: [...Array(H)].map(() => (r() - 0.5) * 0.3), c: 0 };
  // Adam
  const P = () => ({ W: m.W.map((row) => row.map(() => 0)), b: m.b.map(() => 0), v: m.v.map(() => 0), c: 0 });
  const M = P(), V = P();
  let t = 0;
  const lr = 0.01, b1 = 0.9, b2 = 0.999, eps = 1e-8;
  const idx = [...Array(Math.min(maxN, data.length)).keys()].map(() => Math.floor(r() * data.length));
  for (let ep = 0; ep < epochs; ep++) {
    for (let bi = 0; bi < idx.length; bi += 32) {
      const G = P();
      const batch = idx.slice(bi, bi + 32);
      for (const k of batch) {
        const d = data[k];
        const { out, h, cache } = lstmForward(m, d.seq);
        const dz = out - d.y;
        for (let q = 0; q < H; q++) G.v[q] += dz * h[q];
        G.c += dz;
        let dh = m.v.map((w) => dz * w), dc = new Array(H).fill(0);
        for (let s = cache.length - 1; s >= 0; s--) {
          const C = cache[s];
          const dg = new Array(4 * H);
          const dcNext = new Array(H);
          for (let q = 0; q < H; q++) {
            const tc = Math.tanh(C.c[q]);
            const dO = dh[q] * tc;
            const dC = dc[q] + dh[q] * C.og[q] * (1 - tc * tc);
            dg[q] = dC * C.gg[q] * C.ig[q] * (1 - C.ig[q]);
            dg[H + q] = dC * C.cPrev[q] * C.fg[q] * (1 - C.fg[q]);
            dg[2 * H + q] = dO * C.og[q] * (1 - C.og[q]);
            dg[3 * H + q] = dC * C.ig[q] * (1 - C.gg[q] * C.gg[q]);
            dcNext[q] = dC * C.fg[q];
          }
          const dinp = new Array(D + H).fill(0);
          for (let rr = 0; rr < 4 * H; rr++) {
            const gr = dg[rr]; if (!gr) continue;
            G.b[rr] += gr;
            const Wr = m.W[rr], GW = G.W[rr];
            for (let j = 0; j < D + H; j++) { GW[j] += gr * C.inp[j]; dinp[j] += gr * Wr[j]; }
          }
          dh = dinp.slice(D); dc = dcNext;
        }
      }
      t++;
      const n = batch.length;
      const upd = (p: number, g: number, mm: { v: number }, vv: { v: number }) => {
        g /= n; mm.v = b1 * mm.v + (1 - b1) * g; vv.v = b2 * vv.v + (1 - b2) * g * g;
        return p - (lr * (mm.v / (1 - b1 ** t))) / (Math.sqrt(vv.v / (1 - b2 ** t)) + eps);
      };
      for (let rr = 0; rr < 4 * H; rr++) {
        for (let j = 0; j < D + H; j++) { const a = { v: M.W[rr][j] }, bb = { v: V.W[rr][j] }; m.W[rr][j] = upd(m.W[rr][j], G.W[rr][j], a, bb); M.W[rr][j] = a.v; V.W[rr][j] = bb.v; }
        const a = { v: M.b[rr] }, bb = { v: V.b[rr] }; m.b[rr] = upd(m.b[rr], G.b[rr], a, bb); M.b[rr] = a.v; V.b[rr] = bb.v;
      }
      for (let q = 0; q < H; q++) { const a = { v: M.v[q] }, bb = { v: V.v[q] }; m.v[q] = upd(m.v[q], G.v[q], a, bb); M.v[q] = a.v; V.v[q] = bb.v; }
      { const a = { v: M.c }, bb = { v: V.c }; m.c = upd(m.c, G.c, a, bb); M.c = a.v; V.c = bb.v; }
    }
  }
  return { H, D, W: m.W.map((row) => row.map(r4)), b: m.b.map(r4), v: m.v.map(r4), c: r4(m.c) };
}

// ---------- evaluasi ----------
export interface Eval { trades: number; winRate: number; exp: number; pnl: number }
/** Ambil transaksi bila skor >= ambang, satu posisi per aset pada satu waktu (tidak tumpang tindih). */
export function evalScores(data: Sample[], scores: number[], thr: number): Eval {
  const order = data.map((d, k) => k).sort((a, b) => data[a].item - data[b].item || data[a].i - data[b].i);
  let n = 0, w = 0, pnl = 0, lastItem = -1, busyUntil = -1;
  for (const k of order) {
    const d = data[k];
    if (d.item !== lastItem) { lastItem = d.item; busyUntil = -1; }
    if (d.i <= busyUntil || scores[k] < thr) continue;
    n++; if (d.pnl > 0) w++; pnl += d.pnl; busyUntil = d.end;
  }
  return { trades: n, winRate: n ? Math.round((w / n) * 1000) / 10 : 0, exp: n ? Math.round((pnl / n) * 1000) / 1000 : 0, pnl: Math.round(pnl * 100) / 100 };
}
/** Ambang = skor pada persentil teratas `top` di data latih. */
export function thresholdTop(scores: number[], top = 0.1) {
  const s = [...scores].sort((a, b) => b - a);
  return s[Math.max(0, Math.floor(s.length * top) - 1)] ?? 1;
}

export type ModelId = 'linreg' | 'logreg' | 'svm' | 'tree' | 'forest' | 'knn' | 'lstm' | 'ensemble';
export const MODEL_NAMES: Record<ModelId, string> = {
  linreg: 'Regresi linear', logreg: 'Regresi logistik', svm: 'SVM (Support Vector Machine)', tree: 'Decision Tree',
  forest: 'Random Forest', knn: 'KNN (pola mirip)', lstm: 'LSTM (deep learning)', ensemble: 'Ensemble (gabungan model)',
};

export interface MlModels { linreg?: Linear; logreg?: Linear; svm?: Linear; tree?: Node | number; forest?: (Node | number)[]; knn?: Knn; lstm?: Lstm }
export function predictAll(ms: MlModels, x: number[], seq: number[][], members: ModelId[]): Partial<Record<ModelId, number>> {
  const out: Partial<Record<ModelId, number>> = {};
  if (ms.linreg) out.linreg = predictLinear(ms.linreg, x);
  if (ms.logreg) out.logreg = predictLinear(ms.logreg, x);
  if (ms.svm) out.svm = predictLinear(ms.svm, x);
  if (ms.tree !== undefined) out.tree = predictTree(ms.tree, x);
  if (ms.forest) out.forest = predictForest(ms.forest, x);
  if (ms.knn) out.knn = predictKnn(ms.knn, x);
  if (ms.lstm) out.lstm = predictLstm(ms.lstm, seq);
  const mem = members.filter((k) => out[k] !== undefined);
  if (mem.length) out.ensemble = mem.reduce((a, k) => a + (out[k] as number), 0) / mem.length;
  return out;
}

/** Fitur & urutan untuk bar terakhir (dipakai live di Worker). */
export function liveInputs(bars: Bar[]): { x: number[]; seq: number[][] } | null {
  if (bars.length < 100 + SEQ_LEN) return null;
  const s = series(bars), i = bars.length - 1;
  const x = featuresAt(bars, s, i);
  if (!x) return null;
  const seq: number[][] = [];
  for (let k = i - SEQ_LEN + 1; k <= i; k++) { const f = featuresAt(bars, s, k); seq.push(SEQ_FEATURES.map((j) => (f ? f[j] : 0))); }
  return { x, seq };
}

export interface MarketMl {
  trainedAt?: string; samples: { train: number; test: number }; base: Eval;
  results: Record<string, { train: Eval; test: Eval; thr: number; accepted: boolean }>;
  members: ModelId[]; chosen: ModelId | null; models: MlModels; importance: { f: string; w: number }[];
}
/** Latih semua model untuk satu pasar dan nilai SEKALI di data uji. */
export function trainMarket(items: Bar[][], market: Market, log: (s: string) => void = () => {}): MarketMl | null {
  const { train, test } = buildDataset(items, market);
  if (train.length < 2000 || test.length < 500) return null;
  const r = rng(42);
  const sub = train.length > 40000 ? train.filter(() => r() < 40000 / train.length) : train;
  const ms: MlModels = {};
  const t0 = Date.now();
  ms.linreg = trainLinear('linreg', sub, 1); ms.logreg = trainLinear('logreg', sub, 2); ms.svm = trainLinear('svm', sub, 3);
  ms.tree = trainTree(sub.length > 15000 ? sub.slice(0, 15000) : sub, 4, 150, rng(5));
  ms.forest = trainForest(sub, 25, 5, 7);
  ms.knn = trainKnn(sub, 600, 40, 9);
  log(`  ML ${market}: model klasik ${Date.now() - t0} ms`);
  const t1 = Date.now();
  ms.lstm = trainLstm(sub, 8, 3, 11, 12000);
  log(`  ML ${market}: LSTM ${Date.now() - t1} ms`);
  const ids: ModelId[] = ['linreg', 'logreg', 'svm', 'tree', 'forest', 'knn', 'lstm'];
  const trS = train.map((d) => predictAll(ms, d.x, d.seq, []));
  const teS = test.map((d) => predictAll(ms, d.x, d.seq, []));
  const results: MarketMl['results'] = {};
  const base = evalScores(test, test.map(() => 1), 0);
  for (const id of ids) {
    const a = trS.map((p) => p[id] as number), b = teS.map((p) => p[id] as number);
    const thr = thresholdTop(a, 0.1);
    const tr = evalScores(train, a, thr), te = evalScores(test, b, thr);
    results[id] = { train: tr, test: te, thr, accepted: tr.exp > 0 && te.trades >= 40 && te.exp > 0 && te.exp > base.exp };
    log(`  ML ${market} ${id}: latih ${tr.trades}x ${tr.winRate}% ${tr.exp}% | uji ${te.trades}x ${te.winRate}% ${te.exp}% (dasar ${base.exp}%) → ${results[id].accepted ? 'LOLOS' : 'tidak'}`);
  }
  // Ensemble: rata-rata skor model yang untung di data latih (dipilih tanpa melihat data uji).
  const members = ids.filter((id) => results[id].train.exp > 0 && results[id].train.trades >= 40);
  if (members.length >= 2) {
    const avg = (p: any) => members.reduce((s, k) => s + p[k], 0) / members.length;
    const a = trS.map(avg), b = teS.map(avg);
    const thr = thresholdTop(a, 0.1);
    const tr = evalScores(train, a, thr), te = evalScores(test, b, thr);
    results.ensemble = { train: tr, test: te, thr, accepted: tr.exp > 0 && te.trades >= 40 && te.exp > 0 && te.exp > base.exp };
    log(`  ML ${market} ensemble [${members.join(',')}]: latih ${tr.trades}x ${tr.winRate}% ${tr.exp}% | uji ${te.trades}x ${te.winRate}% ${te.exp}% → ${results.ensemble.accepted ? 'LOLOS' : 'tidak'}`);
  }
  const acc = (Object.keys(results) as ModelId[]).filter((k) => results[k].accepted).sort((x, y) => results[y].test.exp - results[x].test.exp);
  const chosen = acc[0] ?? null;
  // Kepentingan fitur dari regresi logistik (|bobot| pada data terstandar).
  const lw = ms.logreg!.w;
  const importance = FEATURES.map((f, j) => ({ f, w: lw[j] })).sort((a, b) => Math.abs(b.w) - Math.abs(a.w)).slice(0, 6);
  // Simpan hanya model yang dibutuhkan live (terpilih + anggota ensemble), agar kecil.
  const need = new Set<ModelId>(chosen === 'ensemble' ? members : chosen ? [chosen] : []);
  const keep: MlModels = {};
  for (const k of need) (keep as any)[k] = (ms as any)[k];
  return { samples: { train: train.length, test: test.length }, base, results, members, chosen, models: keep, importance };
}
