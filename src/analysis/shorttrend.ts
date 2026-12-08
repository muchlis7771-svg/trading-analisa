// Tren jangka pendek (±1 jam dan ±3 jam) untuk NAIK dan TURUN dengan cara yang sama, supaya bisa dibandingkan.
// Keadaan dari bar 15 menit: EMA9 vs EMA21 + arah EMA21 + kekuatan gerak. Peluang lanjut dipelajari di 60% awal,
// diuji sekali di 40% akhir. Keadaan hanya "dipercaya" bila tepat >52% di latih DAN uji dengan cukup kasus.
import { ema, type Bar } from './indicators.ts';
import type { Market } from './signal.ts';

export type Dir = 'naik' | 'turun' | 'datar';
export interface TrendStat { n: number; cont: number; avg: number }
export interface TrendKey { train: TrendStat; test: TrendStat; trusted: boolean }
export interface TrendModel { horizons: number[]; keys: Record<string, Record<string, TrendKey>>; compare: Record<string, { naik: TrendStat; turun: TrendStat }>; trained: number }
export interface TrendNow { dir: Dir; strength: 'kuat' | 'lemah'; key: string; h: Record<string, { cont: number; avg: number; n: number; testCont: number; trusted: boolean } | null> }

export const HORIZONS = [4, 12]; // bar 15 menit: ±1 jam, ±3 jam
const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

function volAt(c: number[], i: number, n: number) {
  let s = 0, k = 0;
  for (let j = Math.max(1, i - n); j <= i; j++) { s += Math.abs(c[j] / c[j - 1] - 1); k++; }
  return k ? s / k : 0;
}

function stateAt(c: number[], e9: number[], e21: number[], i: number): { dir: Dir; strength: 'kuat' | 'lemah' } | null {
  if (i < 30) return null;
  const slope = e21[i] / e21[i - 4] - 1;
  const v = volAt(c, i, 40) || 1e-9;
  let dir: Dir = 'datar';
  if (e9[i] > e21[i] && slope > 0) dir = 'naik';
  else if (e9[i] < e21[i] && slope < 0) dir = 'turun';
  const z = Math.abs(c[i] / c[i - 4] - 1) / (v * 2);
  return { dir, strength: z >= 1 ? 'kuat' : 'lemah' };
}

interface Obs { ts: number; key: string; dir: Dir; ret: Record<number, number> }

function observe(bars: Bar[]): Obs[] {
  const c = bars.map((b) => b.close), e9 = ema(c, 9), e21 = ema(c, 21);
  const maxH = Math.max(...HORIZONS), out: Obs[] = [];
  for (let i = 30; i < bars.length - maxH; i += 2) {
    const s = stateAt(c, e9, e21, i);
    if (!s || s.dir === 'datar') continue;
    const ret: Record<number, number> = {};
    for (const h of HORIZONS) ret[h] = (c[i + h] / c[i] - 1) * 100;
    out.push({ ts: bars[i].ts, key: `${s.dir}|${s.strength}`, dir: s.dir, ret });
  }
  return out;
}

/** Tren berlanjut = harga bergerak searah tren (naik → lebih tinggi, turun → lebih rendah). */
function stat(obs: Obs[], h: number): TrendStat {
  if (!obs.length) return { n: 0, cont: 0, avg: 0 };
  const sgn = (o: Obs) => (o.dir === 'naik' ? 1 : -1);
  const cont = obs.filter((o) => sgn(o) * o.ret[h] > 0).length;
  return { n: obs.length, cont: r1((cont / obs.length) * 100), avg: r3(obs.reduce((a, o) => a + o.ret[h], 0) / obs.length) };
}

export function trainShortTrend(series: Bar[][]): TrendModel | null {
  const all: Obs[] = [];
  for (const b of series) all.push(...observe(b));
  if (all.length < 200) return null;
  all.sort((a, b) => a.ts - b.ts);
  const cut = all[Math.floor(all.length * 0.6)].ts;
  const tr = all.filter((o) => o.ts < cut), te = all.filter((o) => o.ts >= cut);
  const keys: TrendModel['keys'] = {}, compare: TrendModel['compare'] = {};
  for (const h of HORIZONS) {
    keys[h] = {};
    for (const k of ['naik|kuat', 'naik|lemah', 'turun|kuat', 'turun|lemah']) {
      const a = stat(tr.filter((o) => o.key === k), h), b = stat(te.filter((o) => o.key === k), h);
      keys[h][k] = { train: a, test: b, trusted: a.n >= 50 && b.n >= 30 && a.cont > 52 && b.cont > 52 };
    }
    compare[h] = { naik: stat(te.filter((o) => o.dir === 'naik'), h), turun: stat(te.filter((o) => o.dir === 'turun'), h) };
  }
  return { horizons: HORIZONS, keys, compare, trained: all.length };
}

/** Tren pendek saat ini + peluang lanjut dari model (ringan, untuk analisa live). */
export function shortTrendNow(bars: Bar[], model: TrendModel | null): TrendNow | null {
  if (bars.length < 40) return null;
  const c = bars.map((b) => b.close), e9 = ema(c, 9), e21 = ema(c, 21);
  const s = stateAt(c, e9, e21, c.length - 1);
  if (!s) return null;
  const key = `${s.dir}|${s.strength}`;
  const h: TrendNow['h'] = {};
  for (const x of HORIZONS) {
    const k = model?.keys?.[x]?.[key];
    h[x] = k && s.dir !== 'datar' ? { cont: k.train.cont, avg: k.train.avg, n: k.train.n, testCont: k.test.cont, trusted: !!k.trusted } : null;
  }
  return { dir: s.dir, strength: s.strength, key, h };
}

export const marketsOf = (): Market[] => ['IDX', 'US', 'CRYPTO'];
