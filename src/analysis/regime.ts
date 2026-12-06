// Lapisan peristiwa & kondisi pasar (regime).
// 1) Kalender sejarah peristiwa besar (krisis, pemilu Indonesia & AS, perang, kerusuhan, kebijakan)
//    dipakai untuk menandai riwayat harga, sehingga mesin belajar bisa melihat bagaimana
//    pola saham berubah di kondisi tersebut.
// 2) Deteksi isu besar LIVE dari judul berita (kata kunci), karena peristiwa baru belum ada di kalender.
// Daftar dikurasi manual; tambahkan peristiwa baru di sini bila perlu.
import type { Market } from './signal.ts';

export type EventKind = 'krisis' | 'geopolitik' | 'politik' | 'kebijakan' | 'pemilu_id' | 'pemilu_us';
export interface MarketEvent {
  start: string;
  end: string;
  name: string;
  kind: EventKind;
  markets: Market[];
}

const BOTH: Market[] = ['IDX', 'US'];
const win = (day: string, before: number, after: number) => {
  const t = Date.parse(day + 'T00:00:00Z');
  return { start: new Date(t - before * 86400000).toISOString().slice(0, 10), end: new Date(t + after * 86400000).toISOString().slice(0, 10) };
};
const pemiluId = (day: string, name: string): MarketEvent => ({ ...win(day, 30, 14), name, kind: 'pemilu_id', markets: BOTH });
const pemiluUs = (day: string, name: string): MarketEvent => ({ ...win(day, 30, 14), name, kind: 'pemilu_us', markets: BOTH });

export const EVENTS: MarketEvent[] = [
  { start: '2008-09-15', end: '2009-03-31', name: 'Krisis keuangan global (Lehman Brothers)', kind: 'krisis', markets: BOTH },
  { start: '2011-08-01', end: '2011-10-31', name: 'Krisis utang AS & Eropa', kind: 'krisis', markets: BOTH },
  { start: '2013-05-22', end: '2013-09-30', name: 'Taper tantrum (rupiah anjlok)', kind: 'kebijakan', markets: BOTH },
  { start: '2015-08-11', end: '2015-09-30', name: 'Devaluasi yuan China', kind: 'krisis', markets: BOTH },
  { start: '2016-06-23', end: '2016-07-08', name: 'Brexit', kind: 'geopolitik', markets: BOTH },
  { start: '2016-11-04', end: '2016-12-02', name: 'Aksi 411 & 212 Jakarta', kind: 'politik', markets: ['IDX'] },
  { start: '2018-03-22', end: '2018-12-31', name: 'Perang dagang AS–China', kind: 'geopolitik', markets: BOTH },
  { start: '2019-05-21', end: '2019-05-28', name: 'Kerusuhan 21–22 Mei 2019', kind: 'politik', markets: ['IDX'] },
  { start: '2020-02-20', end: '2020-04-30', name: 'Krisis COVID-19', kind: 'krisis', markets: BOTH },
  { start: '2022-02-24', end: '2022-04-30', name: 'Invasi Rusia ke Ukraina', kind: 'geopolitik', markets: BOTH },
  { start: '2022-03-16', end: '2023-07-26', name: 'Kenaikan suku bunga agresif The Fed', kind: 'kebijakan', markets: BOTH },
  { start: '2023-03-10', end: '2023-03-31', name: 'Krisis bank AS (SVB)', kind: 'krisis', markets: BOTH },
  { start: '2024-08-01', end: '2024-08-12', name: 'Gejolak carry trade yen', kind: 'krisis', markets: BOTH },
  { start: '2025-03-10', end: '2025-03-28', name: 'IHSG anjlok & trading halt Maret 2025', kind: 'krisis', markets: ['IDX'] },
  { start: '2025-04-02', end: '2025-04-30', name: 'Tarif impor besar-besaran AS', kind: 'geopolitik', markets: BOTH },
  { start: '2025-08-25', end: '2025-09-12', name: 'Demonstrasi & kerusuhan Agustus 2025', kind: 'politik', markets: ['IDX'] },
  pemiluId('2004-07-05', 'Pilpres Indonesia 2004'),
  pemiluId('2009-07-08', 'Pilpres Indonesia 2009'),
  pemiluId('2014-07-09', 'Pilpres Indonesia 2014'),
  pemiluId('2019-04-17', 'Pemilu Indonesia 2019'),
  pemiluId('2024-02-14', 'Pemilu Indonesia 2024'),
  pemiluUs('2004-11-02', 'Pilpres AS 2004'),
  pemiluUs('2008-11-04', 'Pilpres AS 2008'),
  pemiluUs('2012-11-06', 'Pilpres AS 2012'),
  pemiluUs('2016-11-08', 'Pilpres AS 2016'),
  pemiluUs('2020-11-03', 'Pilpres AS 2020'),
  pemiluUs('2024-11-05', 'Pilpres AS 2024'),
];

export const KIND_LABEL: Record<EventKind, string> = {
  krisis: 'Krisis keuangan',
  geopolitik: 'Perang / geopolitik',
  politik: 'Demo / kerusuhan politik',
  kebijakan: 'Kebijakan suku bunga',
  pemilu_id: 'Pemilu Indonesia',
  pemilu_us: 'Pemilu AS',
};

export function eventsOn(market: Market, ymd: string): MarketEvent[] {
  return EVENTS.filter((e) => e.markets.includes(market) && ymd >= e.start && ymd <= e.end);
}

/** Kondisi pasar utama yang dipakai untuk bobot belajar. */
export type Regime = 'krisis' | 'volatil' | 'turun' | 'normal';
export const REGIME_LABEL: Record<Regime, string> = {
  krisis: 'Krisis / isu besar',
  volatil: 'Pasar bergejolak',
  turun: 'Tren pasar turun',
  normal: 'Normal / tren naik',
};

/** @param vix VIX hari itu (null jika tidak ada); indexBelow200 indeks di bawah rata-rata 200 hari; volRatio volatilitas 20 hari / median 1 tahun */
export function regimeOf(market: Market, ymd: string, vix: number | null, indexBelow200: boolean, volRatio: number | null): Regime {
  const ev = eventsOn(market, ymd).filter((e) => e.kind === 'krisis' || e.kind === 'geopolitik' || e.kind === 'politik');
  if (ev.length || (vix !== null && vix > 30)) return 'krisis';
  if ((vix !== null && vix > 22) || (volRatio !== null && volRatio > 1.6)) return 'volatil';
  if (indexBelow200) return 'turun';
  return 'normal';
}

// ---------- Deteksi isu besar dari berita (live) ----------
const RISK_WORDS: [RegExp, string][] = [
  [/\b(demo|demonstrasi|unjuk rasa|kerusuhan|rusuh|penjarahan|protest|riot)\w*/i, 'demo/kerusuhan'],
  [/\b(pemilu|pilpres|pilkada|election|electoral)\w*/i, 'pemilu'],
  [/\b(perang|serangan militer|invasi|war|invasion|missile|airstrike)\w*/i, 'perang/konflik'],
  [/\b(krisis|crisis|crash|anjlok|ambruk|collapse|default|gagal bayar|bangkrut)\w*/i, 'krisis/anjlok'],
  [/\b(kudeta|coup|darurat militer|martial law|impeach|pemakzulan)\w*/i, 'krisis politik'],
  [/\b(sanksi|sanction|tarif|tariff|embargo)\w*/i, 'sanksi/tarif'],
  [/\b(trading halt|suspensi|circuit breaker|auto reject)\w*/i, 'penghentian perdagangan'],
];

export interface EventRisk {
  level: 'rendah' | 'sedang' | 'tinggi';
  topics: string[];
  hits: number;
  headlines: string[];
}

export function detectEventRisk(titles: string[]): EventRisk {
  const topics = new Map<string, number>();
  const headlines: string[] = [];
  let hits = 0;
  for (const t of titles) {
    const found = RISK_WORDS.filter(([re]) => re.test(t)).map(([, l]) => l);
    if (!found.length) continue;
    hits++;
    if (headlines.length < 5) headlines.push(t);
    for (const f of found) topics.set(f, (topics.get(f) ?? 0) + 1);
  }
  const share = titles.length ? hits / titles.length : 0;
  const level = hits >= 6 || share >= 0.35 ? 'tinggi' : hits >= 3 || share >= 0.15 ? 'sedang' : 'rendah';
  return { level, topics: [...topics.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k), hits, headlines };
}
