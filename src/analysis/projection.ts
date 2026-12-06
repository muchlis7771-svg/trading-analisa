// Proyeksi harga 1, 2 dan 5 jam ke depan.
//
// Bukan ramalan angka pasti. Untuk tiap horizon dihitung:
//  - rentang harga 68% & 90% dari volatilitas bar 5 menit terbaru, lalu DIUJI pada data
//    60 hari saham itu sendiri (berapa persen harga benar-benar jatuh di dalam rentang);
//  - peluang naik dan perkiraan harga tengah, dikalibrasi secara empiris: pada 60 hari
//    terakhir, saat skor analisa berada di kelompok yang sama dengan sekarang, berapa kali
//    harga naik setelah N jam dan berapa median perubahannya.

import type { Bar } from './indicators.ts';
import { buildSeries, evaluateAt, PROFILES } from './signal.ts';
import type { ExtraScore, Market } from './signal.ts';

export const HORIZONS_H = [1, 2, 5] as const;
const BARS_PER_HOUR = 12; // bar 5 menit

export interface HorizonProjection {
  hours: number;
  bars: number;
  probUp: number | null; // 0..100
  medianPrice: number;
  low68: number;
  high68: number;
  low90: number;
  high90: number;
  direction: 'naik' | 'turun' | 'sideways';
  samples: number;
  bandHitRate68: number | null; // % harga jatuh di rentang 68% pada uji paruh kedua data
  directionHitRate: number | null; // % historis arah tebakan benar
}

export interface ProjectionResult {
  price: number;
  score: number;
  bucket: string;
  reasons: string[];
  sigmaPerBarPct: number;
  horizons: HorizonProjection[];
  note: string;
}

function bucketOf(score: number): number {
  if (score >= 35) return 2;
  if (score >= 10) return 1;
  if (score > -10) return 0;
  if (score > -35) return -1;
  return -2;
}
const BUCKET_LABEL: Record<number, string> = { 2: 'bullish kuat', 1: 'bullish', 0: 'netral', [-1]: 'bearish', [-2]: 'bearish kuat' };

/** Deviasi standar return log per bar (rolling n bar), tanpa lompatan antar-hari. O(n). */
function rollingSigma(bars: Bar[], n: number): number[] {
  const r = bars.map((b, j) => (j > 0 && b.ts - bars[j - 1].ts <= 3600 ? Math.log(b.close / bars[j - 1].close) : NaN));
  const out = new Array(bars.length).fill(NaN);
  let sum = 0, sq = 0, cnt = 0;
  for (let j = 0; j < bars.length; j++) {
    if (Number.isFinite(r[j])) { sum += r[j]; sq += r[j] * r[j]; cnt++; }
    const k = j - n;
    if (k >= 0 && Number.isFinite(r[k])) { sum -= r[k]; sq -= r[k] * r[k]; cnt--; }
    if (cnt >= 10) out[j] = Math.sqrt(Math.max(0, (sq - (sum * sum) / cnt) / (cnt - 1)));
  }
  return out;
}

const quantile = (a: number[], q: number) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

/**
 * @param bars5m bar 5 menit (idealnya ±60 hari) — bar terakhir = kondisi sekarang
 * @param extra skor tambahan saat ini (konteks pasar & isu makro) yang tidak tersedia historis
 */
export function project(
  bars5m: Bar[],
  daily: Bar[],
  market: Market,
  newsSentiment = 0,
  extra?: ExtraScore,
  horizonsH: readonly number[] = HORIZONS_H,
): ProjectionResult | null {
  const n = bars5m.length;
  if (n < 200) return null;
  const s = buildSeries(bars5m, daily, market);
  const now = evaluateAt(s, n - 1, newsSentiment, PROFILES.hour, extra);
  if (!now) return null;
  const score = now.score;
  const bucket = bucketOf(score);
  const price = bars5m[n - 1].close;
  const sigma = rollingSigma(bars5m, 120);
  const sigNow = sigma[n - 1];

  // Kumpulkan sampel historis (setiap 6 bar = 30 menit, supaya ringan untuk CPU Worker)
  type Sample = { b: number; sig: number; fwd: number[] };
  const samples: Sample[] = [];
  for (let i = 60; i < n - BARS_PER_HOUR; i += 6) {
    const ev = evaluateAt(s, i, 0, PROFILES.hour);
    const sig = sigma[i];
    if (!ev || !Number.isFinite(sig)) continue;
    const fwd = horizonsH.map((h) => {
      const j = i + Math.round(h * BARS_PER_HOUR);
      return j < n ? Math.log(bars5m[j].close / bars5m[i].close) : NaN;
    });
    samples.push({ b: bucketOf(ev.score), sig, fwd });
  }

  const horizons: HorizonProjection[] = horizonsH.map((h, k) => {
    const nb = Math.round(h * BARS_PER_HOUR);
    const valid = samples.filter((x) => Number.isFinite(x.fwd[k]));
    const same = valid.filter((x) => x.b === bucket);
    // Rentang dikalibrasi: kelipatan sigma*sqrt(n) yang historis memuat 68% dan 90% hasil.
    const z = valid.map((x) => Math.abs(x.fwd[k]) / (x.sig * Math.sqrt(nb))).filter(Number.isFinite);
    const k68 = Number.isFinite(quantile(z, 0.68)) ? quantile(z, 0.68) : 1;
    const k90 = Number.isFinite(quantile(z, 0.9)) ? quantile(z, 0.9) : 1.645;
    // Uji keluar-sampel sederhana: kalibrasi dari paruh pertama, diuji pada paruh kedua.
    const half = Math.floor(z.length / 2);
    const k68a = quantile(z.slice(0, half), 0.68);
    const inBand = z.slice(half).filter((v) => v <= k68a).length;
    const tested = z.length - half;
    // Arah: tebakan berdasar kelompok skor (bullish -> naik, bearish -> turun)
    const directional = valid.filter((x) => x.b !== 0 && x.fwd[k] !== 0);
    const dirHit = directional.filter((x) => Math.sign(x.fwd[k]) === Math.sign(x.b)).length;

    const ups = same.filter((x) => x.fwd[k] > 0).length;
    const nonzero = same.filter((x) => x.fwd[k] !== 0).length;
    const probUp = nonzero >= 15 ? Math.round((ups / nonzero) * 100) : null;
    const med = same.length >= 15 ? median(same.map((x) => x.fwd[k])) : 0;
    const sd = (Number.isFinite(sigNow) ? sigNow : 0.003) * Math.sqrt(nb);
    const mid = price * Math.exp(med);
    const direction = probUp === null ? 'sideways' : probUp >= 55 ? 'naik' : probUp <= 45 ? 'turun' : 'sideways';
    const r = (v: number) => Math.round(v * 100) / 100;
    return {
      hours: h,
      bars: nb,
      probUp,
      medianPrice: r(mid),
      low68: r(mid * Math.exp(-k68 * sd)),
      high68: r(mid * Math.exp(k68 * sd)),
      low90: r(mid * Math.exp(-k90 * sd)),
      high90: r(mid * Math.exp(k90 * sd)),
      direction,
      samples: same.length,
      bandHitRate68: tested >= 20 ? Math.round((inBand / tested) * 100) : null,
      directionHitRate: directional.length >= 20 ? Math.round((dirHit / directional.length) * 100) : null,
    };
  });

  return {
    price,
    score,
    bucket: BUCKET_LABEL[bucket],
    reasons: now.reasons,
    sigmaPerBarPct: Math.round(sigNow * 10000) / 100,
    horizons,
    note: 'Horizon dihitung dalam jam bursa; jika melewati penutupan, sisanya berlanjut di sesi berikutnya.',
  };
}
