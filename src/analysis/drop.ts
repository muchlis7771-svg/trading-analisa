// Pelacak penyebab penurunan: saat harga saham/koin turun, periksa semua faktor yang dilacak JTRADING
// lalu urutkan KEMUNGKINAN penyebabnya beserta buktinya. Ini dugaan berbasis data, bukan kepastian.
import type { Bar } from './indicators.ts';
import type { MarketContext } from './context.ts';
import { BARS_PER_DAY, FACTOR_CATS, type Market, type Signal } from './signal.ts';

export const SECTORS: Record<string, string> = {
  'BBCA.JK': 'Bank', 'BBRI.JK': 'Bank', 'BMRI.JK': 'Bank', 'BBNI.JK': 'Bank',
  'ANTM.JK': 'Tambang logam', 'INCO.JK': 'Tambang logam', 'MDKA.JK': 'Tambang logam', 'AMMN.JK': 'Tambang logam',
  'ADRO.JK': 'Energi', 'PGAS.JK': 'Energi', 'UNVR.JK': 'Konsumer', 'ICBP.JK': 'Konsumer', 'TLKM.JK': 'Telko',
  'ASII.JK': 'Otomotif', 'GOTO.JK': 'Teknologi',
  AAPL: 'Teknologi AS', MSFT: 'Teknologi AS', NVDA: 'Teknologi AS', AMZN: 'Teknologi AS', TSLA: 'Teknologi AS', GOOGL: 'Teknologi AS', META: 'Teknologi AS',
};
export const sectorOf = (sym: string, market: Market) => SECTORS[sym] ?? (market === 'CRYPTO' ? 'Kripto' : '');

export interface Cause { key: string; label: string; weight: number; evidence: string }
export interface DropInfo { dayPct: number; hourPct: number; isDrop: boolean; kind: 'hari' | 'jam' | null }

const pc = (a: number, b: number) => (b ? ((a - b) / b) * 100 : 0);
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Seberapa turun harga hari ini (kripto: 24 jam) dan 1 jam terakhir; dianggap "penurunan" bila melewati batas yang disesuaikan volatilitas aset. */
export function measureDrop(intraday: Bar[], daily: Bar[], market: Market): DropInfo {
  const last = intraday[intraday.length - 1];
  if (!last) return { dayPct: 0, hourPct: 0, isDrop: false, kind: null };
  let ref: number;
  if (market === 'CRYPTO') ref = intraday[Math.max(0, intraday.length - 1 - BARS_PER_DAY.CRYPTO)].close;
  else {
    const d = daily.filter((b) => b.ts < last.ts - 6 * 3600);
    ref = d.length ? d[d.length - 1].close : intraday[0].open;
  }
  const hourRef = intraday[Math.max(0, intraday.length - 5)].close;
  const dayPct = r2(pc(last.close, ref)), hourPct = r2(pc(last.close, hourRef));
  // Volatilitas harian rata-rata (14 hari) sebagai pembanding: penurunan kecil di aset yang biasa bergoyang besar bukan kejadian.
  const dd = daily.slice(-15);
  let atrPct = market === 'CRYPTO' ? 3 : 2;
  if (dd.length > 2) atrPct = dd.slice(1).reduce((a, b, i) => a + (Math.max(b.high, dd[i].close) - Math.min(b.low, dd[i].close)) / dd[i].close * 100, 0) / (dd.length - 1);
  const dayTh = -Math.max(market === 'CRYPTO' ? 2.5 : 1.5, 0.6 * atrPct), hourTh = -Math.max(market === 'CRYPTO' ? 1.5 : 0.8, 0.3 * atrPct);
  const kind = dayPct <= dayTh ? 'hari' : hourPct <= hourTh ? 'jam' : null;
  return { dayPct, hourPct, isDrop: !!kind, kind };
}

export interface DiagnoseInput {
  symbol: string; market: Market; intraday: Bar[]; daily: Bar[]; sig: Signal; ctx: MarketContext | null;
  news: number; foreign: { status: string; pct5?: number | null } | null; drop: DropInfo;
  breadth: { down: number; total: number } | null; peers: { sector: string; down: number; total: number } | null;
}

/** Urutkan kemungkinan penyebab penurunan. weight = kekuatan bukti 0–100 (bukan peluang). */
export function diagnoseDrop(x: DiagnoseInput): Cause[] {
  const out: Cause[] = [];
  const add = (key: string, label: string, weight: number, evidence: string) => { if (weight > 0) out.push({ key, label, weight: Math.round(Math.min(100, weight)), evidence }); };
  const { market, ctx, sig, intraday, daily, drop } = x;
  const ind = sig.indicators;
  const own = Math.abs(Math.min(drop.dayPct, drop.hourPct)) || 1;

  // 1. Pasar ikut turun (indeks acuan / Bitcoin).
  if (market === 'IDX' && ctx?.ihsg) {
    const m = Math.min(ctx.ihsg.changePct, ctx.ihsg.intradayTrendPct ?? 0);
    if (m < -0.2) add('pasar', 'Pasar ikut turun (IHSG)', 30 + 40 * Math.min(1, -m / own), `IHSG ${r2(ctx.ihsg.changePct)}% sesi ini${ctx.ihsgUp === false ? ', di bawah EMA20 (tren turun)' : ''}`);
  }
  if (market === 'US' && ctx?.spx && ctx.spx.lastDayPct < -0.2)
    add('pasar', 'Pasar ikut turun (S&P 500)', 30 + 40 * Math.min(1, -ctx.spx.lastDayPct / own), `S&P 500 ${r2(ctx.spx.lastDayPct)}%${ctx.spxUp === false ? ', di bawah EMA20' : ''}`);
  if (market === 'CRYPTO' && ctx?.btc && x.symbol !== 'BTC-USD' && ctx.btc.changePct < -0.5)
    add('pasar', 'Bitcoin turun, koin lain ikut', 35 + 45 * Math.min(1, -ctx.btc.changePct / own), `BTC ${r2(ctx.btc.changePct)}% hari ini`);
  // 2. Banyak aset di pasar yang sama turun bersamaan (luas pasar) & sektor sejenis.
  if (x.breadth && x.breadth.total >= 4) {
    const f = x.breadth.down / x.breadth.total;
    if (f >= 0.6) add('luas', 'Tekanan jual menyeluruh', 20 + 40 * f, `${x.breadth.down} dari ${x.breadth.total} aset ${market} yang dipantau juga turun`);
    else if (f <= 0.25) add('khusus', 'Penurunan khusus aset ini (pasar tidak ikut)', 25, `hanya ${x.breadth.down} dari ${x.breadth.total} aset lain yang turun, jadi penyebab kemungkinan dari aset ini sendiri`);
  }
  if (x.peers && x.peers.total >= 2 && x.peers.down / x.peers.total >= 0.5) add('sektor', `Sektor ${x.peers.sector} melemah`, 20 + 30 * (x.peers.down / x.peers.total), `${x.peers.down} dari ${x.peers.total} saham/koin sejenis juga turun`);
  // 3. Makro: VIX, rupiah, berita makro, risiko peristiwa.
  if (ctx?.vix && market !== 'IDX' && ctx.vix.price >= 20) add('vix', 'Investor global takut (VIX tinggi)', ctx.vix.price >= 25 ? 45 : 25, `VIX ${r1(ctx.vix.price)} (di atas 20 = pasar cemas)`);
  if (market === 'IDX' && ctx?.usdidr && ctx.usdidr.changePct > 0.2) add('rupiah', 'Rupiah melemah (dana asing keluar)', 20 + 30 * Math.min(1, ctx.usdidr.changePct / 1), `USD/IDR naik ${r2(ctx.usdidr.changePct)}%`);
  const macro = market === 'IDX' ? Math.min(ctx?.macroId ?? 0, ctx?.macroGlobal ?? 0) : market === 'US' ? ctx?.macroGlobal ?? 0 : Math.min(ctx?.macroCrypto ?? 0, ctx?.macroGlobal ?? 0);
  if (macro < -0.15) add('makro', market === 'CRYPTO' ? 'Berita kripto/global negatif' : 'Berita ekonomi/politik negatif', 20 + 40 * Math.min(1, -macro), `sentimen berita makro ${r2(macro)} (−1 sangat negatif)`);
  if (ctx?.eventRisk && ctx.eventRisk.level !== 'rendah') add('peristiwa', 'Isu besar (krisis/perang/politik)', ctx.eventRisk.level === 'tinggi' ? 50 : 25, `${ctx.eventRisk.topics.slice(0, 3).join(', ')}${ctx.eventRisk.headlines[0] ? ': "' + ctx.eventRisk.headlines[0].slice(0, 90) + '"' : ''}`);
  // 4. Berita aset itu sendiri.
  if (x.news < -0.15) add('berita', 'Berita negatif tentang aset ini', 25 + 45 * Math.min(1, -x.news), `sentimen berita ${r2(x.news)}`);
  // 5. Aliran dana: distribusi, asing jual, volume jual besar.
  if (sig.flow && sig.flow.status.startsWith('Distribusi')) add('distribusi', 'Distribusi (bandar/pemain besar jual)', sig.flow.status === 'Distribusi kuat' ? 45 : 30, `${sig.flow.status}${sig.flow.cmf != null ? ', CMF ' + sig.flow.cmf : ''}${sig.flow.notes[0] ? ' · ' + sig.flow.notes[0] : ''}`);
  if (x.foreign && x.foreign.status.includes('distribusi')) add('asing', 'Investor asing jual bersih', x.foreign.status.includes('kuat') ? 45 : 30, `${x.foreign.status}${x.foreign.pct5 != null ? ' (' + x.foreign.pct5 + '% 5 hari)' : ''}`);
  const tail = intraday.slice(-4), base = intraday.slice(-24, -4);
  if (tail.length === 4 && base.length >= 10) {
    const vAvg = base.reduce((a, b) => a + b.volume, 0) / base.length;
    const vDown = tail.filter((b) => b.close < b.open).reduce((a, b) => a + b.volume, 0) / 4;
    if (vAvg > 0 && vDown > 1.5 * vAvg) add('volume', 'Volume jual melonjak', 20 + 15 * Math.min(2, vDown / vAvg - 1), `volume candle merah 1 jam terakhir ${r1(vDown / vAvg)}× rata-rata`);
  }
  // 6. Teknikal: tren patah, support jebol, pola candle turun, jenuh beli (ambil untung), gap turun.
  const p = sig.price;
  if (ind.dailyEma20 != null && p < ind.dailyEma20 && daily.length > 2 && daily[daily.length - 2].close >= (ind.dailyEma20 as number)) add('tren', 'Tren patah (tembus ke bawah EMA20 harian)', 35, `harga ${r2(p)} < EMA20 ${ind.dailyEma20}`);
  else if (ind.dailyEma20 != null && ind.dailyEma50 != null && p < (ind.dailyEma20 as number) && (ind.dailyEma20 as number) < (ind.dailyEma50 as number)) add('tren', 'Tren turun yang sedang berjalan', 25, `harga < EMA20 < EMA50 harian`);
  if (ind.vwap != null && p < (ind.vwap as number) * 0.995) add('vwap', 'Di bawah harga rata-rata hari ini (VWAP)', 12, `harga ${r2(p)} < VWAP ${ind.vwap}`);
  const prior = daily.slice(-21, -1);
  if (prior.length >= 10) {
    const low20 = Math.min(...prior.map((b) => b.low));
    if (p < low20) add('support', 'Support 20 hari jebol', 35, `harga ${r2(p)} di bawah titik terendah 20 hari ${r2(low20)} (memicu stop-loss banyak orang)`);
    const run = pc(prior[prior.length - 1].close, prior[Math.max(0, prior.length - 6)].close);
    if (run > 6 || (ind.dailyRsi != null && (ind.dailyRsi as number) > 68)) add('ambil_untung', 'Ambil untung setelah naik tinggi', 20 + Math.min(25, run), `naik ${r1(run)}% dalam 5 hari sebelumnya${ind.dailyRsi != null ? ', RSI harian ' + r1(ind.dailyRsi as number) : ''}`);
  }
  const bearPat = [...sig.patterns.daily, ...sig.patterns.intraday].filter((n) => /Bearish|Shooting|Hanging|Dark cloud|Evening|black crows/i.test(n));
  if (bearPat.length) add('candle', 'Pola candle turun', 15 + 10 * Math.min(2, bearPat.length), bearPat.slice(0, 3).join(', '));
  if (market !== 'CRYPTO' && daily.length > 1) {
    const today = intraday.filter((b) => b.ts > intraday[intraday.length - 1].ts - 7 * 3600);
    const prevClose = daily.filter((b) => b.ts < intraday[intraday.length - 1].ts - 6 * 3600).at(-1)?.close;
    if (today.length && prevClose && pc(today[0].open, prevClose) < -0.7) add('gap', 'Dibuka gap turun (kabar semalam)', 20 + 10 * Math.min(3, -pc(today[0].open, prevClose)), `dibuka ${r2(pc(today[0].open, prevClose))}% di bawah penutupan kemarin`);
  }
  if (market === 'CRYPTO') {
    const d = new Date(intraday[intraday.length - 1].ts * 1000).getUTCDay();
    if (d === 0 || d === 6) add('sepi', 'Akhir pekan: pasar sepi, mudah digoyang', 10, 'likuiditas akhir pekan lebih tipis');
  }
  // 7. Faktor JTRADING yang menunjuk turun saat ini (gabungan semua indikator).
  const neg = Object.entries(sig.factorPts).filter(([, v]) => (v ?? 0) < -3).sort((a, b) => (a[1] ?? 0) - (b[1] ?? 0)).slice(0, 3);
  if (neg.length) add('indikator', 'Indikator JTRADING menunjuk turun', 10 + 5 * neg.length, neg.map(([k, v]) => `${(FACTOR_CATS as any)[k] ?? k} ${r1(v as number)}`).join(', '));
  if (!out.length) add('tidak_jelas', 'Belum ada penyebab yang jelas dari data', 10, 'kemungkinan gerak acak/aksi jual biasa; data berita dan order book detail tidak tersedia gratis');
  return out.sort((a, b) => b.weight - a.weight);
}

/** Bagian bukti tiap penyebab dalam % (jumlah 100), untuk ditampilkan sebagai "porsi dugaan". */
export function shares(c: Cause[]): (Cause & { share: number })[] {
  const t = c.reduce((a, b) => a + b.weight, 0) || 1;
  return c.map((x) => ({ ...x, share: Math.round((x.weight / t) * 100) }));
}

export interface CauseStat { key: string; label: string; n: number; cont: number; avgAfter: number }
/** Belajar dari penurunan yang sudah lewat: setelah penyebab X muncul, berapa % harga lanjut turun (bukan memantul)? */
export function causeStats(events: { market: string; causes: string; after_pct: number }[]): Record<string, CauseStat[]> {
  const acc: Record<string, Record<string, { label: string; n: number; c: number; s: number }>> = {};
  for (const e of events) {
    let cs: Cause[] = [];
    try { cs = JSON.parse(e.causes); } catch { continue; }
    for (const c of cs.slice(0, 5)) {
      const m = (acc[e.market] ??= {});
      const a = (m[c.key] ??= { label: c.label, n: 0, c: 0, s: 0 });
      a.n++; if (e.after_pct < 0) a.c++; a.s += e.after_pct;
    }
  }
  const out: Record<string, CauseStat[]> = {};
  for (const [m, o] of Object.entries(acc))
    out[m] = Object.entries(o).map(([key, a]) => ({ key, label: a.label, n: a.n, cont: Math.round((a.c / a.n) * 1000) / 10, avgAfter: Math.round((a.s / a.n) * 100) / 100 })).sort((x, y) => y.n - x.n);
  return out;
}
