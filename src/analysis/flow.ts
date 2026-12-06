// Analisa aliran dana (proksi "bandarmologi") dari harga + volume.
// Data broker summary (siapa yang beli/jual) di BEI tidak tersedia gratis, jadi
// akumulasi/distribusi diperkirakan dari indikator volume standar:
// OBV, Accumulation/Distribution Line, Chaikin Money Flow, Money Flow Index.

import type { Bar } from './indicators.ts';

export function obv(bars: Bar[]): number[] {
  const out: number[] = [];
  let v = 0;
  bars.forEach((b, i) => {
    if (i > 0) v += b.close > bars[i - 1].close ? b.volume : b.close < bars[i - 1].close ? -b.volume : 0;
    out.push(v);
  });
  return out;
}

/** Money flow multiplier: posisi close di dalam range bar (-1..1). */
const mfm = (b: Bar) => (b.high === b.low ? 0 : (b.close - b.low - (b.high - b.close)) / (b.high - b.low));

export function adLine(bars: Bar[]): number[] {
  const out: number[] = [];
  let v = 0;
  for (const b of bars) out.push((v += mfm(b) * b.volume));
  return out;
}

/** Chaikin Money Flow */
export function cmf(bars: Bar[], period = 20): number[] {
  return bars.map((_, i) => {
    if (i < period - 1) return NaN;
    let mv = 0;
    let vol = 0;
    for (let j = i - period + 1; j <= i; j++) {
      mv += mfm(bars[j]) * bars[j].volume;
      vol += bars[j].volume;
    }
    return vol > 0 ? mv / vol : 0;
  });
}

/** Money Flow Index */
export function mfi(bars: Bar[], period = 14): number[] {
  const tp = bars.map((b) => (b.high + b.low + b.close) / 3);
  return bars.map((_, i) => {
    if (i < period) return NaN;
    let pos = 0;
    let neg = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const f = tp[j] * bars[j].volume;
      if (tp[j] > tp[j - 1]) pos += f;
      else if (tp[j] < tp[j - 1]) neg += f;
    }
    return neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
  });
}

/** Kemiringan relatif (regresi linier sederhana) dari n nilai terakhir hingga indeks i, dinormalisasi. */
export function slope(values: number[], i: number, n: number): number {
  if (i - n + 1 < 0) return NaN;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  let minV = Infinity, maxV = -Infinity;
  for (let k = 0; k < n; k++) {
    const y = values[i - n + 1 + k];
    sx += k; sy += y; sxy += k * y; sxx += k * k;
    minV = Math.min(minV, y); maxV = Math.max(maxV, y);
  }
  const m = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const range = maxV - minV;
  return range === 0 ? 0 : (m * n) / range; // ±1 ≈ bergerak penuh searah selama n bar
}

export interface FlowSeries {
  obv: number[];
  ad: number[];
  cmf20: number[];
  mfi14: number[];
}

export function buildFlow(bars: Bar[]): FlowSeries {
  return { obv: obv(bars), ad: adLine(bars), cmf20: cmf(bars, 20), mfi14: mfi(bars, 14) };
}

export type FlowStatus = 'Akumulasi kuat' | 'Akumulasi' | 'Netral' | 'Distribusi' | 'Distribusi kuat';

export interface FlowResult {
  status: FlowStatus;
  score: number; // -15..15
  cmf: number | null;
  mfi: number | null;
  obvTrend: number | null;
  priceTrend: number | null;
  notes: string[];
}

/** Ringkasan akumulasi/distribusi pada bar harian ke-i (memakai 10 & 20 hari terakhir). */
export function flowAt(bars: Bar[], f: FlowSeries, i: number): FlowResult | null {
  if (i < 25) return null;
  const closes = bars.map((b) => b.close);
  const obvT = slope(f.obv, i, 10);
  const adT = slope(f.ad, i, 10);
  const prT = slope(closes, i, 10);
  const c = f.cmf20[i];
  const m = f.mfi14[i];
  let pts = 0;
  const notes: string[] = [];

  if (c > 0.1) { pts += 2; notes.push(`CMF ${c.toFixed(2)}: uang masuk dominan`); }
  else if (c > 0.03) pts += 1;
  else if (c < -0.1) { pts -= 2; notes.push(`CMF ${c.toFixed(2)}: uang keluar dominan`); }
  else if (c < -0.03) pts -= 1;

  if (obvT > 0.5 && adT > 0.3) { pts += 2; notes.push('OBV & A/D naik: volume beli lebih besar'); }
  else if (obvT < -0.5 && adT < -0.3) { pts -= 2; notes.push('OBV & A/D turun: volume jual lebih besar'); }

  // Divergensi: harga datar/turun tetapi OBV naik = akumulasi diam-diam (dan sebaliknya)
  if (prT < 0.2 && obvT > 0.6) { pts += 2; notes.push('Divergensi positif: harga tertahan tapi volume beli naik (indikasi akumulasi)'); }
  if (prT > -0.2 && obvT < -0.6) { pts -= 2; notes.push('Divergensi negatif: harga bertahan tapi volume jual naik (indikasi distribusi)'); }

  if (m > 80) { pts -= 1; notes.push(`MFI ${m.toFixed(0)}: jenuh beli`); }
  else if (m < 20) { pts += 1; notes.push(`MFI ${m.toFixed(0)}: jenuh jual`); }

  // Volume besar pada candle naik/turun dalam 5 hari terakhir
  let avgV = 0;
  for (let j = i - 20; j < i; j++) avgV += bars[j].volume;
  avgV /= 20;
  for (let j = i - 4; j <= i; j++) {
    const b = bars[j];
    if (avgV > 0 && b.volume > 2 * avgV) {
      if (b.close > b.open && mfm(b) > 0.3) { pts += 1; notes.push(`Volume ${(b.volume / avgV).toFixed(1)}x dengan candle naik kuat (${new Date(b.ts * 1000).toISOString().slice(5, 10)})`); }
      else if (b.close < b.open && mfm(b) < -0.3) { pts -= 1; notes.push(`Volume ${(b.volume / avgV).toFixed(1)}x dengan candle turun kuat (${new Date(b.ts * 1000).toISOString().slice(5, 10)})`); }
    }
  }

  pts = Math.max(-6, Math.min(6, pts));
  const status: FlowStatus = pts >= 4 ? 'Akumulasi kuat' : pts >= 2 ? 'Akumulasi' : pts <= -4 ? 'Distribusi kuat' : pts <= -2 ? 'Distribusi' : 'Netral';
  const r2 = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
  return { status, score: Math.round((pts / 6) * 15), cmf: r2(c), mfi: r2(m), obvTrend: r2(obvT), priceTrend: r2(prT), notes };
}
