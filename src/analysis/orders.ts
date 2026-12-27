// Aturan order JTRADING: jarak stop berbasis ATR + struktur harga, target bersih setelah biaya,
// batas ARB BEI, saklar rezim pasar, dan gerbang akhir sebelum kartu BELI boleh tampil.
// Semua fungsi murni (tanpa D1) supaya dipakai sama persis oleh Worker, browser, dan backtest.
import type { Bar } from './indicators.ts';
import { ema } from './indicators.ts';
import { exchangeLocal } from './calendar.ts';
import type { Market } from './signal.ts';

/** Skor minimal agar rencana beli boleh tampil sebagai BELI. */
export const MIN_BUY_SCORE = 65;
/** Biaya beli+jual maksimal terhadap target kotor. Lebih dari ini BELI ditolak. */
export const MAX_COST_SHARE = 0.2;
/** Stop lebih jauh dari ini (x ATR horizon) berarti harga sudah terlalu tinggi dari support: tunggu. */
export const MAX_STOP_ATR = 4;
/** Penyangga di bawah swing low (x ATR). */
export const SWING_BUFFER_ATR = 0.25;
/** VIX di atas ini dianggap volatilitas ekstrem. */
export const VIX_EXTREME = 30;

/** Hanya saham AS yang dinilai sebagai posisi short; IDX reguler & kripto spot: JUAL = hindari beli. */
export const canShort = (market: Market | string) => market === 'US';
export const isAvoid = (market: Market | string, action: string) => action === 'SELL' && !canShort(market);

/**
 * Swing low terdekat (paling baru) di bawah harga sampai bar ke-i: titik rendah yang lebih rendah dari `w` bar
 * di kiri & kanannya. Bila tidak ada, dipakai titik terendah 5 bar terakhir.
 */
export function swingLow(bars: Bar[], i: number, price: number, look = 20, w = 2): number | null {
  for (let j = i - w; j >= Math.max(w, i - look); j--) {
    const lo = bars[j].low;
    if (lo >= price) continue;
    let pivot = true;
    for (let k = j - w; k <= j + w && pivot; k++) if (k !== j && bars[k].low < lo) pivot = false;
    if (pivot) return lo;
  }
  let lo = Infinity;
  for (let j = Math.max(0, i - 4); j <= i; j++) lo = Math.min(lo, bars[j].low);
  return lo < price ? lo : null;
}

/** Kebalikan swingLow, untuk posisi short saham AS. */
export function swingHigh(bars: Bar[], i: number, price: number, look = 20, w = 2): number | null {
  for (let j = i - w; j >= Math.max(w, i - look); j--) {
    const hi = bars[j].high;
    if (hi <= price) continue;
    let pivot = true;
    for (let k = j - w; k <= j + w && pivot; k++) if (k !== j && bars[k].high > hi) pivot = false;
    if (pivot) return hi;
  }
  let hi = -Infinity;
  for (let j = Math.max(0, i - 4); j <= i; j++) hi = Math.max(hi, bars[j].high);
  return hi > price ? hi : null;
}

/** Jarak target (dalam harga) supaya untung bersih = netRR x rugi bersih, keduanya setelah biaya beli+jual. */
export function netTargetDistance(entry: number, risk: number, feePct: number, netRR: number): number {
  const fee = (entry * feePct) / 100;
  return netRR * (risk + fee) + fee;
}

/** Rasio untung bersih : rugi bersih setelah biaya. */
export function netRewardRisk(entry: number, stop: number, target: number, feePct: number): number {
  const fee = (entry * feePct) / 100;
  const loss = Math.abs(entry - stop) + fee;
  return loss > 0 ? (Math.abs(target - entry) - fee) / loss : 0;
}

/** Bagian target kotor yang habis untuk biaya (0,2 = 20%). */
export function costShare(entry: number, target: number, feePct: number): number {
  const gross = (Math.abs(target - entry) / entry) * 100;
  return gross > 0 ? feePct / gross : Infinity;
}

// ---------- ARB (Auto Rejection Bawah) BEI ----------
// SK BEI Kep-00186/BEI/12-2026, berlaku 1 Jan 2027 – 30 Jun 2027 (Papan Utama, Pengembangan, Ekonomi Baru).
export const ARB_UNTIL = '2027-06-30';
/** Harga terendah yang bisa terjadi dalam sehari dari harga penutupan sebelumnya. */
export function arbPrice(prevClose: number, tick: (p: number) => number): number {
  if (prevClose < 15) return Math.max(1, prevClose - 1);
  const raw = prevClose * 0.93;
  const t = tick(raw);
  return Math.ceil(raw / t - 1e-9) * t;
}
export interface ArbInfo { arb: number; level: 'aman' | 'dekat' | 'terkunci'; text: string; expired: boolean }
/** Risiko posisi terkunci: stop di dekat / di bawah batas ARB berarti jual stop-loss bisa tidak terisi. */
export function arbRisk(prevClose: number, stop: number, tick: (p: number) => number, ymd = ''): ArbInfo {
  const arb = arbPrice(prevClose, tick);
  const expired = ymd > ARB_UNTIL;
  const near = stop - arb <= Math.max(prevClose * 0.02, 2 * tick(arb));
  const level = stop <= arb ? 'terkunci' : near ? 'dekat' : 'aman';
  const n = (v: number) => 'Rp' + v.toLocaleString('id-ID');
  const text =
    level === 'terkunci'
      ? `Stop-loss ${n(stop)} berada di atau di bawah batas ARB ${n(arb)}. Bila saham jatuh ke ARB, antrian jual bisa tidak terisi dan posisi terkunci. Perkecil jumlah lot.`
      : level === 'dekat'
        ? `Stop-loss ${n(stop)} dekat batas ARB ${n(arb)}. Bila harga jatuh cepat ke ARB, stop-loss bisa tidak terisi hari itu.`
        : `Stop-loss masih di atas batas ARB ${n(arb)}.`;
  return { arb, level, text: expired ? text + ' Aturan ARB ini tercatat berlaku sampai 30 Juni 2027, periksa aturan terbaru BEI.' : text, expired };
}

// ---------- Saklar rezim pasar ----------
export interface IndexTrend { close: number; ema20: number; ema50: number; state: 'naik' | 'turun' | 'campuran' }

/** Tren indeks memakai penutupan hari yang sudah selesai sebelum `ts` (tidak mengintip hari berjalan). */
export function indexTrendAt(index: Bar[], market: Market, ts: number, pre?: { e20: number[]; e50: number[] }): IndexTrend | null {
  const closes = pre ? null : index.map((b) => b.close);
  const e20 = pre?.e20 ?? ema(closes!, 20), e50 = pre?.e50 ?? ema(closes!, 50);
  const today = exchangeLocal(market, ts).ymd;
  for (let k = index.length - 1; k >= 50; k--) {
    if (exchangeLocal(market, index[k].ts + 3 * 3600).ymd >= today) continue;
    if (!Number.isFinite(e20[k]) || !Number.isFinite(e50[k])) return null;
    const c = index[k].close;
    return { close: c, ema20: e20[k], ema50: e50[k], state: c < e20[k] && e20[k] < e50[k] ? 'turun' : c > e20[k] && e20[k] > e50[k] ? 'naik' : 'campuran' };
  }
  return null;
}

export const INDEX_NAME: Record<Market, string> = { IDX: 'IHSG', US: 'S&P 500', CRYPTO: 'Bitcoin' };
export interface RegimeSwitch { mode: 'WAIT' | 'NORMAL'; why: string[]; trend: IndexTrend | null; vix: number | null }

/** Saklar keras: downtrend berat (indeks < EMA20 < EMA50) atau VIX ekstrem → WAIT / CASH, semua BELI ditahan. */
export function regimeSwitch(market: Market, trend: IndexTrend | null, vix: number | null): RegimeSwitch {
  const why: string[] = [];
  if (trend?.state === 'turun') why.push(`${INDEX_NAME[market]} dalam tren turun berat (di bawah EMA20, dan EMA20 di bawah EMA50)`);
  if (vix !== null && vix >= VIX_EXTREME) why.push(`VIX ${vix.toFixed(1)} (volatilitas ekstrem, batas ${VIX_EXTREME})`);
  return { mode: why.length ? 'WAIT' : 'NORMAL', why, trend, vix };
}

// ---------- Gerbang akhir ----------
export interface MarketTest { trades: number; winRate: number; exp: number | null; rule?: string }
export interface GateInput {
  market: Market;
  score: number;
  entry: number | null;
  stop: number | null;
  target: number | null;
  feePct: number;
  marketTest: MarketTest | null;
  regime: RegimeSwitch | null;
}
export interface GateBlock { code: 'skor' | 'uji-pasar' | 'rezim' | 'biaya' | 'level'; text: string }

/** Uji pasar menahan BELI? (≥100 transaksi dan rata-rata setelah biaya tidak positif) */
export const marketBlocked = (t: MarketTest | null | undefined) => !!t && t.trades >= 100 && t.exp !== null && t.exp <= 0;

/** Semua sumber BELI (skor, algoritma khusus, gabungan strategi, ML) wajib melewati gerbang yang sama. */
export function gateBuy(x: GateInput): GateBlock[] {
  const out: GateBlock[] = [];
  if (x.regime?.mode === 'WAIT') out.push({ code: 'rezim', text: `Mode WAIT / CASH: ${x.regime.why.join('; ')}` });
  if (marketBlocked(x.marketTest))
    out.push({ code: 'uji-pasar', text: `Mode Ketat menahan pasar ini: uji ${x.marketTest!.trades} transaksi rata-rata ${x.marketTest!.exp}% setelah biaya (menang ${x.marketTest!.winRate}%)` });
  if (x.score < MIN_BUY_SCORE) out.push({ code: 'skor', text: `Skor ${Math.round(x.score)} di bawah batas ${MIN_BUY_SCORE}` });
  if (x.entry === null || x.stop === null || x.target === null || !(x.stop < x.entry && x.target > x.entry)) out.push({ code: 'level', text: 'Level entry, stop, atau target tidak lengkap' });
  else {
    const c = costShare(x.entry, x.target, x.feePct);
    if (c > MAX_COST_SHARE) out.push({ code: 'biaya', text: `Biaya transaksi memakan ${Math.round(c * 100)}% dari target (batas ${MAX_COST_SHARE * 100}%)` });
  }
  return out;
}

// ---------- Statistik ----------
export interface DoneRow { action: string; market: Market | string; entry: number | null; exit_price: number | null }
/**
 * Pisahkan hasil sinyal: BELI (dan short AS) dihitung untung/rugi setelah biaya;
 * JUAL IDX/kripto dihitung sebagai filter hindari (uang tetap tunai, tanpa biaya, tidak ada untung/rugi).
 */
export function splitStats(rows: DoneRow[], fee: Record<string, number>) {
  const t = { n: 0, wins: 0, pnl: 0 }, a = { n: 0, ok: 0, avoided: 0, missed: 0 };
  for (const r of rows) {
    if (!r.entry || !r.exit_price) continue;
    const move = ((r.exit_price - r.entry) / r.entry) * 100;
    if (isAvoid(r.market, r.action)) {
      a.n++;
      if (move < 0) { a.ok++; a.avoided += -move; } else a.missed += move;
    } else {
      const p = (r.action === 'BUY' ? move : -move) - (fee[r.market] ?? 0);
      t.n++; t.pnl += p;
      if (p > 0) t.wins++;
    }
  }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return {
    trade: { n: t.n, wins: t.wins, winRate: t.n ? Math.round((t.wins / t.n) * 1000) / 10 : null, pnl: r2(t.pnl), avg: t.n ? r2(t.pnl / t.n) : null },
    avoid: { n: a.n, ok: a.ok, rate: a.n ? Math.round((a.ok / a.n) * 1000) / 10 : null, avgAvoided: a.ok ? r2(a.avoided / a.ok) : null, avgMissed: a.n - a.ok ? r2(a.missed / (a.n - a.ok)) : null },
  };
}

/** Kode tampilan: Yahoo menambah angka pada beberapa koin (UNI7083-USD → UNI-USD). Kode Yahoo tetap dipakai untuk mengambil data. */
export const displaySymbol = (s: string) => s.replace(/^([A-Z]{2,})\d{3,}-USD$/, '$1-USD');
