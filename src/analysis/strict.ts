// Mode Ketat: hanya izinkan BELI saat semua syarat yang secara historis paling sering menang terpenuhi.
// Selain itu jawabannya TUNGGU. Tujuannya mengurangi kekalahan, bukan menjamin menang (100% tidak mungkin).
import type { Bar } from './indicators.ts';
import { MAX_COST_SHARE, MIN_BUY_SCORE } from './orders.ts';
import { ROUND_TRIP_FEE_PCT, type Market, type Signal } from './signal.ts';

export interface StrictRules {
  minScore: number; // skor minimal (biasa: 35)
  minAgreement: number; // % faktor yang searah (biasa: 65)
  maxConflicts: number;
  needDailyUptrend: boolean; // tren harian harus naik (beli searah tren besar)
  noDistribution: boolean; // tidak ada tanda distribusi (jual besar)
  maxRsi: number; // hindari beli saat sudah terlalu panas
  minRewardFee: number; // potensi untung minimal N x biaya transaksi
  minDailyValue: Record<Market, number>; // likuiditas: nilai transaksi rata-rata per hari
}

export const STRICT: StrictRules = {
  minScore: MIN_BUY_SCORE,
  minAgreement: 75,
  maxConflicts: 1,
  needDailyUptrend: true,
  noDistribution: true,
  maxRsi: 70,
  minRewardFee: 1 / MAX_COST_SHARE, // biaya maksimal 20% dari target
  minDailyValue: { IDX: 5e9, US: 5e7, CRYPTO: 5e7 }, // Rp 5 miliar / US$ 50 juta per hari
};

export interface StrictCheck { label: string; ok: boolean; detail: string }

/** Nilai transaksi rata-rata per hari dari bar intraday terakhir (harga x volume). */
export function avgDailyValue(bars: Bar[], barsPerDay: number): number {
  const n = Math.min(bars.length, barsPerDay * 10);
  if (!n) return 0;
  let v = 0;
  for (let i = bars.length - n; i < bars.length; i++) v += bars[i].close * bars[i].volume;
  return (v / n) * barsPerDay;
}

export interface StrictLive {
  eventRisk?: 'rendah' | 'sedang' | 'tinggi' | null;
  backtestPnlPct?: number | null; // hasil uji historis saham ini (walk-forward) dengan Mode Ketat
  backtestTrades?: number | null;
  dataDelayMin?: number | null; // keterlambatan data nyata (menit) saat bursa buka
  liveRecord?: { n: number; wins: number; pnl: number } | null; // rekam jejak sinyal live saham ini
  regime?: 'krisis' | 'volatil' | 'turun' | 'normal' | null; // kondisi pasar (indeks vs MA200, VIX, peristiwa)
  maxDelayMin?: number; // batas keterlambatan yang masih boleh (default 20)
  /** Hasil uji terbaru mesin untuk seluruh pasar ini (±70 saham, data baru, setelah biaya). */
  marketTest?: { trades: number; winRate: number; pnl: number; exp: number | null } | null;
}

/** Cek satu sinyal terhadap aturan Mode Ketat. */
export function strictChecks(sig: Signal, market: Market, dailyValue: number | null, live: StrictLive = {}, R: StrictRules = STRICT): StrictCheck[] {
  const fee = ROUND_TRIP_FEE_PCT[market];
  const reward = sig.entry && sig.target ? ((sig.target - sig.entry) / sig.entry) * 100 : 0;
  const rsi = sig.indicators.rsi ?? 50;
  const out: StrictCheck[] = [
    { label: 'Sinyal BELI', ok: sig.action === 'BUY', detail: sig.action === 'BUY' ? 'ada sinyal beli' : 'tidak ada sinyal beli' },
    { label: 'Skor kuat', ok: sig.score >= R.minScore, detail: `skor ${sig.score} (min ${R.minScore})` },
    { label: 'Faktor kompak', ok: sig.agreement >= R.minAgreement && sig.conflicts.length <= R.maxConflicts, detail: `${sig.agreement}% searah, ${sig.conflicts.length} faktor berlawanan` },
  ];
  if (R.needDailyUptrend) out.push({ label: 'Tren harian naik', ok: (sig.factorPts.trend_daily ?? 0) > 0, detail: (sig.factorPts.trend_daily ?? 0) > 0 ? 'searah tren besar' : 'tren harian belum naik' });
  if (R.noDistribution) out.push({ label: 'Tidak ada distribusi', ok: (sig.factorPts.flow ?? 0) >= 0 && (sig.factorPts.foreign ?? 0) >= 0, detail: (sig.factorPts.flow ?? 0) < 0 ? 'ada tanda jual besar' : (sig.factorPts.foreign ?? 0) < 0 ? 'asing sedang jual' : 'aman' });
  out.push({ label: 'Belum terlalu panas', ok: rsi <= R.maxRsi, detail: `RSI ${Math.round(rsi)} (maks ${R.maxRsi})` });
  out.push({ label: 'Untung jauh di atas biaya', ok: reward >= R.minRewardFee * fee, detail: `potensi ${reward.toFixed(2)}% vs biaya ${fee}%` });
  if (dailyValue !== null) out.push({ label: 'Cukup likuid', ok: dailyValue >= R.minDailyValue[market], detail: `transaksi ±${market === 'IDX' ? 'Rp ' + (dailyValue / 1e9).toFixed(1) + ' M' : 'US$ ' + (dailyValue / 1e6).toFixed(0) + ' jt'}/hari` });
  if (live.eventRisk !== undefined) out.push({ label: 'Tidak ada isu besar', ok: live.eventRisk !== 'tinggi', detail: live.eventRisk ? `risiko peristiwa ${live.eventRisk}` : 'tidak terdeteksi' });
  if (live.dataDelayMin !== undefined && live.dataDelayMin !== null) {
    const max = live.maxDelayMin ?? 20;
    out.push({ label: 'Data cukup segar', ok: live.dataDelayMin <= max, detail: `data terlambat ±${Math.round(live.dataDelayMin)} menit (maks ${max})` });
  }
  if (live.regime) {
    const bad = live.regime === 'turun' || live.regime === 'krisis';
    out.push({ label: 'Pasar tidak sedang turun', ok: !bad, detail: bad ? `indeks pasar sedang ${live.regime === 'krisis' ? 'krisis/panik' : 'tren turun (di bawah MA200)'}: sinyal beli paling sering gagal di kondisi ini` : `kondisi pasar ${live.regime}` });
  }
  const lr = live.liveRecord;
  if (lr && lr.n >= 5) {
    const wr = Math.round((lr.wins / lr.n) * 100);
    out.push({ label: 'Rekam jejak live', ok: !(lr.pnl < 0 && wr < 40), detail: `${lr.n} sinyal live: berhasil ${wr}%, gagal ${100 - wr}%, total ${lr.pnl > 0 ? '+' : ''}${lr.pnl.toFixed(1)}%` });
  }
  const mt = live.marketTest;
  if (mt && mt.trades >= 100 && mt.exp !== null)
    out.push({ label: 'Strategi untung di pasar ini', ok: mt.exp > 0, detail: `uji terbaru ${mt.trades} transaksi di pasar ini: menang ${mt.winRate}%, rata-rata ${mt.exp > 0 ? '+' : ''}${mt.exp}% per transaksi setelah biaya` });
  if (live.backtestPnlPct !== undefined && live.backtestPnlPct !== null)
    out.push({ label: 'Terbukti di saham ini', ok: live.backtestPnlPct > 0 && (live.backtestTrades ?? 0) >= 3, detail: `uji Mode Ketat dengan data tertunda ${live.backtestTrades ?? 0} transaksi, ${live.backtestPnlPct > 0 ? '+' : ''}${live.backtestPnlPct.toFixed(1)}%` });
  return out;
}

export const strictPass = (checks: StrictCheck[]) => checks.every((c) => c.ok);

/** Ukuran posisi: risiko per transaksi = riskPct dari modal. IDX dibulatkan ke lot (100 lembar). */
export function positionSize(capital: number, entry: number, stop: number, market: Market, riskPct = 1) {
  if (!(capital > 0) || !(entry > stop)) return null;
  const perShare = entry - stop + (entry * ROUND_TRIP_FEE_PCT[market]) / 100; // rugi per lembar termasuk biaya beli+jual
  const riskMoney = (capital * riskPct) / 100;
  // Kripto bisa dibeli pecahan (mis. 0,0012 BTC).
  const fl = (x: number) => (market === 'CRYPTO' ? Math.floor(x * 1e6) / 1e6 : Math.floor(x));
  let shares = fl(riskMoney / perShare);
  shares = Math.min(shares, fl(capital / entry));
  if (market === 'IDX') shares = Math.floor(shares / 100) * 100;
  return { shares, lots: market === 'IDX' ? shares / 100 : null, cost: shares * entry, maxLoss: shares * perShare, riskMoney };
}
