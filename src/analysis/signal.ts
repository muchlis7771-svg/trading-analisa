// Mesin sinyal. Horizon utama: swing 1-5 hari bursa; intraday (5 jam - 1 hari) dan ±1 jam sebagai sekunder.
// Semua indikator dihitung sekali untuk seluruh seri (kausal: nilai di indeks i
// hanya memakai data <= i), lalu skor bisa dievaluasi di indeks mana pun.
// Ini membuat analisa live dan backtest memakai logika yang sama persis,
// dan tetap ringan untuk batas CPU Cloudflare Workers paket gratis.

import { adx, atr, bollinger, ema, macd, rsi, sma, stochastic, vwap } from './indicators.ts';
import { buildFlow, flowAt } from './flow.ts';
import type { FlowResult } from './flow.ts';
import { detectPatterns, patternScore } from './patterns.ts';
import type { Pattern } from './patterns.ts';
import type { Bar } from './indicators.ts';
import { costShare, indexTrendAt, isAvoid, MAX_COST_SHARE, MAX_STOP_ATR, netTargetDistance, regimeSwitch, SWING_BUFFER_ATR, swingHigh, swingLow } from './orders.ts';

export type Market = 'IDX' | 'US' | 'CRYPTO';
export const marketOf = (sym: string): Market => (sym.endsWith('.JK') ? 'IDX' : sym.endsWith('-USD') ? 'CRYPTO' : 'US');
export type Action = 'BUY' | 'SELL' | 'HOLD';

export interface Signal {
  action: Action;
  score: number;
  confidence: 'rendah' | 'sedang' | 'tinggi';
  /** % bobot faktor yang searah dengan sinyal (0-100). */
  agreement: number;
  /** Faktor penting yang bertentangan dengan sinyal. */
  conflicts: string[];
  price: number;
  entry: number | null;
  target: number | null;
  stopLoss: number | null;
  /** Level acuan beli (entry/target/stop) walau sinyal belum BELI: untuk dipantau, bukan untuk masuk. */
  ref?: { entry: number; target: number; stopLoss: number };
  reasons: string[];
  indicators: Record<string, number | null>;
  patterns: { daily: string[]; intraday: string[] };
  flow: FlowResult | null;
  /** Poin mentah per kelompok faktor (sebelum bobot belajar). */
  factorPts: Partial<Record<FactorCat, number>>;
}

export const MARKET_UTC_OFFSET: Record<Market, number> = { IDX: 7, US: -5, CRYPTO: 0 };
/** Perkiraan jumlah bar 15 menit dalam satu hari bursa. */
export const BARS_PER_DAY: Record<Market, number> = { IDX: 24, US: 26, CRYPTO: 96 };

/**
 * Profil horizon trading.
 * - swing: bar 15 menit, horizon 1-5 hari bursa, stop lebih lebar dari intraday (utama IDX & kripto, lihat MAIN_PLAN)
 * - day : bar 15 menit, horizon 5 jam - 1 hari (utama saham AS, sekunder di pasar lain)
 * - hour: bar 5 menit, horizon ±1 jam (target & stop lebih rapat)
 */
export interface Profile {
  id: 'swing' | 'day' | 'hour';
  interval: '15m' | '5m';
  riskAtr: number;
  dailyAtrFrac: number;
  maxHold: Record<Market, number>;
  /** Skor minimal untuk BELI / JUAL. */
  threshold: number;
  /** Minimal % faktor yang searah; di bawah ini sinyal menjadi TUNGGU. */
  minAgreement: number;
  /** Untung bersih minimal = rasio ini x rugi bersih, keduanya setelah biaya. */
  netRR: number;
  /** Target kotor minimal = risiko x rasio ini (hasil setelan mesin, bila ada). */
  rewardRisk?: number;
  /** Cara keluar hasil setelan mesin (lihat backtest opts.exitMode). */
  exitMode?: 'fixed' | 'partial' | 'trail';
}
export const PROFILES: Record<'swing' | 'day' | 'hour', Profile> = {
  swing: { id: 'swing', interval: '15m', riskAtr: 2, dailyAtrFrac: 0.6, netRR: 2, maxHold: { IDX: 5 * BARS_PER_DAY.IDX, US: 5 * BARS_PER_DAY.US, CRYPTO: 5 * BARS_PER_DAY.CRYPTO }, threshold: 35, minAgreement: 65 },
  day: { id: 'day', interval: '15m', riskAtr: 2, dailyAtrFrac: 0.4, netRR: 2, maxHold: BARS_PER_DAY, threshold: 35, minAgreement: 65 },
  hour: { id: 'hour', interval: '5m', riskAtr: 1.5, dailyAtrFrac: 0, netRR: 2, maxHold: { IDX: 12, US: 12, CRYPTO: 12 }, threshold: 50, minAgreement: 65 },
};

/**
 * Aturan order utama per pasar. Bawaan: swing. Saham AS memakai intraday atas pilihan pemilik (27 Des 2026),
 * karena hanya di sana intraday untung tipis pada data uji sedangkan swing rugi.
 */
export const MAIN_PLAN: Record<Market, 'swing' | 'day'> = { IDX: 'swing', US: 'day', CRYPTO: 'swing' };

/** Perkiraan biaya beli+jual (%) termasuk pajak; IDX ±0,35-0,45% di kebanyakan sekuritas. */
/** Kripto: perkiraan biaya taker beli+jual di exchange lokal (±0,3%). */
export const ROUND_TRIP_FEE_PCT: Record<Market, number> = { IDX: 0.4, US: 0.05, CRYPTO: 0.3 };

/** Fraksi harga (tick size) BEI. */
export function idxTick(price: number): number {
  if (price < 200) return 1;
  if (price < 500) return 2;
  if (price < 2000) return 5;
  if (price < 5000) return 10;
  return 25;
}

export function roundPrice(price: number, market: Market, mode: 'up' | 'down'): number {
  if (market === 'IDX') {
    const t = idxTick(price);
    return mode === 'up' ? Math.ceil(price / t) * t : Math.floor(price / t) * t;
  }
  const f = mode === 'up' ? Math.ceil : Math.floor;
  // Kripto bisa sangat murah (mis. DOGE, SHIB): pakai 4 angka penting.
  const dec = market === 'CRYPTO' ? Math.max(2, 4 - Math.floor(Math.log10(Math.max(price, 1e-9)))) : 2;
  const k = 10 ** Math.min(dec, 10);
  return f(price * k) / k;
}

export interface Series {
  bars: Bar[];
  market: Market;
  closes: number[];
  ema9: number[];
  ema21: number[];
  rsi14: number[];
  macdHist: number[];
  atr14: number[];
  vwap: number[];
  volSma20: number[];
  /** Untuk setiap bar intraday: indeks bar harian terakhir yang SUDAH selesai sebelum hari bar itu. */
  dailyIdx: number[];
  adx14: number[];
  pdi: number[];
  mdi: number[];
  stochK: number[];
  stochD: number[];
  bbUpper: number[];
  bbLower: number[];
  daily: {
    bars: Bar[];
    ema20: number[];
    ema50: number[];
    rsi14: number[];
    atr14: number[];
    /** Dihitung saat dibutuhkan (dan disimpan) supaya analisa live tetap ringan. */
    flow: (di: number) => FlowResult | null;
    patterns: (di: number) => Pattern[];
    high20: (di: number) => number;
    low20: (di: number) => number;
  };
}

function dayKey(ts: number, offset: number): string {
  return new Date((ts + offset * 3600) * 1000).toISOString().slice(0, 10);
}

export function buildSeries(intraday: Bar[], daily: Bar[], market: Market): Series {
  const off = MARKET_UTC_OFFSET[market];
  const closes = intraday.map((b) => b.close);
  const dCloses = daily.map((b) => b.close);
  const dailyIdx: number[] = [];
  let p = -1;
  for (const b of intraday) {
    const k = dayKey(b.ts, off);
    while (p + 1 < daily.length && dayKey(daily[p + 1].ts, off) < k) p++;
    dailyIdx.push(p);
  }
  return {
    bars: intraday,
    market,
    closes,
    ema9: ema(closes, 9),
    ema21: ema(closes, 21),
    rsi14: rsi(closes, 14),
    macdHist: macd(closes).hist,
    atr14: atr(intraday, 14),
    vwap: vwap(intraday, off),
    volSma20: sma(intraday.map((b) => b.volume), 20),
    dailyIdx,
    ...(() => {
      const a = adx(intraday, 14);
      const st = stochastic(intraday);
      const bb = bollinger(closes, 20, 2);
      return { adx14: a.adx, pdi: a.pdi, mdi: a.mdi, stochK: st.k, stochD: st.d, bbUpper: bb.upper, bbLower: bb.lower };
    })(),
    daily: (() => {
      const f = buildFlow(daily);
      const memo = <T>(fn: (i: number) => T) => {
        const cache = new Map<number, T>();
        return (i: number) => {
          if (!cache.has(i)) cache.set(i, fn(i));
          return cache.get(i)!;
        };
      };
      const high20 = memo((i) => (i < 20 ? NaN : Math.max(...daily.slice(i - 19, i + 1).map((b) => b.high))));
      const low20 = memo((i) => (i < 20 ? NaN : Math.min(...daily.slice(i - 19, i + 1).map((b) => b.low))));
      return {
        bars: daily,
        ema20: ema(dCloses, 20),
        ema50: ema(dCloses, 50),
        rsi14: rsi(dCloses, 14),
        atr14: atr(daily, 14),
        flow: memo((i) => flowAt(daily, f, i)),
        patterns: memo((i) => detectPatterns(daily, i)),
        high20,
        low20,
      };
    })(),
  };
}

const ok = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);
const fmtN = (v: number) => (Math.abs(v) < 10 ? Number(v.toPrecision(5)) : Math.round(v * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 10 });
const r2 = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
/** Harga: 2 desimal, tetapi aset murah (mis. $0,04836) tetap 5 angka penting. */
const rPx = (v: number) => (!Number.isFinite(v) ? null : v !== 0 && Math.abs(v) < 10 ? Number(v.toPrecision(5)) : r2(v));

/**
 * Evaluasi sinyal di bar ke-i.
 * @param newsSentiment rata-rata sentimen berita terbaru (-1..1), 0 jika tidak ada
 */
export interface ExtraScore {
  /** Faktor tambahan beserta poinnya (positif = mendukung naik). */
  factors: { text: string; pts: number; cat?: 'context' | 'foreign' }[];
}

/** Kelompok faktor yang bobotnya dipelajari per saham (lihat learn.ts). */
export const FACTOR_CATS = {
  trend_daily: 'Tren harian (EMA20/50)',
  rsi_daily: 'RSI harian',
  ema_intraday: 'Momentum EMA9/21',
  vwap: 'Posisi vs VWAP',
  rsi: 'RSI intraday',
  macd: 'MACD',
  volume: 'Lonjakan volume',
  adx: 'ADX (kekuatan tren)',
  stoch: 'Stochastic',
  bollinger: 'Bollinger Band',
  breakout: 'Breakout 20 hari',
  candle_daily: 'Candlestick harian',
  candle_intraday: 'Candlestick intraday',
  flow: 'Akumulasi/distribusi',
  news: 'Sentimen berita',
  context: 'Konteks pasar & makro',
  foreign: 'Aliran asing',
} as const;
export type FactorCat = keyof typeof FACTOR_CATS;
export type Weights = Partial<Record<FactorCat, number>>;

export function evaluateAt(
  s: Series,
  i: number,
  newsSentiment = 0,
  profile: Profile = PROFILES.day,
  extra?: ExtraScore,
  weights?: Weights,
): Signal | null {
  const price = s.closes[i];
  const a = s.atr14[i];
  if (!ok(price) || !ok(a) || !ok(s.ema21[i]) || !ok(s.macdHist[i - 1])) return null;

  let score = 0;
  // Setiap faktor dicatat beserta poinnya, supaya bisa dibedakan mana yang mendukung
  // dan mana yang bertentangan dengan sinyal akhir.
  const factors: { text: string; pts: number }[] = [];
  let mark = 0;
  let cat: FactorCat = 'trend_daily';
  // Poin mentah per kelompok (sebelum bobot) — dicatat untuk mesin belajar.
  const factorPts: Partial<Record<FactorCat, number>> = {};
  const reasons = {
    push: (...texts: string[]) =>
      texts.forEach((t) => {
        const raw = score - mark;
        factorPts[cat] = (factorPts[cat] ?? 0) + raw;
        const w = weights?.[cat] ?? 1;
        score = mark + raw * w;
        factors.push({ text: t, pts: Math.round(raw * w * 10) / 10 });
        mark = score;
      }),
  };

  // 1. Tren harian (konteks besar)
  const di = s.dailyIdx[i];
  const d = s.daily;
  const dE20 = di >= 0 ? d.ema20[di] : NaN;
  const dE50 = di >= 0 ? d.ema50[di] : NaN;
  const dClose = di >= 0 ? d.bars[di].close : NaN;
  if (ok(dE20) && ok(dE50)) {
    if (dClose > dE20 && dE20 > dE50) {
      score += 20;
      reasons.push('Tren harian naik (harga > EMA20 > EMA50)');
    } else if (dClose < dE20 && dE20 < dE50) {
      score -= 20;
      reasons.push('Tren harian turun (harga < EMA20 < EMA50)');
    } else {
      reasons.push('Tren harian sideways');
    }
  }
  cat = 'rsi_daily';
  const dRsi = di >= 0 ? d.rsi14[di] : NaN;
  if (ok(dRsi)) {
    if (dRsi > 75) {
      score -= 8;
      reasons.push(`RSI harian jenuh beli (${dRsi.toFixed(0)})`);
    } else if (dRsi < 25) {
      score += 8;
      reasons.push(`RSI harian jenuh jual (${dRsi.toFixed(0)}), peluang pantulan`);
    }
  }

  // 2. Tren intraday
  cat = 'ema_intraday';
  if (s.ema9[i] > s.ema21[i]) {
    score += 15;
    reasons.push('EMA9 di atas EMA21 (momentum intraday naik)');
  } else {
    score -= 15;
    reasons.push('EMA9 di bawah EMA21 (momentum intraday turun)');
  }

  // 3. Posisi terhadap VWAP
  cat = 'vwap';
  const vw = s.vwap[i];
  if (ok(vw)) {
    if (price > vw) {
      score += 10;
      reasons.push('Harga di atas VWAP sesi berjalan');
    } else {
      score -= 10;
      reasons.push('Harga di bawah VWAP sesi berjalan');
    }
  }

  // 4. RSI intraday
  cat = 'rsi';
  const r = s.rsi14[i];
  if (ok(r)) {
    if (r > 75) {
      score -= 12;
      reasons.push(`RSI intraday jenuh beli (${r.toFixed(0)}), rawan koreksi`);
    } else if (r >= 50 && r <= 68) {
      score += 10;
      reasons.push(`RSI intraday sehat bullish (${r.toFixed(0)})`);
    } else if (r < 30) {
      score += 5;
      reasons.push(`RSI intraday jenuh jual (${r.toFixed(0)})`);
    } else if (r < 45) {
      score -= 8;
      reasons.push(`RSI intraday lemah (${r.toFixed(0)})`);
    }
  }

  // 5. MACD histogram
  cat = 'macd';
  const h = s.macdHist[i];
  const hp = s.macdHist[i - 1];
  if (h > 0 && h > hp) {
    score += 15;
    reasons.push('MACD histogram positif dan menguat');
  } else if (h < 0 && h < hp) {
    score -= 15;
    reasons.push('MACD histogram negatif dan melemah');
  } else if (h > 0) {
    score += 5;
    reasons.push('MACD histogram positif tapi melemah');
  } else {
    score -= 5;
    reasons.push('MACD histogram negatif tapi membaik');
  }

  cat = 'volume';
  // 6. Konfirmasi volume (4 bar terakhir vs rata-rata 20 bar)
  const vAvg = s.volSma20[i];
  if (ok(vAvg) && vAvg > 0 && i >= 4) {
    let v4 = 0;
    for (let j = i - 3; j <= i; j++) v4 += s.bars[j].volume;
    v4 /= 4;
    const chg = price - s.closes[i - 4];
    if (v4 > vAvg * 1.5) {
      const dir = chg >= 0 ? 1 : -1;
      score += 10 * dir;
      reasons.push(`Volume ${(v4 / vAvg).toFixed(1)}x rata-rata, ${dir > 0 ? 'mendukung kenaikan' : 'mendukung penurunan'}`);
    }
  }

  // 7. Kekuatan tren (ADX) dan arah (+DI/-DI)
  cat = 'adx';
  const ax = s.adx14[i];
  if (ok(ax)) {
    if (ax >= 25) {
      const dir = s.pdi[i] > s.mdi[i] ? 1 : -1;
      score += 6 * dir;
      reasons.push(`ADX ${ax.toFixed(0)}: tren intraday kuat ${dir > 0 ? 'naik' : 'turun'}`);
    } else if (ax < 15) {
      reasons.push(`ADX ${ax.toFixed(0)}: pasar tanpa tren jelas (sinyal tren kurang andal)`);
    }
  }

  // 8. Stochastic: persilangan di area jenuh
  cat = 'stoch';
  const k = s.stochK[i], kd = s.stochD[i], kp = s.stochK[i - 1], kdp = s.stochD[i - 1];
  if (ok(k) && ok(kd) && ok(kp) && ok(kdp)) {
    if (kp < kdp && k > kd && k < 30) { score += 6; reasons.push(`Stochastic golden cross di area jenuh jual (${k.toFixed(0)})`); }
    else if (kp > kdp && k < kd && k > 70) { score -= 6; reasons.push(`Stochastic dead cross di area jenuh beli (${k.toFixed(0)})`); }
  }

  // 9. Bollinger Band
  cat = 'bollinger';
  if (ok(s.bbUpper[i]) && ok(s.bbLower[i])) {
    if (price > s.bbUpper[i]) { score -= 4; reasons.push('Harga keluar di atas Bollinger atas (rawan pullback)'); }
    else if (price < s.bbLower[i]) { score += 4; reasons.push('Harga di bawah Bollinger bawah (rawan pantulan)'); }
  }

  // 10. Breakout support/resistance 20 hari
  cat = 'breakout';
  const h20 = di >= 0 ? d.high20(di) : NaN;
  const l20 = di >= 0 ? d.low20(di) : NaN;
  if (ok(h20) && price > h20) { score += 8; reasons.push(`Breakout di atas resistance 20 hari (${fmtN(h20)})`); }
  else if (ok(l20) && price < l20) { score -= 8; reasons.push(`Jebol support 20 hari (${fmtN(l20)})`); }

  // 11. Pola candlestick harian (hari bursa terakhir yang sudah selesai) dan intraday
  const dPats = di >= 0 ? d.patterns(di) : [];
  const iPats = detectPatterns(s.bars, i);
  const dps = patternScore(dPats, 10);
  cat = 'candle_daily';
  if (dPats.some((p) => p.bias)) {
    score += dps;
    reasons.push(`Candle harian: ${dPats.filter((p) => p.bias).map((p) => p.name).join(', ')}`);
  }
  const ips = patternScore(iPats, 6);
  cat = 'candle_intraday';
  if (iPats.some((p) => p.bias)) {
    score += ips;
    reasons.push(`Candle intraday: ${iPats.filter((p) => p.bias).map((p) => p.name).join(', ')}`);
  }

  // 12. Akumulasi / distribusi (proksi bandar dari volume harian)
  cat = 'flow';
  const flow = di >= 0 ? d.flow(di) : null;
  if (flow) {
    score += flow.score;
    reasons.push(`Aliran dana harian: ${flow.status}`);
  }

  // 13. Sentimen berita
  cat = 'news';
  if (newsSentiment !== 0) {
    const ns = Math.max(-1, Math.min(1, newsSentiment));
    score += ns * 15;
    reasons.push(`Sentimen berita ${ns > 0.15 ? 'positif' : ns < -0.15 ? 'negatif' : 'netral'} (${ns.toFixed(2)})`);
  }

  // 14. Konteks pasar & isu makro (IHSG, S&P 500, rupiah, berita global/dalam negeri)
  if (extra) for (const f of extra.factors) {
    cat = f.cat ?? 'context';
    score += f.pts;
    reasons.push(f.text);
  }

  score = Math.max(-100, Math.min(100, Math.round(score)));
  let action: Action = score >= profile.threshold ? 'BUY' : score <= -profile.threshold ? 'SELL' : 'HOLD';
  const abs = Math.abs(score);

  // Keyakinan tidak hanya dari besar skor, tetapi juga dari kesepakatan antar faktor.
  const pro = factors.reduce((x, f) => x + Math.max(0, f.pts), 0);
  const con = factors.reduce((x, f) => x + Math.max(0, -f.pts), 0);
  const dir = action === 'SELL' ? -1 : 1;
  const agreement = pro + con > 0 ? (dir > 0 ? pro : con) / (pro + con) : 0;
  const conflicts = factors.filter((f) => (action === 'HOLD' ? false : f.pts * dir <= -6)).map((f) => f.text);
  if (action !== 'HOLD' && agreement * 100 < profile.minAgreement) {
    factors.push({ text: `Faktor terlalu bertentangan (hanya ${Math.round(agreement * 100)}% searah), jadi tunggu`, pts: 0 });
    action = 'HOLD';
  }
  let confidence: Signal['confidence'] = 'rendah';
  if (abs >= 60 && agreement >= 0.75 && conflicts.length <= 1) confidence = 'tinggi';
  else if (abs >= 45 && agreement >= 0.65) confidence = 'sedang';

  // Rencana trading: risiko = maks(k x ATR, jarak ke swing low terdekat + penyangga), minimal 2 tick.
  const dAtr = di >= 0 ? d.atr14[di] : NaN;
  const minRisk = s.market === 'IDX' ? 2 * idxTick(price) : s.market === 'CRYPTO' ? price * 0.002 : 0.02;
  const base = Math.max(profile.riskAtr * a, ok(dAtr) ? profile.dailyAtrFrac * dAtr : 0, minRisk);
  const feePct = ROUND_TRIP_FEE_PCT[s.market];
  const plan = (long: boolean) => {
    const sw = long ? swingLow(s.bars, i, price) : swingHigh(s.bars, i, price);
    const toSwing = sw === null ? 0 : Math.abs(price - sw) + SWING_BUFFER_ATR * a;
    const e = roundPrice(price, s.market, long ? 'down' : 'up');
    const st = roundPrice(long ? price - Math.max(base, toSwing) : price + Math.max(base, toSwing), s.market, long ? 'down' : 'up');
    // Jarak dihitung ulang dari harga yang sudah dibulatkan ke fraksi, supaya rasio bersihnya tetap terpenuhi.
    const risk = Math.abs(e - st);
    const dist = Math.max(netTargetDistance(e, risk, feePct, profile.netRR), risk * (profile.rewardRisk ?? 0));
    return { entry: e, stopLoss: st, target: roundPrice(long ? e + dist : e - dist, s.market, long ? 'up' : 'down'), far: Math.max(base, toSwing) > MAX_STOP_ATR * (base / profile.riskAtr) };
  };
  const pl = plan(true);
  const ref = { entry: pl.entry, target: pl.target, stopLoss: pl.stopLoss };
  let entry: number | null = null;
  let target: number | null = null;
  let stopLoss: number | null = null;
  if (action !== 'HOLD') {
    const p = action === 'BUY' ? pl : plan(false);
    if (!isAvoid(s.market, action)) {
      const share = costShare(p.entry, p.target, feePct);
      if (share > MAX_COST_SHARE) {
        factors.push({ text: `Ditolak: biaya ±${feePct}% memakan ${Math.round(share * 100)}% dari target ${(((Math.abs(p.target - p.entry)) / p.entry) * 100).toFixed(2)}% (batas ${MAX_COST_SHARE * 100}%)`, pts: 0 });
        action = 'HOLD';
      } else if (p.far) {
        factors.push({ text: `Harga sudah terlalu jauh dari support terdekat (stop lebih dari ${MAX_STOP_ATR}x ATR), tunggu harga mendekat`, pts: 0 });
        action = 'HOLD';
      }
    }
    if (action !== 'HOLD') ({ entry, target, stopLoss } = p);
  }
  const markOf = (pts: number) => (pts === 0 ? 'ℹ️' : action === 'HOLD' ? (pts > 0 ? '▲' : '▼') : pts * dir > 0 ? '✅' : '⚠️');
  const reasonsOut = factors.map((f) => `${markOf(f.pts)} ${f.text}`);

  return {
    action,
    score,
    confidence,
    agreement: Math.round(agreement * 100),
    conflicts,
    price,
    entry,
    target,
    stopLoss,
    ref,
    reasons: reasonsOut,
    indicators: {
      ema9: rPx(s.ema9[i]),
      ema21: rPx(s.ema21[i]),
      rsi: r2(r),
      macdHist: rPx(h),
      vwap: rPx(vw),
      atr: rPx(a),
      dailyEma20: rPx(dE20),
      dailyEma50: rPx(dE50),
      dailyRsi: r2(dRsi),
      news: r2(newsSentiment),
      adx: r2(ax),
      stochK: r2(k),
      cmf: flow?.cmf ?? null,
      mfi: flow?.mfi ?? null,
      res20: rPx(h20),
      sup20: rPx(l20),
    },
    patterns: { daily: dPats.map((p) => p.name), intraday: iPats.map((p) => p.name) },
    flow,
    factorPts,
  };
}

export function analyze(
  intraday: Bar[],
  daily: Bar[],
  market: Market,
  newsSentiment = 0,
  profile: Profile = PROFILES.day,
  extra?: ExtraScore,
  weights?: Weights,
): Signal | null {
  if (intraday.length < 30) return null;
  const s = buildSeries(intraday, daily, market);
  return evaluateAt(s, intraday.length - 1, newsSentiment, profile, extra, weights);
}

// ===================== Backtest =====================

export interface Trade {
  ts: number;
  action: Action;
  entry: number;
  exit: number;
  outcome: 'target' | 'stop' | 'expired';
  pnlPct: number;
}

export interface BacktestResult {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  avgPnlPct: number;
  totalPnlPct: number;
  maxDrawdownPct: number;
  /** Jumlah transaksi yang kena target penuh. */
  targets?: number;
  /** Jumlah yang kena stop dan yang kedaluwarsa (batas waktu habis). */
  stops?: number;
  expired?: number;
  recent: Trade[];
}

/**
 * Simulasi: masuk saat sinyal BUY (dan SELL untuk pasar US), keluar saat target/stop
 * tersentuh atau setelah ~1 hari bursa. Tanpa biaya broker dan slippage, sehingga
 * hasil nyata biasanya lebih buruk. Pasar IDX hanya long (ritel tidak bisa short).
 */
/** Batas batal antrian beli: bila harga sudah naik melewati 1/4 jalan ke target, peluang dianggap lewat. */
export function cancelAbove(sig: Pick<Signal, 'action' | 'entry' | 'target'>): number {
  if (sig.entry === null || sig.target === null) return NaN;
  return sig.entry + (sig.target - sig.entry) * 0.25;
}

import { avgDailyValue, strictChecks, strictPass, type StrictRules } from './strict.ts';
import { filterChecks, filterCtxAt, type EntryFilters } from './filters.ts';

export function backtest(
  intraday: Bar[],
  daily: Bar[],
  market: Market,
  profile: Profile = PROFILES.day,
  feePct = ROUND_TRIP_FEE_PCT[market],
  opts: {
    weights?: Weights; fromTs?: number; toTs?: number; series?: Series; strict?: StrictRules | null;
    /** Simulasi data tertunda: sinyal baru diketahui `delayBars` bar kemudian, lalu dipasang antrian beli (limit) di harga entry. */
    delayBars?: number;
    /** Lama antrian beli berlaku (bar); batal bila tidak terisi atau harga sudah lari di atas batas. */
    fillBars?: number;
    /** Cara keluar: fixed = target/stop tetap; partial = jual 50% di +1R lalu stop ke harga beli; trail = stop mengikuti harga tertinggi. */
    exitMode?: 'fixed' | 'partial' | 'trail';
    /** Bila diisi: catat gerak terbaik tiap transaksi (dalam R) untuk analisa. */
    mfe?: number[];
    /** Catatan per transaksi untuk kalibrasi peluang (skor, kekompakan, hasil). */
    log?: { score: number; agree: number; pnl: number; target: boolean; ts: number }[];
    /** Filter masuk tambahan (tren indeks, jam sesi, di atas harga buka). */
    filters?: EntryFilters | null;
    /** Skor minimal BELI (gerbang live memakai MIN_BUY_SCORE). */
    minScore?: number;
    /** Tahan BELI saat indeks downtrend berat (saklar rezim, tanpa VIX). Butuh `index`. */
    regime?: boolean;
    /** Data harian indeks (IHSG / S&P 500) untuk filter tren indeks. */
    index?: Bar[] | null;
  } = {},
): BacktestResult {
  const s = opts.series ?? buildSeries(intraday, daily, market);
  const maxHold = profile.maxHold[market];
  const idxEma = opts.index ? ema(opts.index.map((b) => b.close), 20) : undefined;
  const idxPre = opts.regime && opts.index ? { e20: ema(opts.index.map((b) => b.close), 20), e50: ema(opts.index.map((b) => b.close), 50) } : null;
  const trades: Trade[] = [];
  let i = 30;
  while (i < intraday.length - 1) {
    if (opts.fromTs && intraday[i].ts < opts.fromTs) { i++; continue; }
    if (opts.toTs && intraday[i].ts >= opts.toTs) break;
    const sig = evaluateAt(s, i, 0, profile, undefined, opts.weights);
    let allowed = sig && (sig.action === 'BUY' || (sig.action === 'SELL' && market === 'US'));
    if (allowed && opts.minScore && Math.abs(sig!.score) < opts.minScore) allowed = false;
    if (allowed && idxPre && sig!.action === 'BUY' && regimeSwitch(market, indexTrendAt(opts.index!, market, intraday[i].ts, idxPre), null).mode === 'WAIT') allowed = false;
    if (allowed && opts.strict) {
      const dv = avgDailyValue(intraday.slice(Math.max(0, i - BARS_PER_DAY[market] * 10), i + 1), BARS_PER_DAY[market]);
      allowed = strictPass(strictChecks(sig!, market, dv, {}, opts.strict));
    }
    if (allowed && opts.filters && sig!.action === 'BUY' && filterChecks(opts.filters, filterCtxAt(intraday, i, market, opts.index ?? null, idxEma)).length) allowed = false;
    if (!sig || !allowed || sig.entry === null || sig.stopLoss === null || sig.target === null) {
      i++;
      continue;
    }
    const long = sig.action === 'BUY';
    let exit = NaN;
    let outcome: Trade['outcome'] = 'expired';
    let start = i; // bar tempat posisi terisi
    let entryPx = sig.entry;
    if (opts.delayBars) {
      // Data terlambat: pesanan baru bisa dipasang setelah delayBars bar, berupa limit di harga entry.
      const cancel = cancelAbove(sig);
      const from = i + opts.delayBars, to = from + (opts.fillBars ?? 2);
      let filled = -1;
      for (let k = from; k < Math.min(to, intraday.length); k++) {
        const b = intraday[k];
        if (long ? b.open > cancel : b.open < cancel) break; // harga sudah lari: batal
        // Antrian di BEI: menyentuh harga belum tentu terisi, jadi syaratnya harga menembus di bawah entry (atau buka di bawahnya).
        if (long ? b.low < sig.entry || b.open <= sig.entry : b.high > sig.entry || b.open >= sig.entry) { filled = k; entryPx = long ? Math.min(sig.entry, b.open) : Math.max(sig.entry, b.open); break; }
      }
      if (filled < 0) { i = from; continue; }
      start = filled - 1; // pemeriksaan stop/target mulai dari bar terisi (konservatif)
    }
    const mode = long ? opts.exitMode ?? 'fixed' : 'fixed';
    const risk = Math.abs(entryPx - sig.stopLoss);
    let stop = sig.stopLoss;
    let banked = 0; // bagian yang sudah dijual (0 atau 0,5) & harganya
    let bankedPx = 0;
    let best = entryPx; // harga terbaik sejak masuk (untuk trailing & MFE)
    let j = start + 1;
    for (; j < intraday.length && j <= start + maxHold; j++) {
      const b = intraday[j];
      // Konservatif: jika stop dan target tersentuh di bar yang sama, anggap stop.
      if (long ? b.low <= stop : b.high >= stop) {
        // Harga bisa membuka langsung di bawah stop (gap antar hari): dijual di harga buka, bukan di harga stop.
        exit = long ? Math.min(stop, b.open) : Math.max(stop, b.open);
        outcome = 'stop';
        break;
      }
      // Di bar tempat antrian terisi, urutan harga dalam bar tidak diketahui: target tidak dihitung (konservatif).
      if (opts.delayBars && j === start + 1) continue;
      best = long ? Math.max(best, b.high) : Math.min(best, b.low);
      if (long ? b.high >= sig.target : b.low <= sig.target) {
        exit = sig.target;
        outcome = 'target';
        break;
      }
      if (mode === 'partial' && !banked && b.high >= entryPx + risk) {
        // Ambil untung 50% di +1R, sisa: stop pindah ke harga beli (tidak bisa rugi lagi selain biaya).
        banked = 0.5; bankedPx = entryPx + risk; stop = entryPx;
      }
      if (mode === 'trail' && best - risk > stop && best >= entryPx + risk) stop = best - risk; // stop mengikuti harga tertinggi
    }
    if (outcome === 'expired') {
      j = Math.min(j, intraday.length - 1);
      exit = intraday[j].close;
    }
    opts.mfe?.push(risk > 0 ? (long ? best - entryPx : entryPx - best) / risk : 0);
    const restPx = exit;
    if (banked) exit = bankedPx * banked + restPx * (1 - banked);
    if (banked && outcome === 'stop') outcome = 'expired'; // sebagian untung, sisanya impas
    const gross = long ? (exit - entryPx) / entryPx : (entryPx - exit) / entryPx;
    trades.push({ ts: intraday[i].ts, action: sig.action, entry: entryPx, exit, outcome, pnlPct: gross * 100 - feePct });
    if (long) opts.log?.push({ score: sig.score, agree: sig.agreement, pnl: gross * 100 - feePct, target: outcome === 'target', ts: intraday[i].ts });
    i = j + 1;
  }
  const wins = trades.filter((t) => t.pnlPct > 0).length;
  let equity = 0;
  let peak = 0;
  let mdd = 0;
  for (const t of trades) {
    equity += t.pnlPct;
    peak = Math.max(peak, equity);
    mdd = Math.max(mdd, peak - equity);
  }
  const total = trades.reduce((a2, t) => a2 + t.pnlPct, 0);
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    trades: trades.length,
    wins,
    losses: trades.length - wins,
    winRate: trades.length ? round((wins / trades.length) * 100) : 0,
    avgPnlPct: trades.length ? round(total / trades.length) : 0,
    totalPnlPct: round(total),
    maxDrawdownPct: round(mdd),
    targets: trades.filter((t) => t.outcome === 'target').length,
    stops: trades.filter((t) => t.outcome === 'stop').length,
    expired: trades.filter((t) => t.outcome === 'expired').length,
    recent: trades.slice(-20).reverse(),
  };
}
