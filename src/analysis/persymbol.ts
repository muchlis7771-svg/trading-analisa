// Pencarian algoritma per saham/koin: tiap aset diperiksa sifatnya (saham trader/volatil, tren, tenang),
// lalu beberapa metode × cara keluar diuji KHUSUS di aset itu. Pilihan dibuat hanya dari data latih (60%),
// lalu diuji SEKALI di data baru (40%). Dipakai live hanya bila tetap untung setelah biaya di data uji.
import { ema } from './indicators.ts';
import type { Bar } from './indicators.ts';
import { fires, METHOD_IDS, METHOD_NAMES, series, stat, testRule, type MethodId, type Stat } from './methods.ts';
import type { Market } from './signal.ts';

export const EXITS = [{ k: 1, rr: 1 }, { k: 1.5, rr: 1.5 }, { k: 1.5, rr: 2 }, { k: 2, rr: 1 }];

export interface Character { label: string; autocorr: number; dailyVol: number; trendShare: number; note: string }

/** Sifat aset: memantul (mean-revert) atau lanjut (tren), seberapa liar, dan seberapa sering dalam tren naik. */
export function character(bars: Bar[], daily: Bar[]): Character {
  const r: number[] = [];
  for (let i = 1; i < bars.length; i++) if (bars[i - 1].close > 0) r.push(Math.log(bars[i].close / bars[i - 1].close));
  const m = r.reduce((a, b) => a + b, 0) / (r.length || 1);
  let num = 0, den = 0;
  for (let i = 0; i < r.length; i++) { den += (r[i] - m) ** 2; if (i) num += (r[i] - m) * (r[i - 1] - m); }
  const ac = den ? num / den : 0;
  const d = daily.slice(-250);
  const dr = d.slice(1).map((b, i) => Math.abs(b.close / d[i].close - 1) * 100);
  const vol = dr.length ? dr.reduce((a, b) => a + b, 0) / dr.length : 0;
  const e50 = ema(d.map((b) => b.close), 50);
  const valid = d.map((b, i) => (i >= 50 && Number.isFinite(e50[i]) ? (b.close > e50[i] ? 1 : 0) : -1)).filter((x) => x >= 0);
  const ts = valid.length ? valid.reduce((a: number, b) => a + b, 0) / valid.length : 0.5;
  const wild = vol >= 2.5, revert = ac < -0.05, trend = ac > 0.05;
  const label = wild && revert ? 'Saham trader: liar & suka memantul' : wild ? 'Saham trader: liar' : revert ? 'Cenderung memantul (balik arah)' : trend ? 'Cenderung melanjutkan arah (tren)' : vol < 1.2 ? 'Tenang (gerak kecil)' : 'Campuran';
  const note = revert ? 'Setelah naik/turun tajam sering berbalik: metode pantulan biasanya lebih cocok daripada mengejar harga.' : trend ? 'Gerak cenderung berlanjut: metode breakout/momentum biasanya lebih cocok.' : wild ? 'Gerak besar: stop perlu lebih lebar, risiko per transaksi lebih kecil.' : 'Tidak ada sifat yang menonjol.';
  return { label, autocorr: Math.round(ac * 1000) / 1000, dailyVol: Math.round(vol * 100) / 100, trendShare: Math.round(ts * 100), note };
}

export interface SymbolSearch { character: Character; tried: number; best: { id: MethodId; name: string; k: number; rr: number; train: Stat; test: Stat } | null; accepted: boolean; why: string }

export function searchSymbol(bars: Bar[], daily: Bar[], market: Market): SymbolSearch {
  const ch = character(bars, daily);
  if (bars.length < 300) return { character: ch, tried: 0, best: null, accepted: false, why: 'data 15 menit belum cukup' };
  const cut = bars[Math.floor(bars.length * 0.6)].ts;
  const s = series(bars);
  let best: SymbolSearch['best'] = null, tried = 0;
  for (const id of METHOD_IDS)
    for (const ex of EXITS) {
      tried++;
      const t = testRule(bars, market, (i) => fires(id, bars, s, i), { k: ex.k, rr: ex.rr });
      const train = stat(t.filter((x) => x.ts < cut)), test = stat(t.filter((x) => x.ts >= cut));
      if (train.trades >= 8 && train.exp > 0 && (!best || train.exp > best.train.exp)) best = { id, name: METHOD_NAMES[id], k: ex.k, rr: ex.rr, train, test };
    }
  if (!best) return { character: ch, tried, best: null, accepted: false, why: 'tidak ada metode yang untung di data latih' };
  const accepted = best.test.trades >= 6 && best.test.exp > 0 && best.test.winRate >= 40;
  return { character: ch, tried, best, accepted, why: accepted ? 'untung di data latih DAN data uji baru' : best.test.trades < 6 ? 'di data uji transaksinya terlalu sedikit' : 'untung di data latih tapi rugi di data uji (kemungkinan kebetulan)' };
}
