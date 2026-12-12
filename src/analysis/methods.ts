// Metode analisa tambahan (di luar skor faktor utama) + gabungan yang memilih metode dari hasil uji.
// Semua dihitung pada bar 15 menit; uji memakai tunda data 1 bar, stop/target berbasis ATR, dan biaya per pasar.
import { atr, bollinger, ema, macd, rsi, sma } from './indicators.ts';
import { ROUND_TRIP_FEE_PCT, type Market } from './signal.ts';
import type { Bar } from './indicators.ts';

// Perpustakaan strategi terkenal dari luar (ditulis ulang dari rumus publiknya, bukan kode asing yang diunduh).
// Untuk menambah strategi: tambah id + nama di sini dan aturannya di fires(); CI otomatis mengujinya terus-menerus
// (per pasar & per saham), dan hanya dipakai live bila lolos uji di data baru.
export type MethodId = 'rsi_bounce' | 'bb_revert' | 'breakout' | 'ema_pullback' | 'gap_fill' | 'momentum3'
  | 'turtle' | 'supertrend' | 'ichimoku' | 'keltner' | 'williams_r' | 'connors_rsi2' | 'macd_cross' | 'golden_cross';
export const METHOD_SOURCE: Partial<Record<MethodId, string>> = {
  turtle: 'Richard Dennis & William Eckhardt (Turtle Traders, 1983)',
  supertrend: 'Olivier Seban (Supertrend)',
  ichimoku: 'Goichi Hosoda (Ichimoku Kinko Hyo)',
  keltner: 'Chester Keltner / Linda Raschke (Keltner Channel)',
  williams_r: 'Larry Williams (%R)',
  connors_rsi2: 'Larry Connors (RSI-2)',
  macd_cross: 'Gerald Appel (MACD)',
  golden_cross: 'Persilangan rata-rata bergerak klasik (golden cross)',
};
export const METHOD_NAMES: Record<MethodId, string> = {
  turtle: 'Turtle: tembus tertinggi 55 bar (Donchian)',
  supertrend: 'Supertrend berbalik naik (ATR 10, ×3)',
  ichimoku: 'Ichimoku: Tenkan memotong Kijun ke atas di atas awan',
  keltner: 'Tembus Keltner atas (EMA20 + 2×ATR)',
  williams_r: 'Williams %R keluar dari jenuh jual (−80)',
  connors_rsi2: 'Connors RSI-2 < 10 dalam tren naik',
  macd_cross: 'MACD memotong sinyal ke atas di bawah nol',
  golden_cross: 'EMA9 memotong EMA21 ke atas di atas EMA50',
  rsi_bounce: 'Pantulan RSI jenuh jual (RSI<30 lalu naik)',
  bb_revert: 'Kembali ke rata-rata dari Bollinger bawah',
  breakout: 'Breakout tertinggi 20 bar dengan volume besar',
  ema_pullback: 'Koreksi ke EMA20 dalam tren naik (EMA20>EMA50)',
  gap_fill: 'Turun tajam 3 bar lalu candle hijau kuat (pantulan)',
  momentum3: 'Momentum: 3 candle hijau beruntun di atas EMA20',
};
export const METHOD_IDS = Object.keys(METHOD_NAMES) as MethodId[];

export type Series = { c: number[]; rsi: number[]; e20: number[]; e50: number[]; bbL: number[]; bbM: number[]; atr: number[]; vAvg: number[];
  e9: number[]; e21: number[]; rsi2: number[]; mLine: number[]; mSig: number[]; stDir: number[]; tenkan: number[]; kijun: number[]; spanA: number[]; spanB: number[]; wr: number[] };

const midHL = (bars: Bar[], i: number, n: number) => { let h = -Infinity, l = Infinity; for (let k = Math.max(0, i - n + 1); k <= i; k++) { h = Math.max(h, bars[k].high); l = Math.min(l, bars[k].low); } return (h + l) / 2; };

export function series(bars: Bar[]): Series {
  const c = bars.map((b) => b.close);
  const bb = bollinger(c, 20, 2);
  const a14 = atr(bars, 14), a10 = atr(bars, 10), m = macd(c);
  // Supertrend (ATR 10, faktor 3): arah 1 = naik, -1 = turun.
  const stDir = new Array(c.length).fill(1);
  let up = NaN, dn = NaN;
  for (let i = 0; i < c.length; i++) {
    const hl = (bars[i].high + bars[i].low) / 2, a = a10[i];
    if (!Number.isFinite(a)) continue;
    const bu = hl - 3 * a, bd = hl + 3 * a;
    up = Number.isFinite(up) && c[i - 1] > up ? Math.max(bu, up) : bu;
    dn = Number.isFinite(dn) && c[i - 1] < dn ? Math.min(bd, dn) : bd;
    stDir[i] = i === 0 ? 1 : stDir[i - 1] === -1 && c[i] > dn ? 1 : stDir[i - 1] === 1 && c[i] < up ? -1 : stDir[i - 1];
  }
  const tenkan = bars.map((_, i) => midHL(bars, i, 9)), kijun = bars.map((_, i) => midHL(bars, i, 26));
  // Awan digeser 26 bar ke depan: nilai awan di bar i dihitung dari data bar i-26 (tidak mengintip).
  const spanA = c.map((_, i) => (i >= 26 ? (tenkan[i - 26] + kijun[i - 26]) / 2 : NaN));
  const spanB = c.map((_, i) => (i >= 26 ? midHL(bars, i - 26, 52) : NaN));
  const wr = bars.map((_, i) => { let h = -Infinity, l = Infinity; for (let k = Math.max(0, i - 13); k <= i; k++) { h = Math.max(h, bars[k].high); l = Math.min(l, bars[k].low); } return h > l ? ((h - c[i]) / (h - l)) * -100 : -50; });
  return { c, rsi: rsi(c, 14), e20: ema(c, 20), e50: ema(c, 50), bbL: bb.lower, bbM: bb.mid, atr: a14, vAvg: sma(bars.map((b) => b.volume), 20),
    e9: ema(c, 9), e21: ema(c, 21), rsi2: rsi(c, 2), mLine: m.line, mSig: m.signal, stDir, tenkan, kijun, spanA, spanB, wr };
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
    case 'turtle': {
      if (i < 56) return false;
      let hi = -Infinity;
      for (let k = i - 55; k < i; k++) hi = Math.max(hi, bars[k].high);
      return b.close > hi && p.close <= hi;
    }
    case 'supertrend':
      return s.stDir[i] === 1 && s.stDir[i - 1] === -1;
    case 'ichimoku':
      return ok(s.spanA[i], s.spanB[i]) && s.tenkan[i] > s.kijun[i] && s.tenkan[i - 1] <= s.kijun[i - 1] && b.close > Math.max(s.spanA[i], s.spanB[i]);
    case 'keltner':
      return ok(s.e20[i], s.atr[i], s.e20[i - 1], s.atr[i - 1]) && b.close > s.e20[i] + 2 * s.atr[i] && p.close <= s.e20[i - 1] + 2 * s.atr[i - 1];
    case 'williams_r':
      return s.wr[i - 1] < -80 && s.wr[i] >= -80;
    case 'connors_rsi2':
      return ok(s.rsi2[i], s.e50[i]) && s.rsi2[i] < 10 && b.close > s.e50[i];
    case 'macd_cross':
      return ok(s.mLine[i], s.mSig[i], s.mLine[i - 1], s.mSig[i - 1]) && s.mLine[i] > s.mSig[i] && s.mLine[i - 1] <= s.mSig[i - 1] && s.mLine[i] < 0;
    case 'golden_cross':
      return ok(s.e9[i], s.e21[i], s.e50[i]) && s.e9[i] > s.e21[i] && s.e9[i - 1] <= s.e21[i - 1] && b.close > s.e50[i];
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
