/**
 * Kesimpulan "Layak trading hari ini": menggabungkan semua parameter yang dimiliki mesin
 * untuk 1 saham menjadi LAYAK / PANTAU / HINDARI beserta alasannya.
 * Fungsi murni (tanpa D1) supaya bisa diuji.
 */

export type Verdict = 'LAYAK' | 'PANTAU' | 'HINDARI';

export interface TodayInput {
  action: string | null; // BUY / SELL / HOLD
  score: number | null;
  confidence: string | null;
  agreement: number | null; // % faktor searah
  dailyPatterns: string[];
  flow: string | null; // akumulasi / distribusi / netral
  foreign: string | null; // status asing (jika ada)
  rsi: number | null;
  dailyUptrend: boolean | null; // EMA20 > EMA50 harian
  regime: string | null; // normal / volatil / turun / krisis
  eventRisk: string | null; // rendah / sedang / tinggi
  macro: number | null; // sentimen berita makro -1..1 (lokal untuk IDX, global untuk AS)
  marketChangePct: number | null; // IHSG / S&P sesi terakhir
  live: { n: number; winRate: number | null; pnl: number } | null; // rekam jejak sinyal live saham ini
  backtest: { trades: number; winRate: number; pnl: number } | null; // uji 60 hari dengan tunda data
  slot: { label: string; n: number; winRate: number | null; pnl: number } | null; // hasil sinyal JTRADING di jam ini (riwayat)
  dataAgeMin: number | null;
  marketTest?: { trades: number; winRate: number; exp: number | null } | null; // uji terbaru seluruh pasar
}

export interface TodayResult {
  verdict: Verdict;
  points: number;
  pros: string[];
  cons: string[];
  blockers: string[];
}

const BULL = /hammer|bullish|piercing|morning star|white soldiers/i;
const BEAR = /shooting star|hanging man|bearish|dark cloud|evening star|black crows/i;

export function patternBias(name: string): 1 | -1 | 0 {
  if (BEAR.test(name)) return -1;
  if (BULL.test(name)) return 1;
  return 0;
}

export function judgeToday(x: TodayInput): TodayResult {
  const pros: string[] = [], cons: string[] = [], blockers: string[] = [];
  let pts = 0;
  const add = (p: number, why: string) => {
    pts += p;
    (p >= 0 ? pros : cons).push(why);
  };

  // 1. Sinyal algoritma (gabungan semua faktor teknikal, berita, konteks pasar).
  if (x.action === 'BUY') add(3, `Sinyal BELI (skor ${Math.round(x.score ?? 0)}, keyakinan ${x.confidence ?? '–'})`);
  else if (x.action === 'SELL') blockers.push('Sinyal algoritma JUAL / hindari');
  else add(0, 'Sinyal TUNGGU: faktor belum cukup kuat');
  if (x.agreement !== null) {
    if (x.agreement >= 75) add(1, `${x.agreement}% faktor searah`);
    else if (x.action === 'BUY') add(-1, `Hanya ${x.agreement}% faktor searah`);
  }
  // 2. Candlestick harian.
  const bulls = x.dailyPatterns.filter((p) => patternBias(p) > 0), bears = x.dailyPatterns.filter((p) => patternBias(p) < 0);
  if (bulls.length) add(1, 'Candle harian: ' + bulls.join(', '));
  if (bears.length) add(-2, 'Candle harian: ' + bears.join(', '));
  // 3. Tren & momentum.
  if (x.dailyUptrend === true) add(1, 'Tren harian naik (EMA20 di atas EMA50)');
  else if (x.dailyUptrend === false) add(-1, 'Tren harian turun');
  if (x.rsi !== null && x.rsi > 75) add(-1, `RSI ${Math.round(x.rsi)}: sudah jenuh beli`);
  // 4. Aliran dana & asing.
  if (x.flow && /akumulasi/i.test(x.flow)) add(1, 'Aliran dana: akumulasi');
  if (x.flow && /distribusi/i.test(x.flow)) add(-2, 'Aliran dana: distribusi');
  if (x.foreign && /jual/i.test(x.foreign)) add(-1, 'Asing cenderung jual');
  if (x.foreign && /beli/i.test(x.foreign)) add(1, 'Asing cenderung beli');
  // 5. Kondisi pasar & isu lokal/global.
  if (x.regime === 'krisis') blockers.push('Pasar dalam kondisi krisis (berita/VIX)');
  else if (x.regime === 'turun') add(-2, 'Pasar sedang tren turun');
  else if (x.regime === 'volatil') add(-1, 'Pasar sedang bergejolak');
  if (x.eventRisk === 'tinggi') blockers.push('Risiko peristiwa tinggi di berita 24 jam (lokal/global)');
  else if (x.eventRisk === 'sedang') add(-1, 'Ada isu peristiwa (risiko sedang) di berita');
  if (x.macro !== null && x.macro <= -0.2) add(-1, 'Sentimen berita ekonomi negatif');
  if (x.macro !== null && x.macro >= 0.2) add(1, 'Sentimen berita ekonomi positif');
  if (x.marketChangePct !== null && x.marketChangePct <= -1) add(-1, `Indeks turun ${x.marketChangePct.toFixed(1)}% di sesi terakhir`);
  // 6. Riwayat: uji 60 hari, rekam jejak live, dan hasil sinyal JTRADING di jam yang sama.
  if (x.backtest && x.backtest.trades >= 3) {
    if (x.backtest.pnl > 0) add(1, `Uji 60 hari: +${x.backtest.pnl.toFixed(1)}% (${x.backtest.trades} transaksi, menang ${Math.round(x.backtest.winRate)}%)`);
    else add(-1, `Uji 60 hari: ${x.backtest.pnl.toFixed(1)}% (${x.backtest.trades} transaksi, menang ${Math.round(x.backtest.winRate)}%)`);
  }
  if (x.live && x.live.n >= 3) {
    if (x.live.n >= 5 && (x.live.winRate ?? 0) < 40 && x.live.pnl < 0) blockers.push(`Rekam jejak live buruk: menang ${x.live.winRate ?? 0}% dari ${x.live.n}`);
    else if (x.live.pnl > 0) add(1, `Rekam jejak live: +${x.live.pnl.toFixed(1)}% dari ${x.live.n} sinyal`);
    else add(-1, `Rekam jejak live: ${x.live.pnl.toFixed(1)}% dari ${x.live.n} sinyal`);
  }
  if (x.slot && x.slot.n >= 5) {
    if ((x.slot.winRate ?? 0) < 35 && x.slot.pnl < 0) add(-1, `Sinyal JTRADING di ${x.slot.label} sering gagal (menang ${x.slot.winRate ?? 0}% dari ${x.slot.n})`);
    else if ((x.slot.winRate ?? 0) >= 55 && x.slot.pnl > 0) add(1, `Sinyal JTRADING di ${x.slot.label} sering berhasil (menang ${x.slot.winRate}% dari ${x.slot.n})`);
  }
  const mt = x.marketTest;
  if (mt && mt.trades >= 100 && mt.exp !== null) {
    if (mt.exp < 0) add(-2, `Uji terbaru di pasar ini masih rugi (rata-rata ${mt.exp}% per transaksi dari ${mt.trades})`);
    else add(1, `Uji terbaru di pasar ini untung (rata-rata +${mt.exp}% per transaksi dari ${mt.trades})`);
  }
  // 7. Kesegaran data.
  if (x.dataAgeMin !== null && x.dataAgeMin > 45) blockers.push(`Data terakhir ${Math.round(x.dataAgeMin)} menit lalu (terlalu lama)`);

  let verdict: Verdict;
  if (blockers.length || x.action === 'SELL' || pts <= -2) verdict = 'HINDARI';
  else if (x.action === 'BUY' && pts >= 6 && !cons.some((c) => /distribusi|Candle harian|masih rugi/.test(c))) verdict = 'LAYAK';
  else verdict = 'PANTAU';
  return { verdict, points: pts, pros, cons, blockers };
}

/** Jam bursa (jam lokal bursa) dan hari untuk mengelompokkan hasil sinyal. */
export function exchangeSlot(ts: number, market: string) {
  // Kripto dikelompokkan per jam WIB (lebih mudah dibaca pengguna Indonesia).
  const off = market === 'IDX' || market === 'CRYPTO' ? 7 : estOffset(ts);
  const d = new Date((ts + off * 3600) * 1000);
  return { hour: d.getUTCHours(), weekday: d.getUTCDay(), month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
}

/** Selisih jam New York (EDT −4 / EST −5), aturan AS: Minggu ke-2 Maret s.d. Minggu ke-1 November. */
function estOffset(ts: number) {
  const d = new Date(ts * 1000), y = d.getUTCFullYear();
  const nth = (m: number, n: number) => {
    const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
    return Date.UTC(y, m, 1 + ((7 - first) % 7) + 7 * (n - 1), 7) / 1000;
  };
  return ts >= nth(2, 2) && ts < nth(10, 1) ? -4 : -5;
}

export const WEEKDAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
