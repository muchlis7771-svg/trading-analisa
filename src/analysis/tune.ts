// Penyetelan otomatis aturan Mode Ketat: coba banyak kombinasi syarat pada data lama (60%),
// pilih yang rata-rata untung per transaksinya terbaik, lalu uji pada data baru (40%) yang tidak dilihat.
// Dipakai hanya bila di data baru lebih baik dari aturan standar. Semua uji memakai data tertunda + antrian beli.
import type { Bar } from './indicators.ts';
import { backtest, buildSeries, type Market, type Profile, type Series, type Weights } from './signal.ts';
import { STRICT, type StrictRules } from './strict.ts';

export interface TuneInput { bars: Bar[]; daily: Bar[]; weights?: Weights; series?: Series }
export interface TuneStat { trades: number; wins: number; pnl: number; exp: number | null }
export interface TuneResult {
  rules: StrictRules; // aturan terpilih (atau standar bila tidak lebih baik)
  accepted: boolean;
  tried: number;
  train: { chosen: TuneStat; standard: TuneStat };
  test: { chosen: TuneStat; standard: TuneStat };
}

export function grid(): StrictRules[] {
  const out: StrictRules[] = [];
  for (const minScore of [45, 55, 65])
    for (const minAgreement of [70, 80])
      for (const needDailyUptrend of [true, false])
        for (const maxRsi of [65, 72])
          for (const minRewardFee of [2, 3, 4])
            out.push({ ...STRICT, minScore, minAgreement, needDailyUptrend, maxRsi, minRewardFee });
  // Versi longgar: hanya syarat keamanan (biaya, likuiditas, data segar, isu besar, rekam jejak) tanpa saringan sinyal.
  // Dipakai bila terbukti lebih untung daripada saringan ketat (mis. saringan ketat malah memilih saham yang sudah di puncak).
  for (const minScore of [35, 45])
    for (const maxRsi of [80, 100])
      out.push({ ...STRICT, minScore, minAgreement: 65, maxConflicts: 3, needDailyUptrend: false, noDistribution: false, maxRsi, minRewardFee: 2 });
  return out;
}

function run(items: TuneInput[], market: Market, profile: Profile, rules: StrictRules, delay: { delayBars: number; fillBars: number }, part: 'train' | 'test'): TuneStat {
  let trades = 0, wins = 0, pnl = 0;
  for (const it of items) {
    if (it.bars.length < 100) continue;
    const cut = it.bars[Math.floor(it.bars.length * 0.6)].ts;
    const r = backtest(it.bars, it.daily, market, profile, undefined, { series: it.series, weights: it.weights, strict: rules, ...delay, ...(part === 'train' ? { toTs: cut } : { fromTs: cut }) });
    trades += r.trades; wins += r.wins; pnl += r.totalPnlPct;
  }
  return { trades, wins, pnl: Math.round(pnl * 100) / 100, exp: trades ? Math.round((pnl / trades) * 1000) / 1000 : null };
}

/** minTrain: jumlah transaksi minimal di data latih agar hasil tidak kebetulan. */
export function tuneStrict(items: TuneInput[], market: Market, profile: Profile, delay: { delayBars: number; fillBars: number }, minTrain = 15): TuneResult {
  for (const it of items) it.series ??= buildSeries(it.bars, it.daily, market);
  const cands = grid();
  const stdTrain = run(items, market, profile, STRICT, delay, 'train');
  let best = STRICT, bestTrain = stdTrain;
  for (const c of cands) {
    const r = run(items, market, profile, c, delay, 'train');
    if (r.trades < minTrain || r.exp === null) continue;
    if (bestTrain.exp === null || bestTrain.trades < minTrain || r.exp > bestTrain.exp) { best = c; bestTrain = r; }
  }
  const stdTest = run(items, market, profile, STRICT, delay, 'test');
  const bestTest = run(items, market, profile, best, delay, 'test');
  // Dipakai bila di data baru: cukup transaksi dan rata-rata per transaksi lebih baik (atau standar tidak bertransaksi sama sekali tapi ini untung).
  const accepted = best !== STRICT && bestTest.trades >= 5 && bestTest.exp !== null &&
    (stdTest.exp === null ? bestTest.exp > 0 : bestTest.exp > stdTest.exp + 0.05 && bestTest.pnl >= stdTest.pnl);
  return { rules: accepted ? best : STRICT, accepted, tried: cands.length, train: { chosen: bestTrain, standard: stdTrain }, test: { chosen: bestTest, standard: stdTest } };
}
