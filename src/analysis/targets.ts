// Peluang naik +2% / +3% / +5% sebelum kena stop (separuh jaraknya), dalam ±1 hari bursa.
// Dihitung dari riwayat bar 15 menit tiap saham/koin, dikelompokkan menurut kondisi saat itu
// (tren pendek EMA9 vs EMA21 dan RSI), dengan tunda data 1 bar dan biaya. Dilatih ulang tiap jam oleh mesin belajar.
import { ema, rsi } from './indicators.ts';
import type { Bar } from './indicators.ts';
import { BARS_PER_DAY, ROUND_TRIP_FEE_PCT, type Market } from './signal.ts';

export const TARGETS = [2, 3, 5] as const;
export type Rate = { n: number; p: number };
export type TargetRow = { all: Rate; test: Rate; byState: Record<string, Rate> };
export type TargetStats = { horizonBars: number; rows: Record<string, TargetRow>; bars: number };

export function stateKey(ema9: number | null | undefined, ema21: number | null | undefined, r: number | null | undefined): string | null {
  if (ema9 == null || ema21 == null || r == null || !Number.isFinite(r)) return null;
  return (ema9 > ema21 ? 'naik' : 'turun') + '|' + (r < 40 ? 'rsi<40' : r > 60 ? 'rsi>60' : 'rsi40-60');
}

/** Peluang impas setelah biaya untuk target X% dan stop X/2%. */
export function breakEven(x: number, market: Market) {
  const fee = ROUND_TRIP_FEE_PCT[market];
  return Math.round(((x / 2 + fee) / (1.5 * x)) * 1000) / 10;
}

export function targetStats(bars: Bar[], market: Market, step = 4): TargetStats | null {
  if (bars.length < 300) return null;
  const c = bars.map((b) => b.close), e9 = ema(c, 9), e21 = ema(c, 21), r = rsi(c, 14);
  const H = BARS_PER_DAY[market];
  const cut = Math.floor(bars.length * 0.6);
  const rows: Record<string, TargetRow> = {};
  for (const x of TARGETS) {
    const acc = { all: [0, 0], test: [0, 0], st: {} as Record<string, number[]> };
    for (let i = 30; i < bars.length - H - 1; i += step) {
      const key = stateKey(e9[i], e21[i], r[i]);
      if (!key) continue;
      const e = bars[i + 1].open, up = e * (1 + x / 100), dn = e * (1 - x / 200);
      let hit = false;
      for (let j = i + 1; j <= i + H; j++) {
        if (bars[j].low <= dn) break; // konservatif: stop dulu bila keduanya di bar yang sama
        if (bars[j].high >= up) { hit = true; break; }
      }
      acc.all[0]++; if (hit) acc.all[1]++;
      if (i >= cut) { acc.test[0]++; if (hit) acc.test[1]++; }
      (acc.st[key] ??= [0, 0])[0]++; if (hit) acc.st[key][1]++;
    }
    const rate = (a: number[]): Rate => ({ n: a[0], p: a[0] ? Math.round((a[1] / a[0]) * 1000) / 10 : 0 });
    rows[String(x)] = { all: rate(acc.all), test: rate(acc.test), byState: Object.fromEntries(Object.entries(acc.st).map(([k, v]) => [k, rate(v)])) };
  }
  return { horizonBars: H, rows, bars: bars.length };
}

/** Peluang untuk kondisi sekarang: pakai kelompok kondisi bila cukup data (>=25), selain itu angka keseluruhan. Masa uji ikut dikirim. */
export function chanceNow(t: TargetStats | null | undefined, key: string | null, x: number) {
  const row = t?.rows?.[String(x)];
  if (!row) return null;
  const st = key ? row.byState[key] : undefined;
  const use = st && st.n >= 25 ? st : row.all;
  const p = use.p;
  return { p: Math.round(p * 10) / 10, n: use.n, byState: use === st, test: row.test };
}
