// Metode analisa tambahan (di luar skor faktor utama) + gabungan yang memilih metode dari hasil uji.
// Semua dihitung pada bar 15 menit; uji memakai tunda data 1 bar, stop/target berbasis ATR, dan biaya per pasar.
import { atr, bollinger, ema, rsi, sma } from './indicators.ts';
import { ROUND_TRIP_FEE_PCT, type Market } from './signal.ts';
import type { Bar } from './indicators.ts';

export type MethodId = 'rsi_bounce' | 'bb_revert' | 'breakout' | 'ema_pullback' | 'gap_fill' | 'momentum3';
export const METHOD_NAMES: Record<MethodId, string> = {
  rsi_bounce: 'Pantulan RSI jenuh jual (RSI<30 lalu naik)',
  bb_revert: 'Kembali ke rata-rata dari Bollinger bawah',
  breakout: 'Breakout tertinggi 20 bar dengan volume besar',
  ema_pullback: 'Koreksi ke EMA20 dalam tren naik (EMA20>EMA50)',
  gap_fill: 'Turun tajam 3 bar lalu candle hijau kuat (pantulan)',
  momentum3: 'Momentum: 3 candle hijau beruntun di atas EMA20',
};
export const METHOD_IDS = Object.keys(METHOD_NAMES) as MethodId[];

export type Series = { c: number[]; rsi: number[]; e20: number[]; e50: number[]; bbL: number[]; bbM: number[]; atr: number[]; vAvg: number[] };

export function series(bars: Bar[]): Series {
  const c = bars.map((b) => b.close);
  const bb = bollinger(c, 20, 2);
  return { c, rsi: rsi(c, 14), e20: ema(c, 20), e50: ema(c, 50), bbL: bb.lower, bbM: bb.mid, atr: atr(bars, 14), vAvg: sma(bars.map((b) => b.volume), 20) };
}

const ok = (...v: number[]) => v.every((x) => x !== undefined && Number.isFinite(x));

/** Apakah metode memberi sinyal BELI pada bar i (hanya memakai data sampai bar i). */
export function fires(id: MethodId, bars: Bar[], s: Series, i: number): boolean {
  if (i < 55) return false;
  const b = bars[i], p = bars[i - 1];
  switch (id) {
    case 'rsi_bounce':
      return ok(s.rsi[i], s.rsi[i - 1]) && s.rsi[i - 1] < 30 && s.rsi[i] > s.rsi[i - 1] && b.close > b.open;
    case 'bb_revert':
      return ok(s.bbL[i - 1], s.bbL[i]) && p.close < s.bbL[i - 1] && b.close > s.bbL[i] && b.close > b.open;
    case 'breakout': {
      let hi = -Infinity;
      for (let k = i - 20; k < i; k++) hi = Math.max(hi, bars[k].high);
      return ok(s.vAvg[i]) && b.close > hi && b.volume > 1.5 * s.vAvg[i];
    }
    case 'ema_pullback':
      return ok(s.e20[i], s.e50[i]) && s.e20[i] > s.e50[i] && p.low <= s.e20[i - 1] && b.close > s.e20[i] && b.close > b.open;
    case 'gap_fill': {
      const drop = (bars[i - 1].close - bars[i - 4].close) / bars[i - 4].close;
      return ok(s.atr[i]) && drop < -2.5 * (s.atr[i] / b.close) && b.close > b.open && b.close - b.open > 0.6 * (b.high - b.low);
    }
    case 'momentum3':
      return ok(s.e20[i]) && [0, 1, 2].every((k) => bars[i - k].close > bars[i - k].open) && b.close > s.e20[i] && bars[i - 3].close <= bars[i - 3].open;
  }
}

export type MTrade = { ts: number; pnl: number; target: boolean };

/** Uji satu aturan masuk: beli di harga buka bar berikutnya (tunda data), stop = k×ATR, target = rr×risiko, maks. tahan holdBars. */
export function testRule(bars: Bar[], market: Market, entry: (i: number) => boolean, o: { k?: number; rr?: number; hold?: number } = {}): MTrade[] {
  const s = series(bars);
  const k = o.k ?? 1.5, rr = o.rr ?? 1.5, hold = o.hold ?? 24;
  const fee = ROUND_TRIP_FEE_PCT[market];
  const out: MTrade[] = [];
  for (let i = 55; i < bars.length - 2; i++) {
    if (!entry(i) || !ok(s.atr[i]) || s.atr[i] <= 0) continue;
    const e = bars[i + 1].open, stop = e - k * s.atr[i], tgt = e + rr * k * s.atr[i];
    let exit = NaN, hit = false, j = i + 1;
    for (; j < Math.min(bars.length, i + 1 + hold); j++) {
      if (bars[j].low <= stop) { exit = stop; break; }
      if (bars[j].high >= tgt) { exit = tgt; hit = true; break; }
    }
    if (!Number.isFinite(exit)) { j = Math.min(j, bars.length - 1); exit = bars[j].close; }
    out.push({ ts: bars[i].ts, pnl: ((exit - e) / e) * 100 - fee, target: hit });
    i = j; // satu posisi pada satu waktu
  }
  return out;
}

export function testMethod(id: MethodId, bars: Bar[], market: Market) {
  const s = series(bars);
  return testRule(bars, market, (i) => fires(id, bars, s, i));
}

export type Stat = { trades: number; winRate: number; exp: number; pnl: number };
export function stat(t: MTrade[]): Stat {
  const n = t.length, pnl = t.reduce((a, x) => a + x.pnl, 0);
  return { trades: n, winRate: n ? Math.round((t.filter((x) => x.pnl > 0).length / n) * 1000) / 10 : 0, exp: n ? Math.round((pnl / n) * 1000) / 1000 : 0, pnl: Math.round(pnl * 100) / 100 };
}

/** Gabungan: beli bila >= minVotes metode terpilih menyala dalam 2 bar terakhir. */
export function testEnsemble(ids: MethodId[], bars: Bar[], market: Market, minVotes: number) {
  const s = series(bars);
  return testRule(bars, market, (i) => {
    let v = 0;
    for (const id of ids) if (fires(id, bars, s, i) || fires(id, bars, s, i - 1)) v++;
    return v >= minVotes;
  });
}

/** Status metode untuk bar terakhir (dipakai live): metode yang menyala saat ini. */
export function firingNow(bars: Bar[], ids: MethodId[] = METHOD_IDS): MethodId[] {
  if (bars.length < 60) return [];
  const s = series(bars), i = bars.length - 1;
  return ids.filter((id) => fires(id, bars, s, i) || fires(id, bars, s, i - 1));
}
