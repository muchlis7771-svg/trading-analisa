// Analisa lanjutan yang dijalankan di browser:
//  1. Pola jam perdagangan: jam berapa saham ini secara historis cenderung naik / turun,
//     dan kapan harga tertinggi / terendah harian paling sering terjadi (data 5 menit ±60 hari).
//  2. Perkiraan BESOK: peluang naik, kisaran harga penutupan, perkiraan harga tertinggi &
//     terendah besok — dikalibrasi dari riwayat harian ±5 tahun saham itu sendiri, lalu
//     diuji pada 30% data terakhir yang tidak dipakai untuk kalibrasi.
import type { Bar } from './indicators.ts';
import { ema, rsi } from './indicators.ts';
import { cmf } from './flow.ts';
import { roundPrice } from './signal.ts';
import type { Market } from './signal.ts';

// ---------- util ----------
const r2 = (v: number) => Math.round(v * 100) / 100;
const q = (a: number[], p: number) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))];
};

const usOffsetCache = new Map<number, number>();
/** Selisih jam waktu bursa terhadap UTC (IDX tetap +7, AS mengikuti musim panas/dingin New York). */
export function exchangeOffset(market: Market, ts: number): number {
  if (market === 'IDX') return 7;
  const day = Math.floor(ts / 86400);
  const hit = usOffsetCache.get(day);
  if (hit !== undefined) return hit;
  let off = -5;
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })
      .formatToParts(new Date(ts * 1000))
      .find((p) => p.type === 'timeZoneName')?.value;
    const m = part?.match(/GMT([+-]\d+)/);
    if (m) off = Number(m[1]);
  } catch { /* pakai -5 */ }
  usOffsetCache.set(day, off);
  return off;
}

// ---------- 1. Pola jam perdagangan ----------
export interface HourBucket {
  label: string; // "09:00–09:30"
  startMin: number; // menit sejak 00:00 waktu bursa
  avgRetPct: number; // rata-rata perubahan harga dalam 30 menit itu
  upPct: number; // % hari harga naik di jam itu
  downPct: number; // % hari harga turun di jam itu (sisanya tidak berubah)
  n: number;
  t: number; // t-statistik (|t| >= 2 = cukup konsisten, bukan kebetulan)
  highPct: number; // % hari harga tertinggi harian terjadi di jam ini
  lowPct: number; // % hari harga terendah harian terjadi di jam ini
}

export interface IntradayProfile {
  days: number;
  buckets: HourBucket[];
  bestUp: HourBucket | null;
  bestDown: HourBucket | null;
  usualHigh: HourBucket | null;
  usualLow: HourBucket | null;
  tz: string;
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function intradayProfile(bars5m: Bar[], market: Market): IntradayProfile | null {
  if (bars5m.length < 200) return null;
  type Agg = { rets: number[]; high: number; low: number };
  const agg = new Map<number, Agg>();
  const days = new Map<string, { bucket: number; bar: Bar }[]>();
  for (const b of bars5m) {
    const off = exchangeOffset(market, b.ts);
    const local = new Date((b.ts + off * 3600) * 1000);
    const key = local.toISOString().slice(0, 10);
    const min = local.getUTCHours() * 60 + local.getUTCMinutes();
    const bucket = Math.floor(min / 30) * 30;
    if (!days.has(key)) days.set(key, []);
    days.get(key)!.push({ bucket, bar: b });
  }
  let nDays = 0;
  for (const list of days.values()) {
    if (list.length < 20) continue; // hari tidak lengkap
    nDays++;
    let hi = -Infinity, lo = Infinity, hiB = 0, loB = 0;
    const byB = new Map<number, Bar[]>();
    for (const { bucket, bar } of list) {
      if (!byB.has(bucket)) byB.set(bucket, []);
      byB.get(bucket)!.push(bar);
      if (bar.high > hi) { hi = bar.high; hiB = bucket; }
      if (bar.low < lo) { lo = bar.low; loB = bucket; }
    }
    for (const [bucket, bs] of byB) {
      if (!agg.has(bucket)) agg.set(bucket, { rets: [], high: 0, low: 0 });
      const a = agg.get(bucket)!;
      const o = bs[0].open, c = bs[bs.length - 1].close;
      if (o > 0) a.rets.push(((c - o) / o) * 100);
    }
    if (!agg.has(hiB)) agg.set(hiB, { rets: [], high: 0, low: 0 });
    if (!agg.has(loB)) agg.set(loB, { rets: [], high: 0, low: 0 });
    agg.get(hiB)!.high++;
    agg.get(loB)!.low++;
  }
  if (nDays < 10) return null;
  const buckets: HourBucket[] = [...agg.entries()]
    .filter(([, a]) => a.rets.length >= Math.max(8, nDays * 0.4))
    .sort((x, y) => x[0] - y[0])
    .map(([start, a]) => {
      const n = a.rets.length;
      const mean = a.rets.reduce((s, v) => s + v, 0) / n;
      const sd = Math.sqrt(a.rets.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, n - 1));
      return {
        label: `${hhmm(start)}–${hhmm(start + 30)}`,
        startMin: start,
        avgRetPct: Math.round(mean * 1000) / 1000,
        upPct: Math.round((a.rets.filter((v) => v > 0).length / n) * 100),
        downPct: Math.round((a.rets.filter((v) => v < 0).length / n) * 100),
        n,
        t: sd > 0 ? r2(mean / (sd / Math.sqrt(n))) : 0,
        highPct: Math.round((a.high / nDays) * 100),
        lowPct: Math.round((a.low / nDays) * 100),
      };
    });
  const byRet = [...buckets].sort((a, b) => b.avgRetPct - a.avgRetPct);
  const bestUp = byRet[0] && byRet[0].avgRetPct > 0 ? byRet[0] : null;
  const bestDown = byRet[byRet.length - 1] && byRet[byRet.length - 1].avgRetPct < 0 ? byRet[byRet.length - 1] : null;
  const usualHigh = [...buckets].sort((a, b) => b.highPct - a.highPct)[0] ?? null;
  const usualLow = [...buckets].sort((a, b) => b.lowPct - a.lowPct)[0] ?? null;
  return { days: nDays, buckets, bestUp, bestDown, usualHigh, usualLow, tz: market === 'IDX' ? 'WIB' : 'waktu New York' };
}

// ---------- 2. Perkiraan besok ----------
export interface NextDayForecast {
  price: number;
  score: number;
  state: string;
  factors: string[];
  probUp: number | null;
  medianPrice: number;
  low68: number;
  high68: number;
  expHigh: number; // median harga tertinggi besok
  expHighStrong: number; // 25% hari terbaik mencapai >= ini
  expLow: number; // median harga terendah besok
  expLowWeak: number; // 25% hari terburuk turun <= ini
  gapPct: number; // median selisih harga pembukaan vs penutupan sebelumnya
  samples: number;
  test: { n: number; hitRate: number | null; baseUpRate: number; bandHit68: number | null };
}

const STATE: Record<number, string> = { 2: 'tren naik kuat', 1: 'cenderung naik', 0: 'netral', [-1]: 'cenderung turun', [-2]: 'tren turun kuat' };

export function projectNextDay(daily: Bar[], market: Market): NextDayForecast | null {
  const n = daily.length;
  if (n < 260) return null;
  const c = daily.map((b) => b.close);
  const e20 = ema(c, 20), e50 = ema(c, 50), rs = rsi(c, 14), cf = cmf(daily, 20);
  const scoreAt = (i: number) => {
    const f: string[] = [];
    let s = 0;
    if (c[i] > e20[i]) { s += 15; f.push('Harga di atas EMA20 harian'); } else { s -= 15; f.push('Harga di bawah EMA20 harian'); }
    if (e20[i] > e50[i]) { s += 10; f.push('EMA20 di atas EMA50 (tren menengah naik)'); } else { s -= 10; f.push('EMA20 di bawah EMA50 (tren menengah turun)'); }
    if (rs[i] < 30) { s += 10; f.push(`RSI harian ${Math.round(rs[i])} (jenuh jual)`); } else if (rs[i] > 70) { s -= 10; f.push(`RSI harian ${Math.round(rs[i])} (jenuh beli)`); }
    if (cf[i] > 0.05) { s += 10; f.push('Aliran dana 20 hari positif (CMF)'); } else if (cf[i] < -0.05) { s -= 10; f.push('Aliran dana 20 hari negatif (CMF)'); }
    const r5 = i >= 5 ? (c[i] / c[i - 5] - 1) * 100 : 0;
    if (r5 > 3) { s += 5; f.push(`Naik ${r2(r5)}% dalam 5 hari`); } else if (r5 < -3) { s -= 5; f.push(`Turun ${r2(-r5)}% dalam 5 hari`); }
    const b = s >= 25 ? 2 : s >= 10 ? 1 : s > -10 ? 0 : s > -25 ? -1 : -2;
    return { s, b, f };
  };
  type S = { b: number; r: number; hi: number; lo: number; gap: number };
  const samples: S[] = [];
  for (let i = 60; i < n - 1; i++) {
    if (!(c[i] > 0) || !Number.isFinite(rs[i]) || !Number.isFinite(cf[i])) continue;
    const nx = daily[i + 1];
    samples.push({ b: scoreAt(i).b, r: Math.log(nx.close / c[i]), hi: nx.high / c[i] - 1, lo: nx.low / c[i] - 1, gap: nx.open / c[i] - 1 });
  }
  const now = scoreAt(n - 1);
  const price = c[n - 1];
  const same = samples.filter((x) => x.b === now.b);
  const pool = same.length >= 40 ? same : samples;
  const nz = pool.filter((x) => x.r !== 0);
  const probUp = nz.length >= 30 ? Math.round((nz.filter((x) => x.r > 0).length / nz.length) * 100) : null;
  const rs_ = pool.map((x) => x.r);
  const recent = samples.slice(-250);
  // Rentang 68%: lebar dari volatilitas 250 hari terakhir, digeser median kelompok kondisi saat ini.
  const med = q(rs_, 0.5);
  const rr = recent.map((x) => x.r);
  const rmed = q(rr, 0.5); // kisaran tertinggi/terendah dari setahun terakhir (volatilitas terkini)
  const his = recent.map((x) => x.hi), los = recent.map((x) => x.lo);

  // Uji keluar-sampel: kalibrasi 70% data awal, uji 30% terakhir.
  const cut = Math.floor(samples.length * 0.7);
  const train = samples.slice(0, cut), test = samples.slice(cut);
  const trainProb = new Map<number, number>();
  for (const b of [-2, -1, 0, 1, 2]) {
    const t = train.filter((x) => x.b === b && x.r !== 0);
    if (t.length >= 30) trainProb.set(b, t.filter((x) => x.r > 0).length / t.length);
  }
  let calls = 0, hits = 0, inBand = 0, banded = 0;
  test.forEach((x, k) => {
    const win = samples.slice(Math.max(0, cut + k - 250), cut + k).map((y) => y.r);
    if (win.length >= 100) {
      banded++;
      if (x.r >= q(win, 0.16) && x.r <= q(win, 0.84)) inBand++;
    }
    const p = trainProb.get(x.b);
    if (p !== undefined && x.r !== 0 && (p >= 0.55 || p <= 0.45)) {
      calls++;
      if ((p >= 0.55) === (x.r > 0)) hits++;
    }
  });
  const testNz = test.filter((x) => x.r !== 0);
  const rp = (v: number, mode: 'up' | 'down') => roundPrice(v, market, mode);
  return {
    price,
    score: now.s,
    state: STATE[now.b],
    factors: now.f,
    probUp,
    medianPrice: rp(price * Math.exp(med), 'down'),
    low68: rp(price * Math.exp(med + q(rr, 0.16) - rmed), 'down'),
    high68: rp(price * Math.exp(med + q(rr, 0.84) - rmed), 'up'),
    expHigh: rp(price * (1 + q(his, 0.5)), 'up'),
    expHighStrong: rp(price * (1 + q(his, 0.75)), 'up'),
    expLow: rp(price * (1 + q(los, 0.5)), 'down'),
    expLowWeak: rp(price * (1 + q(los, 0.25)), 'down'),
    gapPct: r2(q(recent.map((x) => x.gap), 0.5) * 100),
    samples: pool.length,
    test: {
      n: calls,
      hitRate: calls >= 20 ? Math.round((hits / calls) * 100) : null,
      baseUpRate: testNz.length ? Math.round((testNz.filter((x) => x.r > 0).length / testNz.length) * 100) : 0,
      bandHit68: banded >= 30 ? Math.round((inBand / banded) * 100) : null,
    },
  };
}
