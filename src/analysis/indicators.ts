// Indikator teknikal. Semua fungsi mengembalikan array sepanjang input;
// nilai yang belum bisa dihitung diisi NaN.

export interface Bar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export function sma(values: number[], period: number): number[] {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values: number[], period: number): number[] {
  const out = new Array(values.length).fill(NaN);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** RSI Wilder */
export function rsi(closes: number[], period = 14): number[] {
  const out = new Array(closes.length).fill(NaN);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

export function macd(closes: number[], fast = 12, slow = 26, signal = 9) {
  const ef = ema(closes, fast);
  const es = ema(closes, slow);
  const line = closes.map((_, i) => ef[i] - es[i]);
  const firstValid = line.findIndex((v) => !Number.isNaN(v));
  const sig = new Array(closes.length).fill(NaN);
  if (firstValid >= 0) {
    const sub = ema(line.slice(firstValid), signal);
    for (let i = 0; i < sub.length; i++) sig[firstValid + i] = sub[i];
  }
  const hist = line.map((v, i) => v - sig[i]);
  return { line, signal: sig, hist };
}

/** Average True Range (Wilder) */
export function atr(bars: Bar[], period = 14): number[] {
  const out = new Array(bars.length).fill(NaN);
  if (bars.length <= period) return out;
  const tr = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
  let prev = 0;
  for (let i = 1; i <= period; i++) prev += tr[i];
  prev /= period;
  out[period] = prev;
  for (let i = period + 1; i < bars.length; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

/** VWAP yang di-reset setiap hari perdagangan (berdasarkan tanggal di zona bursa). */
export function vwap(bars: Bar[], utcOffsetHours: number): number[] {
  const out = new Array(bars.length).fill(NaN);
  let day = '';
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const d = new Date((b.ts + utcOffsetHours * 3600) * 1000).toISOString().slice(0, 10);
    if (d !== day) {
      day = d;
      pv = 0;
      vol = 0;
    }
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * b.volume;
    vol += b.volume;
    out[i] = vol > 0 ? pv / vol : tp;
  }
  return out;
}

export function bollinger(closes: number[], period = 20, mult = 2) {
  const mid = sma(closes, period);
  const upper = new Array(closes.length).fill(NaN);
  const lower = new Array(closes.length).fill(NaN);
  for (let i = period - 1; i < closes.length; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += (closes[j] - mid[i]) ** 2;
    const sd = Math.sqrt(s / period);
    upper[i] = mid[i] + mult * sd;
    lower[i] = mid[i] - mult * sd;
  }
  return { mid, upper, lower };
}

export function last<T>(arr: T[]): T {
  return arr[arr.length - 1];
}

/** ADX beserta +DI / -DI (Wilder). */
export function adx(bars: Bar[], period = 14) {
  const n = bars.length;
  const adxOut = new Array(n).fill(NaN);
  const pdiOut = new Array(n).fill(NaN);
  const mdiOut = new Array(n).fill(NaN);
  if (n <= period * 2) return { adx: adxOut, pdi: pdiOut, mdi: mdiOut };
  let tr = 0, pdm = 0, mdm = 0;
  const dx: number[] = new Array(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    const b = bars[i], p = bars[i - 1];
    const t = Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close));
    const up = b.high - p.high, dn = p.low - b.low;
    const pd = up > dn && up > 0 ? up : 0;
    const md = dn > up && dn > 0 ? dn : 0;
    if (i <= period) {
      tr += t; pdm += pd; mdm += md;
      if (i < period) continue;
    } else {
      tr = tr - tr / period + t;
      pdm = pdm - pdm / period + pd;
      mdm = mdm - mdm / period + md;
    }
    const pdi = tr ? (100 * pdm) / tr : 0;
    const mdi = tr ? (100 * mdm) / tr : 0;
    pdiOut[i] = pdi;
    mdiOut[i] = mdi;
    dx[i] = pdi + mdi ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
  }
  let a = 0;
  for (let i = period; i < period * 2; i++) a += dx[i];
  a /= period;
  adxOut[period * 2 - 1] = a;
  for (let i = period * 2; i < n; i++) {
    a = (a * (period - 1) + dx[i]) / period;
    adxOut[i] = a;
  }
  return { adx: adxOut, pdi: pdiOut, mdi: mdiOut };
}

/** Stochastic %K (dihaluskan) dan %D. */
export function stochastic(bars: Bar[], period = 14, smoothK = 3, smoothD = 3) {
  const raw = bars.map((_, i) => {
    if (i < period - 1) return NaN;
    let hh = -Infinity, ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) { hh = Math.max(hh, bars[j].high); ll = Math.min(ll, bars[j].low); }
    return hh === ll ? 50 : ((bars[i].close - ll) / (hh - ll)) * 100;
  });
  const smooth = (arr: number[], p: number) => arr.map((_, i) => {
    if (i < p - 1) return NaN;
    let s = 0;
    for (let j = i - p + 1; j <= i; j++) s += arr[j];
    return s / p;
  });
  const k = smooth(raw, smoothK);
  return { k, d: smooth(k, smoothD) };
}
