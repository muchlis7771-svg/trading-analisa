// Deteksi pola candlestick klasik. Setiap pola memberi bias naik (+) atau turun (-).
// Konteks tren (turun sebelum pola reversal naik, dan sebaliknya) diperiksa agar
// pola tidak dibaca di tempat yang salah.

import type { Bar } from './indicators.ts';

export interface Pattern {
  name: string;
  bias: 1 | -1 | 0;
  strength: 1 | 2;
}

const body = (b: Bar) => Math.abs(b.close - b.open);
const range = (b: Bar) => b.high - b.low || 1e-9;
const upper = (b: Bar) => b.high - Math.max(b.open, b.close);
const lower = (b: Bar) => Math.min(b.open, b.close) - b.low;
const bull = (b: Bar) => b.close > b.open;
const bear = (b: Bar) => b.close < b.open;

/** Tren pendek sebelum indeks i: perubahan close 5 bar sebelumnya relatif terhadap rata-rata range. */
function priorTrend(bars: Bar[], i: number): number {
  if (i < 6) return 0;
  let avgR = 0;
  for (let j = i - 6; j < i; j++) avgR += range(bars[j]);
  avgR /= 6;
  return (bars[i - 1].close - bars[i - 6].close) / (avgR || 1e-9);
}

export function detectPatterns(bars: Bar[], i: number): Pattern[] {
  const out: Pattern[] = [];
  if (i < 2) return out;
  const c = bars[i];
  const p = bars[i - 1];
  const pp = bars[i - 2];
  const t = priorTrend(bars, i);
  const down = t < -1;
  const up = t > 1;
  let avgBody = 0;
  for (let j = Math.max(0, i - 10); j < i; j++) avgBody += body(bars[j]);
  avgBody /= Math.min(10, i) || 1;
  const big = (b: Bar) => body(b) > avgBody * 1.2;

  // Satu candle
  if (body(c) <= range(c) * 0.1) out.push({ name: 'Doji (ragu-ragu)', bias: 0, strength: 1 });
  if (down && lower(c) >= 2 * body(c) && upper(c) <= body(c) * 0.6 && body(c) > 0) out.push({ name: 'Hammer (potensi pembalikan naik)', bias: 1, strength: 1 });
  if (down && upper(c) >= 2 * body(c) && lower(c) <= body(c) * 0.6 && body(c) > 0) out.push({ name: 'Inverted hammer', bias: 1, strength: 1 });
  if (up && upper(c) >= 2 * body(c) && lower(c) <= body(c) * 0.6 && body(c) > 0) out.push({ name: 'Shooting star (potensi pembalikan turun)', bias: -1, strength: 1 });
  if (up && lower(c) >= 2 * body(c) && upper(c) <= body(c) * 0.6 && body(c) > 0) out.push({ name: 'Hanging man', bias: -1, strength: 1 });
  if (body(c) >= range(c) * 0.9 && big(c)) out.push(bull(c) ? { name: 'Bullish marubozu (beli dominan)', bias: 1, strength: 1 } : { name: 'Bearish marubozu (jual dominan)', bias: -1, strength: 1 });

  // Dua candle
  if (bear(p) && bull(c) && c.open <= p.close && c.close >= p.open && body(c) > body(p)) out.push({ name: 'Bullish engulfing', bias: 1, strength: down ? 2 : 1 });
  if (bull(p) && bear(c) && c.open >= p.close && c.close <= p.open && body(c) > body(p)) out.push({ name: 'Bearish engulfing', bias: -1, strength: up ? 2 : 1 });
  if (down && bear(p) && bull(c) && c.open < p.low && c.close > (p.open + p.close) / 2 && c.close < p.open) out.push({ name: 'Piercing line', bias: 1, strength: 1 });
  if (up && bull(p) && bear(c) && c.open > p.high && c.close < (p.open + p.close) / 2 && c.close > p.open) out.push({ name: 'Dark cloud cover', bias: -1, strength: 1 });
  if (c.high < p.high && c.low > p.low) out.push({ name: 'Inside bar (konsolidasi)', bias: 0, strength: 1 });

  // Tiga candle
  if (bear(pp) && big(pp) && body(p) < avgBody * 0.5 && bull(c) && c.close > (pp.open + pp.close) / 2) out.push({ name: 'Morning star', bias: 1, strength: 2 });
  if (bull(pp) && big(pp) && body(p) < avgBody * 0.5 && bear(c) && c.close < (pp.open + pp.close) / 2) out.push({ name: 'Evening star', bias: -1, strength: 2 });
  if ([pp, p, c].every(bull) && p.close > pp.close && c.close > p.close && [pp, p, c].every((b) => body(b) > range(b) * 0.5)) out.push({ name: 'Three white soldiers', bias: 1, strength: 2 });
  if ([pp, p, c].every(bear) && p.close < pp.close && c.close < p.close && [pp, p, c].every((b) => body(b) > range(b) * 0.5)) out.push({ name: 'Three black crows', bias: -1, strength: 2 });

  return out;
}

/** Skor gabungan pola: dibatasi ±max. */
export function patternScore(ps: Pattern[], max: number): number {
  const raw = ps.reduce((a, p) => a + p.bias * p.strength * 4, 0);
  return Math.max(-max, Math.min(max, raw));
}
