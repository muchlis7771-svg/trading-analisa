// Pemindai saham: mencari saham yang sedang bergerak kuat (berpotensi naik/turun tinggi)
// dari banyak saham sekaligus memakai endpoint "spark" Yahoo (±20 saham per request),
// supaya tetap dalam batas gratis (50 request per eksekusi Worker).
// Hasilnya kandidat untuk dipantau, BUKAN kepastian harga akan terus bergerak ke arah itu.
import type { Market } from './analysis/signal.ts';
import { fetchSpark } from './data/yahoo.ts';
import type { SparkSeries } from './data/yahoo.ts';
import type { Env } from './lib/http.ts';
import { dateLabel, exchangeLocal, marketStatus } from './analysis/calendar.ts';

export const UNIVERSE: Record<Market, string[]> = {
  IDX: [
    'BBCA', 'BBRI', 'BMRI', 'BBNI', 'BRIS', 'BBTN', 'ARTO', 'TLKM', 'ISAT', 'EXCL', 'TOWR', 'MTEL', 'ASII', 'UNTR', 'UNVR', 'ICBP', 'INDF',
    'KLBF', 'SIDO', 'CPIN', 'JPFA', 'AMRT', 'MAPI', 'ACES', 'ERAA', 'GOTO', 'BUKA', 'EMTK', 'ANTM', 'MDKA', 'INCO', 'MBMA', 'AMMN', 'PTBA',
    'ADRO', 'ITMG', 'HRUM', 'MEDC', 'PGAS', 'AKRA', 'SMGR', 'INTP', 'BRPT', 'TPIA', 'ESSA', 'INKP', 'TKIM', 'CUAN', 'PANI', 'AADI',
  ].map((c) => c + '.JK'),
  US: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AMD', 'NFLX', 'AVGO', 'JPM', 'BAC', 'XOM', 'KO', 'PFE', 'INTC', 'PLTR', 'COIN', 'UBER', 'DIS'],
  // Kripto (harga dalam US$, data Yahoo hampir real-time, 24 jam)
  CRYPTO: ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'TRX', 'DOT', 'LTC', 'BCH', 'NEAR', 'SUI20947', 'ATOM', 'UNI7083', 'XLM', 'HBAR', 'SHIB'].map((c) => c + '-USD'),
};

export interface ScanItem {
  symbol: string;
  name: string | null;
  tracked: boolean;
  price: number;
  changePct: number;
  mom30: number; // perubahan 30 menit terakhir (%)
  move1h: number; // perkiraan gerak wajar 1 jam (±%, 1 deviasi standar)
  dayHigh: number;
  dayLow: number;
  rangePos: number; // 0 = di harga terendah hari ini, 1 = di tertinggi
  foreignPct5: number | null;
  signal: { action: string; score: number } | null;
  score: number; // + = potensi naik, - = potensi turun
  upTo: number; // harga bila bergerak 1 deviasi ke atas dalam 1 jam
  downTo: number;
  reasons: string[];
}

const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
/** Harga: 2 desimal, tetapi aset murah tetap 4 angka penting ($0,04836 tidak menjadi $0,05). */
const roundPx = (v: number) => (Math.abs(v) >= 10 ? round(v) : v === 0 ? 0 : Number(v.toPrecision(4)));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** @param isToday false bila data dari sesi sebelumnya (bursa libur / belum buka) — kata "hari ini" diganti. */
export function scoreSeries(
  sp: SparkSeries,
  extra: { foreignPct5: number | null; signal: { action: string; score: number } | null },
  isToday = true,
) {
  const day = isToday ? 'hari ini' : 'pada sesi terakhir';
  const last30 = isToday ? '30 menit terakhir' : '30 menit terakhir sesi';
  const c = sp.close;
  if (c.length < 8) return null;
  const price = c[c.length - 1];
  const prev = sp.previousClose ?? c[0];
  const rets: number[] = [];
  for (let i = Math.max(1, c.length - 60); i < c.length; i++) if (c[i - 1] > 0) rets.push(Math.log(c[i] / c[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length - 1));
  // Untuk saham dengan fraksi harga besar (banyak 0), sd bisa 0 — beri batas bawah.
  const move1h = Math.max(sd * Math.sqrt(12) * 100, 0.15);
  const back = c[Math.max(0, c.length - 7)];
  const mom30 = ((price - back) / back) * 100;
  const changePct = prev ? ((price - prev) / prev) * 100 : 0;
  const hi = Math.max(...c), lo = Math.min(...c);
  const rangePos = hi > lo ? (price - lo) / (hi - lo) : 0.5;
  const reasons: string[] = [];
  let score = 0;
  const z = clamp(mom30 / move1h, -2, 2);
  score += z;
  if (Math.abs(mom30) >= move1h * 0.5) reasons.push(`${mom30 > 0 ? 'Naik' : 'Turun'} ${round(Math.abs(mom30))}% dalam ${last30}`);
  score += clamp(changePct / (move1h * 3), -1, 1);
  if (Math.abs(changePct) >= 1) reasons.push(`${changePct > 0 ? 'Menguat' : 'Melemah'} ${round(Math.abs(changePct))}% ${day}`);
  score += (rangePos - 0.5) * 1.2;
  if (rangePos >= 0.9 && changePct > 0) reasons.push(`${isToday ? 'Di' : 'Ditutup'} dekat harga tertinggi ${day} (berpotensi breakout)`);
  if (rangePos <= 0.1 && changePct < 0) reasons.push(`${isToday ? 'Di' : 'Ditutup'} dekat harga terendah ${day} (berpotensi breakdown)`);
  if (extra.foreignPct5 !== null) {
    score += clamp(extra.foreignPct5 / 10, -1, 1) * 0.6;
    if (Math.abs(extra.foreignPct5) >= 3) reasons.push(`Asing net ${extra.foreignPct5 > 0 ? 'beli' : 'jual'} 5 hari (${round(extra.foreignPct5, 1)}% volume)`);
  }
  if (extra.signal && extra.signal.action !== 'HOLD') {
    score += clamp(extra.signal.score / 50, -1, 1);
    reasons.push(`Sinyal JTRADING ${extra.signal.action === 'BUY' ? 'BELI' : 'JUAL/HINDARI'} (skor ${extra.signal.score})`);
  }
  return {
    price,
    changePct: round(changePct),
    mom30: round(mom30),
    move1h: round(move1h),
    dayHigh: hi,
    dayLow: lo,
    rangePos: round(rangePos),
    score: round(score),
    upTo: roundPx(price * (1 + move1h / 100)),
    downTo: roundPx(price * (1 - move1h / 100)),
    reasons,
  };
}

/** Berpotensi naik: skor cukup, momentum 30 menit benar-benar positif, dan ada alasan yang mendukung. */
export const isUpCandidate = (x: Pick<ScanItem, 'score' | 'mom30' | 'reasons'>) => x.score >= 0.5 && x.mom30 > 0 && x.reasons.length > 0;
export const isDownCandidate = (x: Pick<ScanItem, 'score' | 'mom30' | 'reasons'>) => x.score <= -0.5 && x.mom30 < 0 && x.reasons.length > 0;

const cache = new Map<Market, { at: number; data: unknown }>();

export async function runScanner(env: Env, market: Market) {
  const hit = cache.get(market);
  if (hit && Date.now() - hit.at < 90_000) return hit.data;
  const tracked = await env.DB.prepare(
    'SELECT s.symbol, s.name, g.action, g.score FROM symbols s LEFT JOIN signals g ON g.symbol = s.symbol WHERE s.active = 1 AND s.market = ?',
  )
    .bind(market)
    .all<{ symbol: string; name: string; action: string | null; score: number | null }>();
  const trackedMap = new Map(tracked.results.map((r) => [r.symbol, r]));
  const universe = [...new Set([...tracked.results.map((r) => r.symbol), ...UNIVERSE[market]])];

  const chunks: string[][] = [];
  for (let i = 0; i < universe.length; i += 20) chunks.push(universe.slice(i, i + 20));
  const results = await Promise.allSettled(chunks.map((c) => fetchSpark(c)));
  const series = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  const failed = results.filter((r) => r.status === 'rejected').length;

  let foreign = new Map<string, number>();
  let foreignTop: { date: string; buy: any[]; sell: any[] } | null = null;
  if (market === 'IDX') {
    const f = await env.DB.prepare(
      `SELECT code, SUM(fbuy - fsell) AS net, SUM(volume) AS vol FROM foreign_flow
       WHERE date IN (SELECT DISTINCT date FROM foreign_flow ORDER BY date DESC LIMIT 5) GROUP BY code`,
    ).all<{ code: string; net: number; vol: number }>();
    foreign = new Map(f.results.filter((r) => r.vol > 0).map((r) => [r.code + '.JK', Math.round((r.net / r.vol) * 1000) / 10]));
    const latest = await env.DB.prepare('SELECT MAX(date) AS d FROM foreign_flow').first<{ d: string | null }>();
    if (latest?.d) {
      const q = (order: string) =>
        env.DB.prepare(
          `SELECT code, close, prev, (fbuy - fsell) AS net, (fbuy - fsell) * close AS netValue, volume FROM foreign_flow
           WHERE date = ? ORDER BY netValue ${order} LIMIT 10`,
        )
          .bind(latest.d)
          .all();
      const [buy, sell] = await Promise.all([q('DESC'), q('ASC')]);
      foreignTop = { date: latest.d, buy: buy.results, sell: sell.results };
    }
  }

  const status = marketStatus(market);
  const lastTs = Math.max(0, ...series.map((x) => x.ts[x.ts.length - 1] ?? 0));
  const sessionDate = lastTs ? exchangeLocal(market, lastTs).ymd : status.lastSession;
  const isToday = sessionDate === status.today;
  const items: ScanItem[] = [];
  for (const sp of series) {
    const t = trackedMap.get(sp.symbol);
    const sig = t && t.action ? { action: t.action, score: t.score ?? 0 } : null;
    const r = scoreSeries(sp, { foreignPct5: foreign.get(sp.symbol) ?? null, signal: sig }, isToday);
    if (!r) continue;
    items.push({ symbol: sp.symbol, name: t?.name ?? null, tracked: !!t, foreignPct5: foreign.get(sp.symbol) ?? null, signal: sig, ...r });
  }
  const up = items.filter(isUpCandidate).sort((a, b) => b.score - a.score).slice(0, 12);
  const down = items.filter(isDownCandidate).sort((a, b) => a.score - b.score).slice(0, 12);
  const volatile = [...items].sort((a, b) => b.move1h - a.move1h).slice(0, 8);
  const data = {
    market,
    scanned: items.length,
    universe: universe.length,
    failedChunks: failed,
    generatedAt: Math.floor(Date.now() / 1000),
    session: { date: sessionDate, label: dateLabel(sessionDate), isToday, phase: status.phase, next: dateLabel(status.nextSession), nextOpenTs: status.nextOpenTs },
    up,
    down,
    volatile,
    foreignTop,
  };
  if (items.length) cache.set(market, { at: Date.now(), data });
  return data;
}
