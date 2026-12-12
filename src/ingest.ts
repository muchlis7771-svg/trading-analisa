// Pengambilan data terjadwal + analisa.
// Batas paket gratis Workers: 50 subrequest (fetch) per eksekusi dan CPU 10 ms,
// jadi tiap eksekusi hanya memproses sebagian saham (bergiliran, yang paling lama
// belum diperbarui lebih dulu).

import type { Bar } from './analysis/indicators.ts';
import { analyze, marketOf, PROFILES, type Profile } from './analysis/signal.ts';
import { marketStatus } from './analysis/calendar.ts';
import type { Market, Weights } from './analysis/signal.ts';
import { contextScore } from './analysis/context.ts';
import { archiveIntraday } from './archive.ts';
import { changeStmt, describeDiff, weightDiff } from './evolution.ts';
import { fires, firingNow, METHOD_NAMES, series, type MethodId } from './analysis/methods.ts';
import { liveInputs, MODEL_NAMES, predictAll, type ModelId } from './analysis/ml.ts';
import { forecastDown, type DownForecast } from './analysis/downside.ts';
import { shortTrendNow, type TrendNow } from './analysis/shorttrend.ts';
import { swingNow, SWING_H, type SwingH } from './analysis/swing.ts';
import { causeStats, diagnoseDrop, measureDrop, sectorOf, type CauseStat } from './analysis/drop.ts';
import { applyOutcome, combineWeights, emptyOnline, type OnlineState } from './analysis/online.ts';
import { BARS_PER_DAY, ROUND_TRIP_FEE_PCT } from './analysis/signal.ts';
import { detectEventRisk, type Regime } from './analysis/regime.ts';
import { filterChecks, filterCtxAt, indexUpAt } from './analysis/filters.ts';
import type { MarketContext } from './analysis/context.ts';
import { fetchMacroNews, fetchNews } from './data/news.ts';
import { fetchChart } from './data/yahoo.ts';
import { fetchIdxSummary } from './data/idx.ts';
import { syncLearning } from './learning.ts';
import { maybeAlertCrypto, tgSystemAlert } from './telegram.ts';
import { probFor } from './analysis/calibrate.ts';
import { foreignStats } from './analysis/foreign.ts';
import type { ForeignRow, ForeignStats } from './analysis/foreign.ts';
import { Env, nowSec } from './lib/http.ts';

interface SymbolRow {
  symbol: string;
  name: string;
  market: Market;
  last_intraday_at: string | null;
  last_daily_at: string | null;
  last_news_at: string | null;
  history_backfilled: number;
}

const FETCH_BUDGET = 40;
const NEWS_EVERY_MIN = 60;
const DAILY_EVERY_HOURS = 12;

/** Apakah bursa sedang buka (memperhitungkan akhir pekan & hari libur bursa; kelonggaran 30 menit setelah tutup). */
export function marketOpen(market: Market, d = new Date()): boolean {
  const ts = Math.floor(d.getTime() / 1000);
  const st = marketStatus(market, ts);
  if (st.open) return true;
  return st.phase === 'sudah tutup' && marketStatus(market, ts - 30 * 60).open;
}

const ageMin = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso + 'Z')) / 60000 : Infinity);

async function insertBars(env: Env, symbol: string, interval: string, bars: Bar[]) {
  if (!bars.length) return;
  // D1 membatasi 100 parameter per statement -> 12 baris x 8 kolom.
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < bars.length; i += 12) {
    const chunk = bars.slice(i, i + 12);
    const sql =
      'INSERT OR REPLACE INTO price_bars (symbol, interval, ts, open, high, low, close, volume) VALUES ' +
      chunk.map(() => '(?,?,?,?,?,?,?,?)').join(',');
    stmts.push(env.DB.prepare(sql).bind(...chunk.flatMap((b) => [symbol, interval, b.ts, b.open, b.high, b.low, b.close, b.volume])));
  }
  await env.DB.batch(stmts);
}

async function maxTs(env: Env, symbol: string, interval: string): Promise<number> {
  const r = await env.DB.prepare('SELECT MAX(ts) AS t FROM price_bars WHERE symbol = ? AND interval = ?').bind(symbol, interval).first<{ t: number | null }>();
  return r?.t ?? 0;
}

export async function loadBars(env: Env, symbol: string, interval: string, limit: number): Promise<Bar[]> {
  const r = await env.DB.prepare(
    'SELECT ts, open, high, low, close, volume FROM price_bars WHERE symbol = ? AND interval = ? ORDER BY ts DESC LIMIT ?',
  )
    .bind(symbol, interval, limit)
    .all<Bar>();
  return r.results.reverse();
}

export async function newsSentiment(env: Env, symbol: string): Promise<number> {
  const r = await env.DB.prepare('SELECT AVG(sentiment) AS s, COUNT(*) AS n FROM news_items WHERE symbol = ? AND published_at > ?')
    .bind(symbol, nowSec() - 48 * 3600)
    .first<{ s: number | null; n: number }>();
  return r && r.n > 0 && r.s !== null ? r.s : 0;
}

/** Perbarui hasil sinyal yang masih terbuka (target/stop/expired) berdasarkan bar baru. */
function resolveOutcomes(history: { id: number; generated_at: number; action: string; entry?: number; target: number; stop_loss: number }[], bars: Bar[], exitMode: 'fixed' | 'partial' | 'trail' = 'fixed') {
  const updates: { id: number; outcome: string; exit: number; at: number }[] = [];
  for (const h of history) {
    const after = bars.filter((b) => b.ts > h.generated_at);
    const long = h.action === 'BUY';
    const mode = long && h.entry ? exitMode : 'fixed';
    const entry = h.entry ?? 0, risk = Math.abs(entry - h.stop_loss);
    let stop = h.stop_loss, banked = 0, bankedPx = 0, best = entry;
    let outcome: string | null = null;
    let exit = 0, at = 0;
    for (const b of after) {
      if (long ? b.low <= stop : b.high >= stop) { outcome = 'stop'; exit = stop; at = b.ts; break; }
      if (long ? b.high >= h.target : b.low <= h.target) { outcome = 'target'; exit = h.target; at = b.ts; break; }
      best = Math.max(best, b.high);
      if (mode === 'partial' && !banked && b.high >= entry + risk) { banked = 0.5; bankedPx = entry + risk; stop = entry; }
      if (mode === 'trail' && best >= entry + risk && best - risk > stop) stop = best - risk;
    }
    // Kedaluwarsa setelah ±1 hari bursa: dicatat dengan harga penutupan saat itu (untung/rugi apa adanya).
    if (!outcome && after.length >= 24 && nowSec() - h.generated_at > 20 * 3600) {
      const last = after[Math.min(after.length - 1, 23)];
      outcome = 'expired'; exit = last.close; at = last.ts;
    }
    if (outcome && banked) { exit = bankedPx * banked + exit * (1 - banked); if (outcome === 'stop') outcome = 'expired'; }
    if (outcome) updates.push({ id: h.id, outcome, exit, at });
  }
  return updates;
}

// ---------- Konteks pasar ----------
const CONTEXT_EVERY_MIN = 10;
const MACRO_NEWS_EVERY_MIN = 60;

async function getStored(env: Env, key: string): Promise<{ data: any; updated_at: number } | null> {
  const r = await env.DB.prepare('SELECT data, updated_at FROM market_context WHERE key = ?').bind(key).first<{ data: string; updated_at: number }>();
  return r ? { data: JSON.parse(r.data), updated_at: r.updated_at } : null;
}
async function putStored(env: Env, key: string, data: unknown) {
  await env.DB.prepare('INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES (?, ?, ?)').bind(key, JSON.stringify(data), nowSec()).run();
}

const pct = (a: number, b: number) => (b ? ((a - b) / b) * 100 : 0);

/** Perbarui IHSG, S&P 500, USD/IDR, VIX dan berita makro bila sudah lama. Mengembalikan jumlah fetch. */
export async function updateContext(env: Env, force = false): Promise<number> {
  let fetches = 0;
  const prev = await getStored(env, 'markets');
  if (force || !prev || nowSec() - prev.updated_at > CONTEXT_EVERY_MIN * 60) {
    const [ihsg, spx, idr, vix, ihsgD, btcD] = await Promise.allSettled([
      fetchChart('^JKSE', '5m', '1d'),
      fetchChart('^GSPC', '1d', '3mo'),
      fetchChart('IDR=X', '1d', '5d'),
      fetchChart('^VIX', '1d', '5d'),
      fetchChart('^JKSE', '1d', '3mo'),
      fetchChart('BTC-USD', '1d', '3mo'),
    ]);
    fetches += 6;
    const out: any = { ...(prev?.data ?? {}) };
    if (ihsg.status === 'fulfilled' && ihsg.value.bars.length) {
      const b = ihsg.value.bars;
      const last = b[b.length - 1].close;
      const prevClose = ihsg.value.previousClose ?? b[0].open;
      out.ihsg = { price: last, changePct: pct(last, prevClose), intradayTrendPct: pct(last, b[Math.max(0, b.length - 13)].close) };
    }
    const dayChange = (q: PromiseSettledResult<any>) => {
      if (q.status !== 'fulfilled' || q.value.bars.length < 2) return null;
      const b = q.value.bars;
      return { price: b[b.length - 1].close, pct: pct(b[b.length - 1].close, b[b.length - 2].close) };
    };
    const sp = dayChange(spx);
    if (sp) out.spx = { price: sp.price, lastDayPct: sp.pct };
    const id = dayChange(idr);
    if (id) out.usdidr = { price: id.price, changePct: id.pct };
    // Tren indeks: penutupan hari sebelumnya di atas EMA20 harian (dipakai filter masuk hasil uji mesin).
    if (ihsgD.status === 'fulfilled') out.ihsgUp = indexUpAt(ihsgD.value.bars, 'IDX', nowSec());
    if (spx.status === 'fulfilled') out.spxUp = indexUpAt(spx.value.bars, 'US', nowSec());
    // Bitcoin: penggerak utama seluruh pasar kripto (dipakai untuk altcoin & filter tren kripto).
    if (btcD.status === 'fulfilled' && btcD.value.bars.length > 2) {
      const b = btcD.value.bars;
      out.btc = { price: b[b.length - 1].close, changePct: pct(b[b.length - 1].close, b[b.length - 2].close), up: indexUpAt(b, 'CRYPTO', nowSec()) };
    }
    const vx = dayChange(vix);
    if (vx) out.vix = { price: vx.price };
    await putStored(env, 'markets', out);
  }
  const news = await getStored(env, 'macro_news_at');
  if (force || !news || nowSec() - news.updated_at > MACRO_NEWS_EVERY_MIN * 60) {
    for (const key of ['MACRO_ID', 'MACRO_GLOBAL', 'MACRO_POLITIK', 'MACRO_CRYPTO'] as const) {
      try {
        const items = await fetchMacroNews(key);
        fetches++;
        if (items.length)
          await env.DB.batch(
            items.map((n) =>
              env.DB.prepare('INSERT OR IGNORE INTO news_items (symbol, title, url, source, published_at, sentiment) VALUES (?,?,?,?,?,?)')
                .bind(key, n.title, n.url, n.source, n.publishedAt, n.sentiment),
            ),
          );
      } catch (e) {
        console.log(String(e));
      }
    }
    await putStored(env, 'macro_news_at', {});
  }
  return fetches;
}

export async function getContext(env: Env): Promise<MarketContext | null> {
  const m = await getStored(env, 'markets');
  const sent = await env.DB.prepare(
    "SELECT symbol, AVG(sentiment) AS s FROM news_items WHERE symbol IN ('MACRO_ID','MACRO_GLOBAL','MACRO_CRYPTO') AND published_at > ? GROUP BY symbol",
  )
    .bind(nowSec() - 36 * 3600)
    .all<{ symbol: string; s: number }>();
  const get = (k: string) => sent.results.find((r) => r.symbol === k)?.s ?? 0;
  if (!m) return null;
  // Risiko peristiwa (krisis, demo, perang, pemilu, sanksi...) dari judul berita 24 jam terakhir.
  const titles = await env.DB.prepare(
    "SELECT title FROM news_items WHERE symbol IN ('MACRO_ID','MACRO_GLOBAL','MACRO_POLITIK') AND published_at > ? ORDER BY published_at DESC LIMIT 60",
  )
    .bind(nowSec() - 24 * 3600)
    .all<{ title: string }>();
  const eventRisk = detectEventRisk(titles.results.map((t) => t.title));
  return {
    updatedAt: m.updated_at,
    ihsg: m.data.ihsg ?? null,
    spx: m.data.spx ?? null,
    usdidr: m.data.usdidr ?? null,
    vix: m.data.vix ?? null,
    macroId: Math.round(get('MACRO_ID') * 100) / 100,
    macroGlobal: Math.round(get('MACRO_GLOBAL') * 100) / 100,
    eventRisk,
    ihsgUp: m.data.ihsgUp ?? null,
    btc: m.data.btc ?? null,
    macroCrypto: Math.round(get('MACRO_CRYPTO') * 100) / 100,
    spxUp: m.data.spxUp ?? null,
  };
}

// ---------- Aliran asing (ringkasan saham BEI, harian) ----------
const FOREIGN_DAYS = 25;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const prevWeekday = (d: Date) => {
  const x = new Date(d.getTime() - 86400000);
  while (x.getUTCDay() === 0 || x.getUTCDay() === 6) x.setTime(x.getTime() - 86400000);
  return x;
};

/** Ambil 1 hari ringkasan BEI per eksekusi: hari ini setelah 17:00 WIB, lalu isi mundur sampai 25 hari bursa. */
export async function updateForeign(env: Env, force = false): Promise<{ fetched: boolean; error?: string }> {
  const meta = (await getStored(env, 'foreign_meta'))?.data ?? { lastTry: 0, empty: [] as string[], error: null };
  // BEI menolak akses otomatis (403) -> jangan terus mencoba; cek ulang sekali sehari saja.
  const wait = meta.error ? (String(meta.error).includes('403') ? 24 * 3600 : 60 * 60) : 10 * 60;
  if (!force && nowSec() - meta.lastTry < wait) return { fetched: false };
  const jkt = new Date(Date.now() + 7 * 3600_000);
  const stored = await env.DB.prepare('SELECT COUNT(DISTINCT date) AS n, MIN(date) AS lo, MAX(date) AS hi FROM foreign_flow').first<{ n: number; lo: string | null; hi: string | null }>();
  const empty: string[] = meta.empty ?? [];
  const isWeekday = jkt.getUTCDay() !== 0 && jkt.getUTCDay() !== 6;
  let target: Date | null = null;
  const today = ymd(jkt);
  if (isWeekday && jkt.getUTCHours() >= 17 && stored?.hi !== today && !empty.includes(today)) target = jkt;
  else if ((stored?.n ?? 0) < FOREIGN_DAYS) {
    let d = stored?.lo ? prevWeekday(new Date(stored.lo + 'T12:00:00Z')) : isWeekday && jkt.getUTCHours() >= 17 ? jkt : prevWeekday(jkt);
    while (empty.includes(ymd(d))) d = prevWeekday(d);
    if ((jkt.getTime() - d.getTime()) / 86400000 < 45) target = d;
  }
  if (!target) return { fetched: false };
  const date = ymd(target);
  meta.lastTry = nowSec();
  try {
    const rows = await fetchIdxSummary(date.replace(/-/g, ''));
    if (!rows.length) {
      // Hari lalu tanpa data = libur bursa. Hari ini kosong = BEI belum mempublikasikan, coba lagi nanti.
      if (date !== today) meta.empty = [...empty, date].slice(-30);
    } else {
      const stmts: D1PreparedStatement[] = [];
      for (let i = 0; i < rows.length; i += 11) {
        const chunk = rows.slice(i, i + 11);
        stmts.push(
          env.DB.prepare(
            'INSERT OR REPLACE INTO foreign_flow (code, date, close, prev, volume, value, freq, fbuy, fsell) VALUES ' + chunk.map(() => '(?,?,?,?,?,?,?,?,?)').join(','),
          ).bind(...chunk.flatMap((r) => [r.code, date, r.close, r.prev, r.volume, r.value, r.freq, r.fbuy, r.fsell])),
        );
      }
      stmts.push(env.DB.prepare('DELETE FROM foreign_flow WHERE date < ?').bind(ymd(new Date(Date.now() - 60 * 86400000))));
      await env.DB.batch(stmts);
    }
    meta.error = null;
    await putStored(env, 'foreign_meta', meta);
    return { fetched: true };
  } catch (e) {
    meta.error = String(e).slice(0, 200);
    await putStored(env, 'foreign_meta', meta);
    return { fetched: true, error: 'asing: ' + meta.error };
  }
}

export async function loadForeign(env: Env, symbol: string): Promise<ForeignStats | null> {
  if (!symbol.endsWith('.JK')) return null;
  const r = await env.DB.prepare('SELECT date, close, prev, volume, value, freq, fbuy, fsell FROM foreign_flow WHERE code = ? ORDER BY date DESC LIMIT 25')
    .bind(symbol.slice(0, -3))
    .all<ForeignRow>();
  return foreignStats(r.results.reverse());
}

/** Bobot hasil belajar yang lolos uji untuk saham ini (null = bobot standar). */
/** Kondisi pasar sekarang: dari pelatihan 20 tahun, dinaikkan ke "krisis" bila berita/VIX menunjukkan kepanikan. */
export function liveRegime(stored: Regime | undefined, ctx: MarketContext | null): Regime | null {
  if (ctx?.eventRisk?.level === 'tinggi' || (ctx?.vix?.price ?? 0) > 30) return 'krisis';
  if ((ctx?.vix?.price ?? 0) > 22 && stored !== 'krisis') return 'volatil';
  return stored ?? null;
}

/**
 * Bobot hasil belajar: bobot jangka pendek (60 hari, 15 menit) bila lolos uji,
 * lalu faktor harian ditimpa bobot per kondisi pasar dari riwayat 10–20 tahun bila lolos uji.
 */
/** Profil 5 jam–1 hari dengan jarak stop/target hasil setelan otomatis mesin (bila lolos uji di data baru). */
export async function dayProfile(env: Env, market?: Market): Promise<Profile> {
  const r = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'risk_params'").first<{ data: string }>();
  const all = r ? JSON.parse(r.data) : null;
  // Kripto punya setelan stop/target sendiri (dilatih dari data kripto); saham memakai setelan saham.
  const rp = market === 'CRYPTO' ? all?.CRYPTO ?? null : all;
  return rp?.accepted ? { ...PROFILES.day, dailyAtrFrac: rp.dailyAtrFrac, rewardRisk: rp.rewardRisk, exitMode: rp.exitMode ?? 'fixed' } : PROFILES.day;
}

export async function loadWeights(env: Env, symbol: string, ctx: MarketContext | null = null): Promise<Weights | null> {
  const market = marketOf(symbol);
  const [r, on] = await Promise.all([
    env.DB.prepare('SELECT weights, accepted, stats FROM learned_weights WHERE symbol = ?').bind(symbol).first<{ weights: string; accepted: number; stats: string }>(),
    loadOnline(env, [symbol, market]),
  ]);
  const w: Weights = r?.accepted ? (JSON.parse(r.weights) as Weights) : {};
  if (r) try {
    const d = JSON.parse(r.stats || '{}').daily;
    const reg = d?.accepted ? liveRegime(d.currentRegime, ctx) : null;
    if (reg && d.weightsByRegime?.[reg]) Object.assign(w, d.weightsByRegime[reg]);
  } catch { /* stats lama */ }
  // Penyesuaian langsung dari hasil sinyal live (benar/salah) di atas bobot pelatihan harian.
  return combineWeights(Object.keys(w).length ? w : null, on.get(symbol) ?? null, on.get(market) ?? null);
}

export async function loadOnline(env: Env, scopes: string[]): Promise<Map<string, OnlineState>> {
  const m = new Map<string, OnlineState>();
  if (!scopes.length) return m;
  const r = await env.DB.prepare(`SELECT scope, adj, n, wins, pnl, last FROM online_weights WHERE scope IN (${scopes.map(() => '?').join(',')})`).bind(...scopes).all<any>();
  for (const x of r.results) m.set(x.scope, { adj: JSON.parse(x.adj), n: x.n, wins: x.wins, pnl: x.pnl, last: x.last });
  return m;
}

export async function analyzeSymbol(env: Env, s: Pick<SymbolRow, 'symbol' | 'market'>, ctx?: MarketContext | null) {
  const context = ctx === undefined ? await getContext(env) : ctx;
  const [intraday, daily, sent, foreign, weights] = await Promise.all([
    loadBars(env, s.symbol, '15m', 400),
    loadBars(env, s.symbol, '1d', 300),
    newsSentiment(env, s.symbol),
    loadForeign(env, s.symbol),
    loadWeights(env, s.symbol, context),
  ]);
  const extra = contextScore(s.market, context);
  if (foreign) extra.factors.push(...foreign.factors);
  const sig = analyze(intraday, daily, s.market, sent, await dayProfile(env, s.market), extra, weights ?? undefined);
  if (!sig) return null;
  const origBuy = sig.action === 'BUY' && sig.entry && sig.target && sig.stopLoss ? { entry: sig.entry, target: sig.target, stop: sig.stopLoss, score: sig.score } : null;
  // Filter masuk yang lolos uji mesin (tren indeks, jam sesi, di atas harga buka): bila gagal, BELI ditahan.
  if (sig.action === 'BUY') {
    const ef = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'entry_filters'").first<{ data: string }>();
    const f = ef ? JSON.parse(ef.data)?.[s.market] : null;
    if (f?.accepted && f.filters) {
      const fc = filterCtxAt(intraday, intraday.length - 1, s.market, null);
      fc.indexUp = s.market === 'IDX' ? context?.ihsgUp ?? null : s.market === 'CRYPTO' ? context?.btc?.up ?? null : context?.spxUp ?? null;
      const fail = filterChecks(f.filters, fc);
      if (fail.length) {
        sig.action = 'HOLD';
        sig.reasons.push(...fail.map((x) => 'Tahan beli (filter teruji): ' + x));
      }
    }
  }
  // Peluang terkalibrasi dari uji mesin belajar (khusus sinyal BELI).
  let prob: ReturnType<typeof probFor> = null;
  if (sig.action === 'BUY') {
    try {
      const cal = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'calibration'").first<{ data: string }>();
      prob = cal ? probFor(JSON.parse(cal.data)?.day?.[s.market], sig.score) : null;
    } catch { /* belum ada kalibrasi */ }
  }
  // Gerbang pasar: bila uji terbaru mesin (>=100 transaksi, tunda data, setelah biaya) di pasar ini masih rugi rata-rata,
  // BELI ditahan, kecuali peluang terkalibrasi sinyal ini >= 50%. Mesin tidak lagi menyarankan beli di kondisi yang terbukti rugi.
  if (sig.action === 'BUY') {
    try {
      const ef = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'entry_filters'").first<{ data: string }>();
      const mt = ef ? JSON.parse(ef.data)?.[s.market]?.test?.standard : null;
      if (mt && mt.trades >= 100 && mt.exp !== null && mt.exp <= 0 && !(prob && prob.p >= 50)) {
        sig.action = 'HOLD';
        sig.reasons.push(`Tahan beli: uji terbaru mesin di pasar ini masih rugi (${mt.trades} transaksi, menang ${mt.winRate}%, rata-rata ${mt.exp}%/transaksi)`);
      }
    } catch { /* tanpa data uji: biarkan */ }
  }
  // Algoritma khusus saham/koin ini (ditemukan mesin & lolos uji data baru KHUSUS di aset ini): boleh memberi BELI
  // walau skor umum/gerbang pasar menahan, karena aset ini terbukti punya pola sendiri.
  const dropPre: D1PreparedStatement[] = [];
  let special: any = null;
  try {
    const smRow = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'symbol_methods'").first<{ data: string }>();
    const sm = smRow ? JSON.parse(smRow.data)?.symbols?.[s.symbol] : null;
    if (sm?.accepted && sm.best && sig.action === 'HOLD' && intraday.length >= 60) {
      const ser = series(intraday), i = intraday.length - 1;
      if (fires(sm.best.id, intraday, ser, i) && Number.isFinite(ser.atr[i]) && ser.atr[i] > 0) {
        const risk = sm.best.k * ser.atr[i];
        special = sm;
        sig.action = 'BUY';
        sig.entry = sig.price;
        sig.stopLoss = Math.round((sig.price - risk) * 1e4) / 1e4;
        sig.target = Math.round((sig.price + sm.best.rr * risk) * 1e4) / 1e4;
        sig.reasons.unshift(`🔑 Algoritma khusus ${s.symbol}: ${sm.best.name} (uji data baru ${sm.best.test.trades}x, menang ${sm.best.test.winRate}%, rata-rata ${sm.best.test.exp}%/transaksi setelah biaya). Sifat: ${sm.character.label}.`);
      }
    }
  } catch { /* tanpa algoritma khusus */ }
  // Gabungan strategi pasar (aturan sendiri + strategi terkenal dari luar) yang lolos uji di data baru.
  let combo: any = null;
  try {
    const mr = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'market_methods'").first<{ data: string }>();
    const M = mr ? JSON.parse(mr.data)?.[s.market] : null;
    if (M?.accepted && sig.action === 'HOLD' && !special && intraday.length >= 60) {
      const on = firingNow(intraday, M.ids);
      const ser = series(intraday), i = intraday.length - 1;
      if (on.length >= M.votes && Number.isFinite(ser.atr[i]) && ser.atr[i] > 0) {
        const risk = 1.5 * ser.atr[i];
        combo = { ids: on };
        sig.action = 'BUY'; sig.entry = sig.price;
        sig.stopLoss = Math.round((sig.price - risk) * 1e4) / 1e4;
        sig.target = Math.round((sig.price + 1.5 * risk) * 1e4) / 1e4;
        sig.reasons.unshift(`🧩 Gabungan strategi lolos uji pasar ${s.market}: ${on.map((x: MethodId) => METHOD_NAMES[x]).join(' + ')} (uji ${M.test?.trades}x, menang ${M.test?.winRate}%, ${M.test?.exp}%/transaksi setelah biaya).`);
      }
    }
  } catch { /* tanpa gabungan strategi */ }
  // Machine learning (model yang lolos uji di data baru untuk pasar ini): bisa memberi BELI sendiri, atau memberi catatan bila tidak mendukung.
  let mlInfo: any = null;
  try {
    const mr = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'ml_models'").first<{ data: string }>();
    const M = mr ? JSON.parse(mr.data)?.[s.market] : null;
    if (M?.chosen) {
      const inp = liveInputs(intraday);
      if (inp) {
        const p = predictAll(M.models, inp.x, inp.seq, M.members)[M.chosen as ModelId];
        if (typeof p === 'number') {
          mlInfo = { model: M.chosen, score: Math.round(p * 1000) / 1000, thr: M.thr, pass: p >= M.thr };
          if (mlInfo.pass && sig.action === 'HOLD' && sig.ref) {
            sig.action = 'BUY'; sig.entry = sig.ref.entry; sig.target = sig.ref.target; sig.stopLoss = sig.ref.stopLoss;
            sig.reasons.unshift(`🤖 ${MODEL_NAMES[M.chosen as ModelId]} memberi sinyal beli (skor ${mlInfo.score} ≥ ambang ${M.thr}); model ini lolos uji di data baru pasar ${s.market}.`);
          } else if (sig.action === 'BUY') sig.reasons.push(mlInfo.pass ? `🤖 ${MODEL_NAMES[M.chosen as ModelId]} mendukung beli (skor ${mlInfo.score})` : `🤖 ${MODEL_NAMES[M.chosen as ModelId]} belum mendukung (skor ${mlInfo.score} < ${M.thr})`);
        }
      }
    }
  } catch { /* tanpa model ML */ }
  // Sinyal bayangan: BELI yang ditahan tetap dicatat & dinilai supaya mesin terus belajar dari aset yang diblokir.
  if (origBuy && sig.action !== 'BUY') {
    try {
      const openSh = await env.DB.prepare('SELECT COUNT(*) AS n FROM shadow_signals WHERE symbol = ? AND outcome IS NULL').bind(s.symbol).first<{ n: number }>();
      if (!openSh?.n) {
        const why = sig.reasons.filter((r) => r.startsWith('Tahan beli')).slice(-2).join(' · ').slice(0, 300) || 'ditahan';
        dropPre.push(env.DB.prepare('INSERT INTO shadow_signals (symbol, market, generated_at, source, why, score, entry, target, stop_loss, factors) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .bind(s.symbol, s.market, intraday[intraday.length - 1].ts, why.includes('rugi') ? 'gerbang pasar' : 'filter masuk', why, origBuy.score, origBuy.entry, origBuy.target, origBuy.stop, JSON.stringify({ pts: sig.factorPts })));
      }
    } catch { /* tabel belum ada */ }
  }
  // Pelacak penyebab penurunan: bila harga turun melewati batas wajar, periksa semua faktor dan simpan dugaan penyebabnya.
  const dropStmts: D1PreparedStatement[] = [...dropPre];
  const drop = measureDrop(intraday, daily, s.market);
  // Tren turun: bila harga sedang turun, perkiraan seberapa jauh lagi & berapa lama sampai dasar (dipelajari CI, diuji).
  let downFc: DownForecast | null = null;
  try {
    const dm = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'downside'").first<{ data: string }>();
    if (dm) downFc = forecastDown(intraday, daily, s.market, JSON.parse(dm.data)?.[s.market] ?? null);
  } catch { /* model belum ada */ }
  // Tren jangka pendek (±1 jam & ±3 jam) + penilaian live: naik dan turun dicatat dan dinilai dengan cara yang sama.
  let trendNow: TrendNow | null = null;
  try {
    const tm = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'short_trend'").first<{ data: string }>();
    trendNow = shortTrendNow(intraday, tm ? JSON.parse(tm.data)?.[s.market] ?? null : null);
    const lastTs = intraday[intraday.length - 1].ts;
    const open = await env.DB.prepare('SELECT id, at, price FROM trend_calls WHERE symbol = ? AND r3 IS NULL AND at > ?').bind(s.symbol, lastTs - 10 * 86400).all<{ id: number; at: number; price: number }>();
    for (const e of open.results) {
      const k = intraday.findIndex((b) => b.ts >= e.at);
      if (k >= 0 && k + 12 < intraday.length) dropStmts.push(env.DB.prepare('UPDATE trend_calls SET r1 = ?, r3 = ? WHERE id = ?').bind(Math.round((intraday[k + 4].close / e.price - 1) * 10000) / 100, Math.round((intraday[k + 12].close / e.price - 1) * 10000) / 100, e.id));
    }
    if (trendNow && trendNow.dir !== 'datar') {
      const lastCall = await env.DB.prepare('SELECT at FROM trend_calls WHERE symbol = ? ORDER BY at DESC LIMIT 1').bind(s.symbol).first<{ at: number }>();
      if (!lastCall || lastTs - lastCall.at >= 3600) dropStmts.push(env.DB.prepare('INSERT INTO trend_calls (symbol, market, at, dir, strength, price) VALUES (?,?,?,?,?,?)').bind(s.symbol, s.market, lastTs, trendNow.dir, trendNow.strength, intraday[intraday.length - 1].close));
    }
  } catch { /* tabel/model belum ada */ }
  // Trading harian/mingguan/bulanan: dicatat sekali sehari per aset, dinilai live saat jangka waktunya habis.
  let swing: any = null;
  try {
    const sm = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'swing'").first<{ data: string }>();
    const price = intraday[intraday.length - 1].close, lastTs = intraday[intraday.length - 1].ts;
    swing = swingNow(daily, price, sm ? JSON.parse(sm.data)?.[s.market] ?? null : null);
    const open = await env.DB.prepare('SELECT id, horizon, made_at, price FROM swing_calls WHERE symbol = ? AND closed_at IS NULL AND made_at > ?').bind(s.symbol, lastTs - 70 * 86400).all<{ id: number; horizon: SwingH; made_at: number; price: number }>();
    for (const e of open.results) {
      const k = daily.findIndex((b) => b.ts > e.made_at), due = k + (SWING_H[e.horizon] ?? 1) - 1;
      // Hanya bar harian yang sudah selesai (bukan bar hari ini yang masih berjalan).
      if (k >= 0 && due < daily.length - 1) dropStmts.push(env.DB.prepare('UPDATE swing_calls SET ret = ?, closed_at = ? WHERE id = ?').bind(Math.round((daily[due].close / e.price - 1) * 10000) / 100, daily[due].ts, e.id));
    }
    if (swing) {
      const lastCall = await env.DB.prepare('SELECT made_at FROM swing_calls WHERE symbol = ? ORDER BY made_at DESC LIMIT 1').bind(s.symbol).first<{ made_at: number }>();
      const day = (t: number) => Math.floor((t + 8 * 3600) / 86400);
      if (!lastCall || day(lastCall.made_at) !== day(lastTs)) for (const h of Object.keys(SWING_H) as SwingH[]) {
        const c = swing[h];
        if (c) dropStmts.push(env.DB.prepare('INSERT INTO swing_calls (symbol, market, horizon, made_at, dir, p, trusted, price) VALUES (?,?,?,?,?,?,?,?)').bind(s.symbol, s.market, h, lastTs, c.dir, c.p, c.trusted ? 1 : 0, price));
      }
    }
  } catch { /* tabel/model belum ada */ }
  try {
    const lastTs = intraday[intraday.length - 1].ts;
    const recentDrops = await env.DB.prepare('SELECT id, at, price, drop_pct, after_pct FROM drop_events WHERE symbol = ? AND at > ? ORDER BY at DESC').bind(s.symbol, lastTs - 3 * 86400).all<{ id: number; at: number; price: number; drop_pct: number; after_pct: number | null }>();
    // Apa yang terjadi sesudah penurunan (lanjut turun atau memantul)? Inilah yang dipelajari per penyebab.
    const hz = s.market === 'CRYPTO' ? 24 : 12;
    for (const e of recentDrops.results) {
      if (e.after_pct != null) continue;
      const k = intraday.findIndex((b) => b.ts > e.at);
      if (k >= 0 && k + hz - 1 < intraday.length) { const b = intraday[k + hz - 1]; dropStmts.push(env.DB.prepare('UPDATE drop_events SET after_pct = ?, after_at = ? WHERE id = ?').bind(Math.round(((b.close - e.price) / e.price) * 10000) / 100, b.ts, e.id)); }
    }
    // Nilai perkiraan tren turun secara live: titik terendah yang benar-benar tercapai dalam cakrawala perkiraan.
    const predOpen = await env.DB.prepare('SELECT id, at, price, pred FROM drop_events WHERE symbol = ? AND pred IS NOT NULL AND low_pct IS NULL AND at > ?').bind(s.symbol, lastTs - 40 * 86400).all<{ id: number; at: number; price: number; pred: string }>();
    for (const e of predOpen.results) {
      let p: any = null; try { p = JSON.parse(e.pred); } catch { /* rusak */ }
      const src = p?.scope === 'harian' ? daily : intraday, H = p?.scope === 'harian' ? 20 : BARS_PER_DAY[s.market];
      const k = src.findIndex((b) => b.ts > e.at);
      if (k >= 0 && k + H - 1 < src.length) {
        let lo = Infinity; for (let j = k; j < k + H; j++) lo = Math.min(lo, src[j].low);
        dropStmts.push(env.DB.prepare('UPDATE drop_events SET low_pct = ? WHERE id = ?').bind(Math.round(((lo - e.price) / e.price) * 10000) / 100, e.id));
      }
    }
    const gap = s.market === 'CRYPTO' ? 6 * 3600 : 20 * 3600;
    const last = recentDrops.results[0];
    const deeper = last && lastTs - last.at < gap && Math.min(drop.dayPct, drop.hourPct) <= last.drop_pct - 1;
    const predJson = downFc ? JSON.stringify({ scope: downFc.scope, q25: downFc.q25, q50: downFc.q50, q75: downFc.q75, t50: downFc.t50, unit: downFc.unit }) : null;
    if ((drop.isDrop || downFc) && (!last || lastTs - last.at >= gap || deeper)) {
      const sec = sectorOf(s.symbol, s.market);
      const peers = await env.DB.prepare("SELECT g.symbol, json_extract(g.details, '$.dayChg') AS ch FROM signals g JOIN symbols m ON m.symbol = g.symbol WHERE m.market = ? AND m.active = 1 AND g.symbol != ?").bind(s.market, s.symbol).all<{ symbol: string; ch: number | null }>();
      const known = peers.results.filter((r) => r.ch != null);
      const sp = known.filter((r) => sec && sectorOf(r.symbol, s.market) === sec);
      const causes = diagnoseDrop({
        symbol: s.symbol, market: s.market, intraday, daily, sig, ctx: context, news: sent, foreign: foreign ? { status: foreign.status, pct5: foreign.pct5 } : null, drop,
        breadth: known.length ? { down: known.filter((r) => (r.ch as number) < -0.5).length, total: known.length } : null,
        peers: sp.length ? { sector: sec, down: sp.filter((r) => (r.ch as number) < -0.5).length, total: sp.length } : null,
      }).slice(0, 8);
      const dp = Math.min(drop.dayPct, drop.hourPct);
      const kind = drop.kind ?? (downFc?.scope === 'harian' ? 'hari' : 'jam');
      const dp2 = drop.isDrop ? dp : Math.min(dp, downFc?.soFar ?? dp);
      if (deeper) dropStmts.push(env.DB.prepare('UPDATE drop_events SET drop_pct = ?, hour_pct = ?, price = ?, causes = ?, kind = ?, at = ?, after_pct = NULL, pred = ?, low_pct = NULL WHERE id = ?').bind(dp2, drop.hourPct, sig.price, JSON.stringify(causes), kind, lastTs, predJson, last.id));
      else dropStmts.push(env.DB.prepare('INSERT INTO drop_events (symbol, market, at, kind, drop_pct, hour_pct, price, action, causes, pred) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(s.symbol, s.market, lastTs, kind, dp2, drop.hourPct, sig.price, sig.action, JSON.stringify(causes), predJson));
    }
    // Umpan balik ke analisa: bila BELI muncul saat penyebab yang dulu sering diikuti penurunan lanjutan sedang aktif, beri peringatan.
    if (sig.action === 'BUY') {
      const ds = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'drop_stats'").first<{ data: string }>();
      const stats: CauseStat[] = ds ? JSON.parse(ds.data)?.[s.market] ?? [] : [];
      const active = diagnoseDrop({ symbol: s.symbol, market: s.market, intraday, daily, sig, ctx: context, news: sent, foreign: foreign ? { status: foreign.status, pct5: foreign.pct5 } : null, drop, breadth: null, peers: null });
      for (const c of active) {
        const st = stats.find((x) => x.key === c.key);
        if (st && st.n >= 8 && st.cont >= 60) sig.reasons.push(`⚠️ ${st.label} sedang terjadi; dulu ${st.cont}% dari ${st.n} kasus harganya lanjut turun`);
      }
    }
  } catch { /* pelacak penurunan tidak boleh menghentikan analisa */ }
  const ts = intraday[intraday.length - 1].ts;
  const prev = await env.DB.prepare('SELECT action FROM signals WHERE symbol = ?').bind(s.symbol).first<{ action: string }>();
  const stmts = [
    env.DB.prepare(
      `INSERT OR REPLACE INTO signals (symbol, generated_at, price, action, score, confidence, entry, target, stop_loss, reasons, indicators, details)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(s.symbol, ts, sig.price, sig.action, sig.score, sig.confidence, sig.entry, sig.target, sig.stopLoss, JSON.stringify(sig.reasons), JSON.stringify(sig.indicators), JSON.stringify({ prob, dayChg: drop.dayPct, down: downFc, trend: trendNow, swing, ref: sig.ref ?? null, ml: mlInfo, special: special ? { id: special.best.id, name: special.best.name, test: special.best.test, character: special.character.label } : null, combo, patterns: sig.patterns, flow: sig.flow, agreement: sig.agreement, conflicts: sig.conflicts, learned: !!weights, foreign: foreign ? { status: foreign.status, pct5: foreign.pct5, net5Value: foreign.net5Value, date: foreign.latestDate } : null })),
  ];
  // Jangan mengulang sinyal: maks. 1 sinyal terbuka per saham, dan jeda 1 hari bursa (±20 jam) setelah kena stop.
  const recent = sig.action !== 'HOLD'
    ? await env.DB.prepare(
        "SELECT SUM(outcome IS NULL) AS open, SUM(outcome = 'stop' AND closed_at > ?) AS stops FROM signal_history WHERE symbol = ?",
      ).bind(nowSec() - 20 * 3600, s.symbol).first<{ open: number | null; stops: number | null }>()
    : null;
  if (sig.action !== 'HOLD' && prev?.action !== sig.action && !(recent?.open ?? 0) && !(recent?.stops ?? 0)) {
    const lw = await env.DB.prepare('SELECT stats FROM learned_weights WHERE symbol = ?').bind(s.symbol).first<{ stats: string }>();
    let regimeOf: Regime | undefined;
    try { regimeOf = lw ? JSON.parse(lw.stats).daily?.currentRegime : undefined; } catch { /* lama */ }
    stmts.push(
      env.DB.prepare('INSERT INTO signal_history (symbol, generated_at, action, score, entry, target, stop_loss, confidence, factors) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(s.symbol, ts, sig.action, sig.score, sig.entry, sig.target, sig.stopLoss, sig.confidence, JSON.stringify({ pts: sig.factorPts, learned: !!weights, sp: special?.best?.id ?? null, ml: mlInfo?.pass && origBuy === null ? mlInfo.model : null, ctx: {
          // Semua parameter saat sinyal dibuat: dipelajari nanti per jam/hari/bulan/kondisi pasar.
          agree: sig.agreement, pat: sig.patterns.daily, ipat: sig.patterns.intraday, flow: sig.flow?.status ?? null,
          fgn: foreign?.status ?? null, rsi: sig.indicators.rsi, drsi: sig.indicators.dailyRsi, adx: sig.indicators.adx,
          up: (sig.indicators.dailyEma20 ?? 0) > (sig.indicators.dailyEma50 ?? 0), news: sig.indicators.news,
          regime: liveRegime(regimeOf, context), ev: context?.eventRisk?.level ?? null, vix: context?.vix?.price ?? null,
          idx: context?.ihsg?.changePct ?? null, spx: context?.spx?.lastDayPct ?? null, fx: context?.usdidr?.changePct ?? null,
          mId: context?.macroId ?? null, mGl: context?.macroGlobal ?? null,
        } })),
    );
  }
  if (s.market === 'CRYPTO' && sig.action === 'BUY' && sig.entry && sig.target && sig.stopLoss) {
    // Notifikasi Telegram headadmin (bila dihubungkan): peluang terkalibrasi >= 50% atau lolos filter inti.
    try {
      const ef = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'entry_filters'").first<{ data: string }>();
      const mt = ef ? JSON.parse(ef.data)?.CRYPTO?.test?.standard ?? null : null;
      const lv = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(exit_price > entry) AS wins FROM signal_history WHERE symbol = ? AND outcome IS NOT NULL').bind(s.symbol).first<{ n: number; wins: number | null }>();
      await maybeAlertCrypto(env, {
        symbol: s.symbol, price: sig.price, entry: sig.entry, target: sig.target, stop: sig.stopLoss, score: sig.score, agreement: sig.agreement,
        rsi: sig.indicators.rsi ?? null, patterns: [...sig.patterns.daily, ...sig.patterns.intraday], reasons: sig.reasons,
        usdidr: context?.usdidr?.price ?? null, marketTest: mt, live: lv ? { n: lv.n, wins: lv.wins ?? 0 } : null, prob,
      }, (sig.indicators.dailyEma20 ?? 0) > (sig.indicators.dailyEma50 ?? 0));
    } catch { /* notifikasi gagal tidak boleh menghentikan analisa */ }
  }
  const open = await env.DB.prepare(
    'SELECT id, generated_at, action, entry, target, stop_loss, factors FROM signal_history WHERE symbol = ? AND outcome IS NULL AND target IS NOT NULL',
  )
    .bind(s.symbol)
    .all<{ id: number; generated_at: number; action: string; entry: number; target: number; stop_loss: number; factors: string }>();
  const resolved = resolveOutcomes(open.results, intraday, (await dayProfile(env, s.market)).exitMode ?? 'fixed');
  for (const u of resolved) {
    stmts.push(env.DB.prepare('UPDATE signal_history SET outcome = ?, exit_price = ?, closed_at = ? WHERE id = ?').bind(u.outcome, u.exit, u.at, u.id));
  }
  // Sinyal bayangan yang sudah selesai: dinilai dengan aturan yang sama, lalu ikut dipelajari.
  const shOpen = await env.DB.prepare("SELECT id, generated_at, 'BUY' AS action, entry, target, stop_loss, factors FROM shadow_signals WHERE symbol = ? AND outcome IS NULL")
    .bind(s.symbol).all<{ id: number; generated_at: number; action: string; entry: number; target: number; stop_loss: number; factors: string }>().catch(() => ({ results: [] as any[] }));
  const shResolved = resolveOutcomes(shOpen.results, intraday, 'fixed');
  for (const u of shResolved) stmts.push(env.DB.prepare('UPDATE shadow_signals SET outcome = ?, exit_price = ?, closed_at = ? WHERE id = ?').bind(u.outcome, u.exit, u.at, u.id));
  const learnList = [
    ...resolved.map((u) => ({ u, h: open.results.find((x) => x.id === u.id)!, tag: '' })),
    ...shResolved.map((u) => ({ u, h: shOpen.results.find((x: any) => x.id === u.id)!, tag: ' (bayangan)' })),
  ];
  if (learnList.length) {
    // Belajar langsung dari hasil ini: bobot faktor saham ini & pasarnya disesuaikan saat itu juga (termasuk sinyal bayangan).
    const on = await loadOnline(env, [s.symbol, s.market]);
    let st = on.get(s.symbol) ?? emptyOnline(), mk = on.get(s.market) ?? emptyOnline();
    for (const { u, h, tag } of learnList) {
      if (!h?.entry) continue;
      const pts = (() => { try { return JSON.parse(h.factors || '{}').pts ?? {}; } catch { return {}; } })();
      const gross = ((h.action === 'BUY' ? u.exit - h.entry : h.entry - u.exit) / h.entry) * 100;
      const pnl = gross - ROUND_TRIP_FEE_PCT[s.market];
      const label = `${s.symbol} ${h.action === 'BUY' ? 'BELI' : 'JUAL'}${tag} ${u.outcome} ${pnl > 0 ? '+' : ''}${pnl.toFixed(2)}%`;
      st = applyOutcome(st, h.action as 'BUY' | 'SELL', pts, pnl, label);
      mk = applyOutcome(mk, h.action as 'BUY' | 'SELL', pts, pnl, label);
    }
    for (const [scope, v] of [[s.symbol, st], [s.market, mk]] as const) {
      const d = weightDiff(on.get(scope)?.adj ?? {}, v.adj, 0.005);
      if (d.length) stmts.push(changeStmt(env, { scope, kind: 'live', title: `${scope === s.market ? 'Pasar ' + scope : scope}: belajar dari hasil live (${v.last})`, ...describeDiff(d), result: `${v.n} hasil live, menang ${v.n ? Math.round((v.wins / v.n) * 100) : 0}%, total ${v.pnl}%` }));
      stmts.push(
        env.DB.prepare(
          `INSERT INTO online_weights (scope, adj, n, wins, pnl, last, updated_at) VALUES (?,?,?,?,?,?, datetime('now'))
           ON CONFLICT(scope) DO UPDATE SET adj = excluded.adj, n = excluded.n, wins = excluded.wins, pnl = excluded.pnl, last = excluded.last, updated_at = excluded.updated_at`,
        ).bind(scope, JSON.stringify(v.adj), v.n, v.wins, v.pnl, v.last),
      );
    }
  }
  stmts.push(...dropStmts);
  await env.DB.batch(stmts);
  return sig;
}

export interface IngestReport {
  processed: string[];
  errors: string[];
  fetches: number;
}

/**
 * @param force abaikan jam bursa (dipakai tombol "Refresh sekarang" di dashboard admin)
 */
/** Penjaga: mesin belajar CI harus berlatih tiap jam, dan data kripto (24 jam) harus selalu baru. Bila berhenti, kirim peringatan Telegram. */
/** Tiap jam: rangkum penurunan yang sudah lewat → per penyebab, berapa % harga lanjut turun. Dipakai untuk peringatan BELI dan halaman Perkembangan. */
/** Penilaian live perkiraan tren turun: berapa % titik terendah nyata masuk rentang perkiraan, dan selisih rata-ratanya. */
async function downLive(env: Env) {
  const r = await env.DB.prepare("SELECT market, pred, low_pct FROM drop_events WHERE pred IS NOT NULL AND low_pct IS NOT NULL AND at > strftime('%s','now','-180 days') LIMIT 3000").all<{ market: string; pred: string; low_pct: number }>();
  const out: Record<string, { n: number; inBand: number; mae: number; deeper: number }> = {};
  for (const e of r.results) {
    let p: any; try { p = JSON.parse(e.pred); } catch { continue; }
    const o = (out[e.market] ??= { n: 0, inBand: 0, mae: 0, deeper: 0 });
    o.n++; if (e.low_pct >= p.q25 && e.low_pct <= p.q75) o.inBand++; if (e.low_pct < p.q25) o.deeper++;
    o.mae += Math.abs(e.low_pct - p.q50);
  }
  for (const o of Object.values(out)) { o.inBand = Math.round((o.inBand / o.n) * 1000) / 10; o.deeper = Math.round((o.deeper / o.n) * 1000) / 10; o.mae = Math.round((o.mae / o.n) * 100) / 100; }
  return out;
}

/** Penilaian live tren pendek per pasar: % tren naik yang lanjut naik vs % tren turun yang lanjut turun (±1 & ±3 jam). */
async function trendLive(env: Env) {
  const r = await env.DB.prepare("SELECT market, dir, COUNT(*) AS n, SUM(CASE WHEN (dir = 'naik' AND r1 > 0) OR (dir = 'turun' AND r1 < 0) THEN 1 ELSE 0 END) AS c1, SUM(CASE WHEN (dir = 'naik' AND r3 > 0) OR (dir = 'turun' AND r3 < 0) THEN 1 ELSE 0 END) AS c3, AVG(r1) AS a1, AVG(r3) AS a3 FROM trend_calls WHERE r3 IS NOT NULL AND at > strftime('%s','now','-90 days') GROUP BY market, dir").all<any>();
  const out: any = {};
  for (const x of r.results) (out[x.market] ??= {})[x.dir] = { n: x.n, c1: Math.round((x.c1 / x.n) * 1000) / 10, c3: Math.round((x.c3 / x.n) * 1000) / 10, a1: Math.round(x.a1 * 1000) / 1000, a3: Math.round(x.a3 * 1000) / 1000 };
  return out;
}

/** Penilaian live trading harian/mingguan/bulanan: % arah yang tepat (yang teruji & semua analisa), per pasar & jangka. */
async function swingLive(env: Env) {
  const r = await env.DB.prepare("SELECT market, horizon, trusted, COUNT(*) AS n, SUM(CASE WHEN (dir = 'naik' AND ret > 0) OR (dir = 'turun' AND ret < 0) THEN 1 ELSE 0 END) AS okT, SUM(CASE WHEN (p >= 50 AND ret > 0) OR (p < 50 AND ret < 0) THEN 1 ELSE 0 END) AS okA, SUM(dir != 'netral') AS calls, AVG(CASE WHEN dir = 'naik' THEN ret END) AS avgNaik FROM swing_calls WHERE closed_at IS NOT NULL AND made_at > strftime('%s','now','-365 days') GROUP BY market, horizon, trusted").all<any>();
  const out: any = {};
  for (const x of r.results) {
    const o = ((out[x.market] ??= {})[x.horizon] ??= { n: 0, okA: 0, calls: 0, okT: 0, avgNaik: null });
    o.n += x.n; o.okA += x.okA;
    if (x.trusted) { o.calls += x.calls; o.okT += x.okT; o.avgNaik = x.avgNaik == null ? null : Math.round(x.avgNaik * 100) / 100; }
  }
  for (const m of Object.values<any>(out)) for (const o of Object.values<any>(m)) { o.all = o.n ? Math.round((o.okA / o.n) * 1000) / 10 : null; o.acc = o.calls ? Math.round((o.okT / o.calls) * 1000) / 10 : null; }
  return out;
}

export async function updateDropStats(env: Env) {
  const r = await env.DB.prepare("SELECT market, causes, after_pct FROM drop_events WHERE after_pct IS NOT NULL AND at > strftime('%s','now','-365 days') ORDER BY at DESC LIMIT 3000").all<{ market: string; causes: string; after_pct: number }>();
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('drop_stats', ?, ?)").bind(JSON.stringify({ ...causeStats(r.results), at: nowSec(), n: r.results.length, downLive: await downLive(env), trendLive: await trendLive(env), swingLive: await swingLive(env) }), nowSec()),
    env.DB.prepare("DELETE FROM drop_events WHERE at < strftime('%s','now','-400 days')"),
    env.DB.prepare("DELETE FROM trend_calls WHERE at < strftime('%s','now','-120 days')"),
    env.DB.prepare("DELETE FROM swing_calls WHERE made_at < strftime('%s','now','-400 days')"),
  ]);
}

async function watchdog(env: Env, rows: SymbolRow[]) {
  const lm = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'learning_meta'").first<{ data: string }>();
  const trainedAt = lm ? JSON.parse(lm.data).trainedAt : '';
  const ageH = trainedAt ? (Date.now() - Date.parse(trainedAt)) / 3600000 : 99;
  if (ageH > 2) await tgSystemAlert(env, 'learn', `Mesin belajar terakhir berlatih ${trainedAt ? Math.round(ageH) + ' jam lalu' : 'belum pernah'}. Biasanya terus-menerus (tiap ±6–15 menit). Cek GitHub → Actions → "Mesin belajar JTRADING" (mungkin jadwalnya dimatikan); belajar langsung dari sinyal live tetap berjalan.`);
  const crypto = rows.filter((r) => r.market === 'CRYPTO' && r.last_intraday_at);
  const newest = crypto.reduce((a, r) => Math.max(a, Date.parse(String(r.last_intraday_at).replace(' ', 'T') + 'Z')), 0);
  if (crypto.length && newest && Date.now() - newest > 45 * 60000) await tgSystemAlert(env, 'data', `Harga kripto tidak berhasil diperbarui selama ${Math.round((Date.now() - newest) / 60000)} menit. Sumber data mungkin sedang gangguan; JTRADING terus mencoba ulang tiap menit.`);
}

export async function runIngest(env: Env, force = false): Promise<IngestReport> {
  const report: IngestReport = { processed: [], errors: [], fetches: 0 };
  const markets = (['IDX', 'US', 'CRYPTO'] as Market[]).filter((m) => force || marketOpen(m));
  // Cron jalan tiap menit. Saat semua bursa saham tutup, cukup bekerja tiap 5 menit (hemat kuota gratis);
  // kripto (24 jam) tetap diperbarui, tiap koin paling cepat tiap ±4 menit.
  if (!force && !markets.some((m) => m !== 'CRYPTO') && new Date().getUTCMinutes() % 2 !== 0) return report;
  if (!force && !markets.length && new Date().getUTCMinutes() % 5 !== 0) return report;
  const rows = await env.DB.prepare(
    `SELECT symbol, name, market, last_intraday_at, last_daily_at, last_news_at, history_backfilled FROM symbols
     WHERE active = 1 ORDER BY COALESCE(last_intraday_at, '1970-01-01') ASC`,
  ).all<SymbolRow>();
  let batch = Number(env.BATCH_SIZE ?? 6);
  if (new Date().getUTCMinutes() % 15 === 0) await watchdog(env, rows.results).catch(() => {});
  if (new Date().getUTCMinutes() === 10) await updateDropStats(env).catch(() => {});
  try {
    const fw = await updateForeign(env);
    if (fw.fetched) {
      report.fetches++;
      batch = Math.min(batch, 2); // ringkasan BEI cukup berat diproses; kurangi saham di eksekusi ini
    }
    if (fw.error) report.errors.push(fw.error);
  } catch (e) {
    report.errors.push('asing: ' + String(e));
  }
  try {
    const lr = await syncLearning(env);
    if (lr.fetched) {
      report.fetches++;
      if (lr.stored) batch = Math.min(batch, 2);
    }
    if (lr.error) report.errors.push(lr.error);
  } catch (e) {
    report.errors.push('belajar: ' + String(e));
  }
  try {
    // Arsip bar 5 menit (setelah bursa tutup) supaya riwayat intraday terus bertambah.
    const ar = await archiveIntraday(env);
    report.fetches += ar.fetches;
    if (ar.stored) batch = Math.min(batch, 3);
    if (ar.error) report.errors.push(ar.error);
  } catch (e) {
    report.errors.push('arsip: ' + String(e));
  }
  try {
    report.fetches += await updateContext(env, force);
  } catch (e) {
    report.errors.push('konteks: ' + String(e));
  }
  const ctx = await getContext(env);

  let cost = 0;
  for (const s of rows.results) {
    if (cost >= batch || report.fetches >= FETCH_BUDGET - 3) break;
    const needIntraday = (markets.includes(s.market) && (s.market !== 'CRYPTO' || force || ageMin(s.last_intraday_at) >= 4)) || s.last_intraday_at === null;
    const needBackfill = !s.history_backfilled;
    const needDaily = needBackfill || ageMin(s.last_daily_at) > DAILY_EVERY_HOURS * 60;
    const needNews = ageMin(s.last_news_at) > NEWS_EVERY_MIN;
    if (!needIntraday && !needDaily && !needNews) continue;
    // Pengisian awal (60 hari data) jauh lebih berat, dihitung 3x.
    cost += s.last_intraday_at === null || needBackfill ? 3 : 1;
    try {
      const sets: string[] = [];
      if (needIntraday) {
        const last = await maxTs(env, s.symbol, '15m');
        const q = await fetchChart(s.symbol, '15m', last ? '2d' : '60d');
        report.fetches++;
        // Bar terakhir bisa belum selesai; tetap disimpan (REPLACE) dan akan ditimpa saat update berikutnya.
        await insertBars(env, s.symbol, '15m', q.bars.filter((b) => b.ts >= last));
        sets.push("last_intraday_at = datetime('now')");
      }
      if (needDaily) {
        const last = needBackfill ? 0 : await maxTs(env, s.symbol, '1d');
        // Riwayat harian 5 tahun diambil sekali, setelah itu cukup 1 bulan terakhir.
        const q = await fetchChart(s.symbol, '1d', needBackfill ? '5y' : '1mo');
        report.fetches++;
        await insertBars(env, s.symbol, '1d', q.bars.filter((b) => b.ts >= last));
        sets.push("last_daily_at = datetime('now')");
        if (needBackfill) sets.push('history_backfilled = 1');
      }
      if (needNews) {
        try {
          const items = await fetchNews(s.symbol, s.name, s.market);
          report.fetches++;
          if (items.length) {
            await env.DB.batch(
              items.map((n) =>
                env.DB.prepare('INSERT OR IGNORE INTO news_items (symbol, title, url, source, published_at, sentiment) VALUES (?,?,?,?,?,?)')
                  .bind(s.symbol, n.title, n.url, n.source, n.publishedAt, n.sentiment),
              ),
            );
          }
        } catch (e) {
          report.errors.push(String(e));
        }
        sets.push("last_news_at = datetime('now')");
      }
      if (sets.length) await env.DB.prepare(`UPDATE symbols SET ${sets.join(', ')} WHERE symbol = ?`).bind(s.symbol).run();
      await analyzeSymbol(env, s, ctx);
      report.processed.push(s.symbol);
    } catch (e) {
      report.errors.push(`${s.symbol}: ${String(e)}`);
      // Jangan macet: saham yang gagal digilir ke belakang antrian, dicoba lagi di putaran berikutnya.
      await env.DB.prepare("UPDATE symbols SET last_intraday_at = datetime('now') WHERE symbol = ?").bind(s.symbol).run().catch(() => {});
    }
  }

  // Bersihkan data lama supaya tetap di bawah kuota D1 gratis.
  if (new Date().getUTCMinutes() === 7) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM price_bars WHERE interval = '15m' AND ts < ?").bind(nowSec() - 90 * 86400),
      env.DB.prepare('DELETE FROM news_items WHERE published_at < ?').bind(nowSec() - 30 * 86400),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')"),
    ]);
  }
  return report;
}
