// Mesin belajar JTRADING.
//
// Untuk setiap saham, setiap kelompok faktor (tren, RSI, MACD, candlestick, akumulasi/distribusi,
// berita, konteks pasar, dst.) diuji: seberapa sering arah poinnya benar terhadap pergerakan harga
// ±1 hari bursa berikutnya. Faktor yang sering benar diberi bobot lebih besar (maks 2x), yang sering
// salah dikecilkan (min 0 = diabaikan). Bobot disusutkan ke 1 bila datanya sedikit.
//
// Anti "terlalu pintar di masa lalu" (overfitting): bobot dipelajari dari 60% data awal, lalu diuji
// pada 40% data terakhir yang tidak dilihat saat belajar (walk-forward). Bobot baru HANYA dipakai
// bila hasil uji lebih baik daripada bobot standar. Pelatihan diulang tiap hari dengan data terbaru,
// sehingga bobot mengikuti perubahan perilaku saham.
import type { Bar } from './indicators.ts';
import { backtest, buildSeries, evaluateAt, FACTOR_CATS, PROFILES } from './signal.ts';
import type { FactorCat, Market, Profile, Weights } from './signal.ts';

export interface CatStat {
  cat: FactorCat;
  label: string;
  n: number; // berapa kali faktor ini aktif
  hitRate: number | null; // % arahnya benar
  weight: number;
}

export interface LearnSummary {
  trades: number;
  winRate: number;
  totalPnlPct: number;
}

export interface LearnResult {
  weights: Weights;
  accepted: boolean;
  samples: number;
  cats: CatStat[];
  test: { fromTs: number; toTs: number; base: LearnSummary; learned: LearnSummary };
  note: string;
}

const DAILY_CATS = new Set<FactorCat>(['trend_daily', 'rsi_daily', 'breakout', 'candle_daily', 'flow', 'news', 'context', 'foreign']);

type Sample = { ts: number; pts: Partial<Record<FactorCat, number>>; r: number };

function fit(samples: Sample[]): { weights: Weights; cats: CatStat[] } {
  const weights: Weights = {};
  const cats: CatStat[] = [];
  for (const cat of Object.keys(FACTOR_CATS) as FactorCat[]) {
    let act = samples.filter((x) => (x.pts[cat] ?? 0) !== 0 && x.r !== 0);
    // Faktor harian bernilai sama sepanjang hari: hitung 1 sampel per hari supaya
    // jumlah bukti tidak tergelembung (dan tingkat benar tidak terlihat terlalu bagus).
    if (DAILY_CATS.has(cat)) {
      const seen = new Set<number>();
      act = act.filter((x) => {
        const d = Math.floor(x.ts / 86400);
        if (seen.has(d)) return false;
        seen.add(d);
        return true;
      });
    }
    const n = act.length;
    const hits = act.filter((x) => Math.sign(x.pts[cat]!) === Math.sign(x.r)).length;
    const h = n ? hits / n : 0.5;
    let w = 1;
    if (n >= (DAILY_CATS.has(cat) ? 10 : 20)) {
      const shrink = n / (n + (DAILY_CATS.has(cat) ? 40 : 100));
      w = Math.max(0, Math.min(2, 1 + 8 * (h - 0.5) * shrink));
      w = Math.round(w * 20) / 20;
    }
    if (w !== 1) weights[cat] = w;
    cats.push({ cat, label: FACTOR_CATS[cat], n, hitRate: n ? Math.round(h * 1000) / 10 : null, weight: w });
  }
  return { weights, cats };
}

const sum = (b: { trades: number; winRate: number; totalPnlPct: number }): LearnSummary => ({ trades: b.trades, winRate: b.winRate, totalPnlPct: b.totalPnlPct });

export function learnWeights(intraday: Bar[], daily: Bar[], market: Market, profile: Profile = PROFILES.day): LearnResult | null {
  const n = intraday.length;
  const H = profile.maxHold[market];
  if (n < 300) return null;
  const s = buildSeries(intraday, daily, market);
  const samples: Sample[] = [];
  for (let i = 30; i < n - H; i += 2) {
    const ev = evaluateAt(s, i, 0, profile);
    if (!ev) continue;
    samples.push({ ts: intraday[i].ts, pts: ev.factorPts, r: intraday[i + H].close / intraday[i].close - 1 });
  }
  if (samples.length < 100) return null;
  const cut = samples[Math.floor(samples.length * 0.6)].ts;
  const train = fit(samples.filter((x) => x.ts < cut));
  const base = backtest(intraday, daily, market, profile, undefined, { series: s, fromTs: cut });
  const learned = backtest(intraday, daily, market, profile, undefined, { series: s, fromTs: cut, weights: train.weights });
  const better = learned.totalPnlPct > base.totalPnlPct + 0.1 && (learned.trades >= 3 || base.totalPnlPct < 0);
  const final = fit(samples);
  return {
    weights: better ? final.weights : {},
    accepted: better,
    samples: samples.length,
    cats: final.cats,
    test: { fromTs: cut, toTs: intraday[n - 1].ts, base: sum(base), learned: sum(learned) },
    note: better
      ? 'Bobot hasil belajar lebih baik pada data uji yang tidak dilihat saat belajar, jadi dipakai.'
      : 'Bobot hasil belajar TIDAK lebih baik pada data uji, jadi tetap memakai bobot standar.',
  };
}
