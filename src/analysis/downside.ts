// Belajar tren TURUN: bila harga sedang turun, seberapa jauh lagi biasanya turun (perkiraan dasar)
// dan berapa lama sampai titik terendah. Dipelajari dari riwayat (latih 60% awal), diuji sekali di 40% akhir
// yang belum pernah dilihat. Model per keadaan (tren, RSI, kekuatan turun) hanya dipakai bila galatnya
// lebih kecil daripada patokan sederhana (median seluruh pasar); kalau tidak, patokan yang dipakai.
import { ema, rsi, type Bar } from './indicators.ts';
import { BARS_PER_DAY, type Market } from './signal.ts';

export interface Bucket { n: number; q25: number; q50: number; q75: number; t50: number; rebound: number }
export interface DownTest { n: number; coverage: number; mae: number; baseMae: number; tMae: number; baseTMae: number }
export interface DownModel {
  unit: 'bar15' | 'hari'; horizon: number; trained: number; accepted: boolean;
  base: Bucket; buckets: Record<string, Bucket>; test: DownTest | null; note: string;
}
export interface DownForecast {
  scope: 'intraday' | 'harian'; key: string; soFar: number;
  q25: number; q50: number; q75: number; t50: number; unit: string; rebound: number;
  priceLow: number; priceMid: number; priceHigh: number; n: number; fromModel: boolean;
}

interface Ep { i: number; key: string; further: number; tBottom: number; up: boolean }

const r2 = (v: number) => Math.round(v * 100) / 100;
const q = (a: number[], p: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const k = (s.length - 1) * p, lo = Math.floor(k); return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (k - lo); };
const median = (a: number[]) => q(a, 0.5);

/** Volatilitas per bar (rata-rata |perubahan|) dari n bar terakhir sebelum i. */
function volAt(c: number[], i: number, n: number) {
  let s = 0, k = 0;
  for (let j = Math.max(1, i - n); j <= i; j++) { s += Math.abs(c[j] / c[j - 1] - 1); k++; }
  return k ? s / k : 0;
}

/** Keadaan saat turun: tren (di atas/bawah EMA panjang), RSI, dan kekuatan turun dibanding volatilitas. */
function stateKey(close: number, emaL: number, r: number, z: number) {
  const tr = close >= emaL ? 'naik' : 'turun';
  const rs = r < 30 ? 'jenuh' : r < 45 ? 'lemah' : 'normal';
  const st = z >= 3 ? 'tajam' : 'biasa';
  return `${tr}|${rs}|${st}`;
}

/** Cari kejadian turun di deretan bar dan ukur lanjutan turunnya. look = bar pembanding, H = cakrawala. */
function episodes(bars: Bar[], look: number, H: number, emaN: number, minPct: number, zMin: number, withOutcome = true): Ep[] {
  const c = bars.map((b) => b.close);
  const e = ema(c, emaN), rr = rsi(c, 14);
  const out: Ep[] = [];
  let next = Math.max(emaN, look + 20);
  for (let i = next; i < bars.length - (withOutcome ? H : 0); i++) {
    if (i < next) continue;
    const ch = c[i] / c[i - look] - 1;
    const v = volAt(c, i - look, 60) * Math.sqrt(look);
    if (!(ch <= -minPct / 100) || !v || -ch / v < zMin) continue;
    const key = stateKey(c[i], e[i], rr[i] ?? 50, -ch / v);
    let lo = Infinity, t = 0;
    for (let j = i + 1; j <= i + H; j++) if (bars[j].low < lo) { lo = bars[j].low; t = j - i; }
    out.push({ i, key, further: r2((lo / c[i] - 1) * 100), tBottom: t, up: c[i + H] > c[i] });
    next = i + Math.ceil(H / 2); // kejadian tidak tumpang-tindih
  }
  return out;
}

function bucket(eps: Ep[]): Bucket {
  const f = eps.map((x) => x.further), t = eps.map((x) => x.tBottom);
  return { n: eps.length, q25: r2(q(f, 0.25)), q50: r2(median(f)), q75: r2(q(f, 0.75)), t50: Math.round(median(t)), rebound: eps.length ? Math.round((eps.filter((x) => x.up).length / eps.length) * 1000) / 10 : 0 };
}

const MIN_N = 25;
const pick = (m: { base: Bucket; buckets: Record<string, Bucket> }, key: string) => {
  const b = m.buckets[key];
  return b && b.n >= MIN_N ? b : m.base;
};

/** Latih & uji satu jenis cakrawala dari kumpulan deret (satu pasar). */
function trainScope(series: Bar[][], look: number, H: number, emaN: number, minPct: number, zMin: number, unit: DownModel['unit']): DownModel | null {
  // Potong waktu bersama: 60% awal latih, 40% akhir uji (berdasarkan waktu, tanpa bocor).
  const all: { ts: number; ep: Ep }[] = [];
  for (const bars of series) for (const ep of episodes(bars, look, H, emaN, minPct, zMin)) all.push({ ts: bars[ep.i].ts, ep });
  if (all.length < 60) return null;
  all.sort((a, b) => a.ts - b.ts);
  const cut = all[Math.floor(all.length * 0.6)].ts;
  const tr = all.filter((x) => x.ts < cut).map((x) => x.ep), te = all.filter((x) => x.ts >= cut).map((x) => x.ep);
  const fit = (eps: Ep[]) => {
    const g = new Map<string, Ep[]>();
    for (const x of eps) { if (!g.has(x.key)) g.set(x.key, []); g.get(x.key)!.push(x); }
    return { base: bucket(eps), buckets: Object.fromEntries([...g].map(([k, v]) => [k, bucket(v)])) };
  };
  const m = fit(tr);
  let cov = 0, mae = 0, bmae = 0, tm = 0, btm = 0;
  for (const x of te) {
    const b = pick(m, x.key);
    if (x.further >= b.q25 && x.further <= b.q75) cov++;
    mae += Math.abs(x.further - b.q50); bmae += Math.abs(x.further - m.base.q50);
    tm += Math.abs(x.tBottom - b.t50); btm += Math.abs(x.tBottom - m.base.t50);
  }
  const n = te.length;
  const test: DownTest = { n, coverage: n ? Math.round((cov / n) * 1000) / 10 : 0, mae: r2(mae / (n || 1)), baseMae: r2(bmae / (n || 1)), tMae: r2(tm / (n || 1)), baseTMae: r2(btm / (n || 1)) };
  const accepted = n >= 30 && test.mae < test.baseMae;
  const final = fit(all.map((x) => x.ep)); // setelah lolos/gagal uji, pakai semua data untuk angka terbaru
  return {
    unit, horizon: H, trained: all.length, accepted,
    base: final.base, buckets: accepted ? final.buckets : {}, test,
    note: accepted
      ? `Per keadaan lebih akurat di data uji (selisih rata-rata ${test.mae}% vs patokan ${test.baseMae}%), jadi dipakai.`
      : `Per keadaan tidak lebih akurat dari patokan pasar di data uji (${test.mae}% vs ${test.baseMae}%), jadi dipakai angka rata-rata pasar.`,
  };
}

const INTRA = (m: Market) => ({ look: 4, H: BARS_PER_DAY[m], emaN: 50, minPct: m === 'CRYPTO' ? 1.2 : 0.8, zMin: 2 });
const DAILY = { look: 5, H: 20, emaN: 50, minPct: 3, zMin: 1.5 };

/** Latih model tren turun satu pasar: intraday (15 menit, cakrawala 1 hari bursa) dan harian (cakrawala 20 hari bursa). */
export function trainDownside(intra: Bar[][], daily: Bar[][], market: Market) {
  const a = INTRA(market);
  return {
    intraday: trainScope(intra, a.look, a.H, a.emaN, a.minPct, a.zMin, 'bar15'),
    harian: trainScope(daily, DAILY.look, DAILY.H, DAILY.emaN, DAILY.minPct, DAILY.zMin, 'hari'),
  };
}

/** Perkiraan untuk keadaan sekarang (dipanggil live, ringan). null bila harga tidak sedang turun. */
export function forecastDown(intraday: Bar[], daily: Bar[], market: Market, model: { intraday?: DownModel | null; harian?: DownModel | null } | null): DownForecast | null {
  if (!model) return null;
  const tryScope = (bars: Bar[], p: { look: number; emaN: number; minPct: number; zMin: number }, m: DownModel | null | undefined, scope: DownForecast['scope']): DownForecast | null => {
    if (!m || bars.length < p.emaN + p.look + 2) return null;
    const c = bars.map((b) => b.close), i = c.length - 1;
    const ch = c[i] / c[i - p.look] - 1, v = volAt(c, i - p.look, 60) * Math.sqrt(p.look);
    if (!(ch <= -p.minPct / 100) || !v || -ch / v < p.zMin) return null;
    const key = stateKey(c[i], ema(c, p.emaN)[i], rsi(c, 14)[i] ?? 50, -ch / v);
    const b = pick(m, key);
    const price = c[i];
    const unit = m.unit === 'hari' ? 'hari bursa' : market === 'CRYPTO' ? 'jam' : 'jam bursa';
    const t = m.unit === 'hari' ? b.t50 : Math.round((b.t50 * 15) / 60 * 10) / 10;
    return { scope, key, soFar: r2(ch * 100), q25: b.q25, q50: b.q50, q75: b.q75, t50: t, unit, rebound: b.rebound,
      priceLow: price * (1 + b.q25 / 100), priceMid: price * (1 + b.q50 / 100), priceHigh: price * (1 + b.q75 / 100), n: b.n, fromModel: b !== m.base };
  };
  // Tren turun beberapa hari lebih penting; kalau tidak ada, lihat penurunan dalam hari.
  return tryScope(daily, DAILY, model.harian, 'harian') ?? tryScope(intraday, INTRA(market), model.intraday, 'intraday');
}

export const KEY_LABEL = (k: string) => {
  const [tr, rs, st] = k.split('|');
  return `${tr === 'naik' ? 'tren besar masih naik' : 'tren besar turun'}, RSI ${rs === 'jenuh' ? 'jenuh jual (<30)' : rs === 'lemah' ? 'lemah (30–45)' : 'normal'}, turun ${st}`;
};
