// Kalender bursa: akhir pekan, hari libur resmi, dan jam perdagangan.
// Sumber: Kalender Libur Bursa BEI 2026 (Peng-00171/BEI.POP/09-2025) & 2027 (Peng-00169/BEI.POP/09-2026),
// dan kalender libur NYSE 2026–2027. Perbarui daftar ini tiap tahun (BEI mengumumkan ±September).
import type { Market } from './signal.ts';

export const HOLIDAYS: Record<Market, Set<string>> = {
  IDX: new Set([
    '2026-01-01', '2026-01-16', '2026-02-16', '2026-02-17', '2026-03-18', '2026-03-19', '2026-03-20', '2026-03-23', '2026-03-24',
    '2026-04-03', '2026-05-01', '2026-05-14', '2026-05-15', '2026-05-27', '2026-05-28', '2026-06-01', '2026-06-16', '2026-08-17',
    '2026-08-25', '2026-12-24', '2026-12-25', '2026-12-31',
    '2027-01-01', '2027-01-05', '2027-02-05', '2027-03-08', '2027-03-09', '2027-03-10', '2027-03-11', '2027-03-12', '2027-03-15',
    '2027-03-25', '2027-03-26', '2027-05-06', '2027-05-17', '2027-05-18', '2027-05-19', '2027-05-20', '2027-06-01', '2027-08-17',
    '2027-12-24', '2027-12-31',
  ]),
  US: new Set([
    '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
    '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  ]),
  CRYPTO: new Set(), // pasar kripto buka 24 jam setiap hari
};
export const CALENDAR_UNTIL = '2027-12-31';

const usOffsetCache = new Map<number, number>();
/** Selisih jam waktu bursa terhadap UTC (IDX tetap +7 / WIB, AS mengikuti musim panas/dingin New York). */
export function exchangeOffset(market: Market, ts: number): number {
  if (market === 'IDX') return 7;
  if (market === 'CRYPTO') return 0;
  const hour = Math.floor(ts / 3600);
  const hit = usOffsetCache.get(hour);
  if (hit !== undefined) return hit;
  let off = -5;
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })
      .formatToParts(new Date(ts * 1000))
      .find((p) => p.type === 'timeZoneName')?.value;
    const m = part?.match(/GMT([+-]\d+)/);
    if (m) off = Number(m[1]);
  } catch { /* pakai -5 */ }
  if (usOffsetCache.size > 5000) usOffsetCache.clear();
  usOffsetCache.set(hour, off);
  return off;
}

/** Tanggal & menit lokal bursa untuk sebuah waktu (detik unix). */
export function exchangeLocal(market: Market, ts: number) {
  const d = new Date((ts + exchangeOffset(market, ts) * 3600) * 1000);
  return { ymd: d.toISOString().slice(0, 10), dow: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

export function isTradingDay(market: Market, ymd: string): boolean {
  if (market === 'CRYPTO') return true;
  const dow = new Date(ymd + 'T12:00:00Z').getUTCDay();
  return dow !== 0 && dow !== 6 && !HOLIDAYS[market].has(ymd);
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(ymd + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export function nextTradingDay(market: Market, ymd: string): string {
  let d = addDays(ymd, 1);
  for (let i = 0; i < 20 && !isTradingDay(market, d); i++) d = addDays(d, 1);
  return d;
}
export function prevTradingDay(market: Market, ymd: string): string {
  let d = addDays(ymd, -1);
  for (let i = 0; i < 20 && !isTradingDay(market, d); i++) d = addDays(d, -1);
  return d;
}

/** Sesi perdagangan (menit sejak 00:00 waktu bursa). IDX Jumat istirahat lebih panjang. */
export function sessions(market: Market, dow: number): [number, number][] {
  if (market === 'CRYPTO') return [[0, 1440]];
  if (market === 'US') return [[570, 960]];
  return dow === 5 ? [[540, 690], [840, 960]] : [[540, 720], [810, 960]];
}

export type MarketPhase = 'buka' | 'istirahat' | 'sebelum buka' | 'sudah tutup' | 'akhir pekan' | 'libur bursa';

export interface MarketStatus {
  market: Market;
  open: boolean;
  phase: MarketPhase;
  today: string; // tanggal hari ini di zona bursa
  lastSession: string; // tanggal sesi terakhir yang sudah/sedang berjalan
  nextSession: string; // tanggal sesi berikutnya yang belum dimulai
  nextOpenTs: number; // waktu buka berikutnya (detik unix)
}

export function marketStatus(market: Market, nowTs = Math.floor(Date.now() / 1000)): MarketStatus {
  const { ymd, dow, min } = exchangeLocal(market, nowTs);
  const trading = isTradingDay(market, ymd);
  const ses = sessions(market, dow);
  let phase: MarketPhase;
  if (!trading) phase = dow === 0 || dow === 6 ? 'akhir pekan' : 'libur bursa';
  else if (min < ses[0][0]) phase = 'sebelum buka';
  else if (min >= ses[ses.length - 1][1]) phase = 'sudah tutup';
  else phase = ses.some(([a, b]) => min >= a && min < b) ? 'buka' : 'istirahat';
  const startedToday = trading && phase !== 'sebelum buka';
  const lastSession = startedToday ? ymd : prevTradingDay(market, ymd);
  const nextSession = trading && phase === 'sebelum buka' ? ymd : nextTradingDay(market, ymd);
  const openMin = sessions(market, new Date(nextSession + 'T12:00:00Z').getUTCDay())[0][0];
  // waktu buka berikutnya dalam UTC: tanggal lokal + menit buka - offset
  const approx = Date.parse(nextSession + 'T00:00:00Z') / 1000 + openMin * 60;
  const nextOpenTs = approx - exchangeOffset(market, approx) * 3600;
  return { market, open: phase === 'buka' || phase === 'istirahat', phase, today: ymd, lastSession, nextSession, nextOpenTs };
}

const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
/** "Jumat, 4 Des 2026" */
export function dateLabel(ymd: string): string {
  const d = new Date(ymd + 'T12:00:00Z');
  return `${HARI[d.getUTCDay()]}, ${d.getUTCDate()} ${BULAN[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
