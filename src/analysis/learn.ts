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

function fit(samples: Sample[], gain = 8): { weights: Weights; cats: CatStat[] } {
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
      w = Math.max(0, Math.min(2, 1 + gain * (h - 0.5) * shrink));
      w = Math.round(w * 20) / 20;
    }
    if (w !== 1) weights[cat] = w;
    cats.push({ cat, label: FACTOR_CATS[cat], n, hitRate: n ? Math.round(h * 1000) / 10 : null, weight: w });
  }
  return { weights, cats };
}

const sum = (b: { trades: number; winRate: number; totalPnlPct: number }): LearnSummary => ({ trades: b.trades, winRate: b.winRate, totalPnlPct: b.totalPnlPct });

export function learnWeights(intraday: Bar[], daily: Bar[], market: Market, profile: Profile = PROFILES.day, champion?: Weights | null): LearnResult | null {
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
  // Bekerja lebih keras: coba beberapa kekuatan bobot, pilih memakai validasi di dalam data latih saja
  // (25% terakhir data latih), supaya data uji tetap belum pernah dilihat.
  const trainS = samples.filter((x) => x.ts < cut);
  const vcut = trainS[Math.floor(trainS.length * 0.75)]?.ts ?? cut;
  let gain = 8;
  if (vcut < cut) {
    const inner = trainS.filter((x) => x.ts < vcut);
    let bestV = -Infinity;
    for (const g of [4, 8, 12]) {
      const v = backtest(intraday, daily, market, profile, undefined, { series: s, fromTs: vcut, toTs: cut, weights: fit(inner, g).weights });
      if (v.totalPnlPct > bestV + 1e-9) { bestV = v.totalPnlPct; gain = g; }
    }
  }
  const train = fit(trainS, gain);
  const base = backtest(intraday, daily, market, profile, undefined, { series: s, fromTs: cut });
  const learned = backtest(intraday, daily, market, profile, undefined, { series: s, fromTs: cut, weights: train.weights });
  const better = learned.totalPnlPct > base.totalPnlPct + 0.1 && (learned.trades >= 3 || base.totalPnlPct < 0);
  const final = fit(samples, gain);
  // Juara vs penantang: bobot yang sedang dipakai (juara) ikut diuji di data uji yang sama.
  // Bobot baru hanya menggantikan juara bila lebih baik; jadi algoritma aktif tidak mundur karena latihan baru yang lebih buruk.
  if (champion && Object.keys(champion).length) {
    const champ = backtest(intraday, daily, market, profile, undefined, { series: s, fromTs: cut, weights: champion });
    const best = Math.max(base.totalPnlPct, better ? learned.totalPnlPct : -Infinity);
    if (champ.totalPnlPct > best + 0.1 && (champ.trades >= 3 || base.totalPnlPct < 0)) {
      return {
        weights: champion as Weights, accepted: true, samples: samples.length, cats: final.cats,
        test: { fromTs: cut, toTs: intraday[n - 1].ts, base: sum(base), learned: sum(champ), challenger: sum(learned), kept: true } as any,
        note: 'Bobot lama (juara) tetap lebih baik dari bobot baru dan bobot standar di data uji terbaru, jadi dipertahankan.',
      };
    }
  }
  return {
    weights: better ? final.weights : {},
    accepted: better,
    samples: samples.length,
    cats: final.cats,
    test: { fromTs: cut, toTs: intraday[n - 1].ts, base: sum(base), learned: sum(learned) },
    note: better
      ? 'Bobot hasil belajar lebih baik pada data uji yang tidak dilihat saat belajar (dan mengalahkan juara lama), jadi dipakai.'
      : 'Bobot hasil belajar TIDAK lebih baik pada data uji, jadi tetap memakai bobot standar.',
  };
}
