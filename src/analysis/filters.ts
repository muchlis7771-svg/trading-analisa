/**
 * Filter masuk tambahan yang diuji mesin (CI) di ±70 saham dengan data tertunda.
 * Hanya dipakai live bila terbukti lebih baik di data uji yang tidak dilihat saat memilih.
 */
import type { Bar } from './indicators.ts';
import { ema } from './indicators.ts';
import { exchangeLocal, sessions } from './calendar.ts';
import type { Market } from './signal.ts';

export interface EntryFilters {
  indexTrend?: boolean; // IHSG / S&P 500 ditutup di atas EMA20 harian (hari sebelumnya)
  skipOpenMin?: number; // jangan beli N menit pertama sesi
  skipCloseMin?: number; // jangan beli N menit terakhir sesi
  aboveDayOpen?: boolean; // harga saham di atas harga pembukaan hari ini
}

export interface FilterCtx {
  indexUp: boolean | null;
  minFromOpen: number;
  minToClose: number;
  aboveDayOpen: boolean | null;
}

export function filterChecks(f: EntryFilters | null | undefined, c: FilterCtx): string[] {
  const fail: string[] = [];
  if (!f) return fail;
  if (f.indexTrend && c.indexUp === false) fail.push('Indeks pasar di bawah rata-rata 20 hari (tren turun)');
  if (f.skipOpenMin && c.minFromOpen < f.skipOpenMin) fail.push(`${f.skipOpenMin} menit pertama sesi: harga masih liar`);
  if (f.skipCloseMin && c.minToClose < f.skipCloseMin) fail.push(`${f.skipCloseMin} menit terakhir sesi: waktu terlalu sempit`);
  if (f.aboveDayOpen && c.aboveDayOpen === false) fail.push('Harga di bawah pembukaan hari ini');
  return fail;
}

/** Indeks naik? Penutupan hari bursa sebelumnya di atas EMA20 (tanpa melihat hari ini). */
export function indexUpAt(index: Bar[], market: Market, ts: number, emaArr?: number[]): boolean | null {
  const today = exchangeLocal(market, ts).ymd;
  const e = emaArr ?? ema(index.map((b) => b.close), 20);
  for (let k = index.length - 1; k >= 0; k--) {
    if (exchangeLocal(market, index[k].ts + 3 * 3600).ymd >= today) continue;
    return k >= 20 && Number.isFinite(e[k]) ? index[k].close > e[k] : null;
  }
  return null;
}

/** Konteks filter di bar ke-i data intraday. */
export function filterCtxAt(bars: Bar[], i: number, market: Market, index: Bar[] | null, emaArr?: number[]): FilterCtx {
  const { ymd, dow, min } = exchangeLocal(market, bars[i].ts);
  const ses = sessions(market, dow);
  let k = i;
  while (k > 0 && exchangeLocal(market, bars[k - 1].ts).ymd === ymd) k--;
  return {
    indexUp: index && index.length ? indexUpAt(index, market, bars[i].ts, emaArr) : null,
    minFromOpen: min - ses[0][0],
    minToClose: ses[ses.length - 1][1] - min,
    aboveDayOpen: bars[i].close > bars[k].open,
  };
}

/** Kandidat yang dicoba mesin. */
export function filterGrid(): EntryFilters[] {
  const out: EntryFilters[] = [];
  for (const indexTrend of [false, true]) for (const skipOpenMin of [0, 30]) for (const skipCloseMin of [0, 60]) for (const aboveDayOpen of [false, true])
    out.push({ indexTrend, skipOpenMin, skipCloseMin, aboveDayOpen });
  return out;
}
