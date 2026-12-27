// Pelatihan harian mesin belajar JTRADING, dijalankan GitHub Actions (gratis untuk repo publik)
// karena Worker Cloudflare gratis dibatasi CPU 10 ms. Hasilnya (bobot faktor per saham + hasil uji
// walk-forward) ditulis ke JSON; Worker JTRADING mengambilnya dan langsung memakainya.
// Pemakaian: node --experimental-strip-types scripts/learn-ci.ts <file-output>
import { writeFileSync } from 'node:fs';
import type { Bar } from '../src/analysis/indicators.ts';
import { learnWeights } from '../src/analysis/learn.ts';
import { MAIN_PLAN, PROFILES, backtest } from '../src/analysis/signal.ts';
import { STRICT } from '../src/analysis/strict.ts';
import { tuneStrict, type TuneInput } from '../src/analysis/tune.ts';
import { UNIVERSE } from '../src/scanner.ts';
import { learnDaily } from '../src/analysis/dailylearn.ts';
import { filterGrid, type EntryFilters } from '../src/analysis/filters.ts';
import { calibrate } from '../src/analysis/calibrate.ts';
import { searchSymbol } from '../src/analysis/persymbol.ts';
import { trainMarket } from '../src/analysis/ml.ts';
import { trainDownside } from '../src/analysis/downside.ts';
import { trainShortTrend } from '../src/analysis/shorttrend.ts';
import { trainSwing } from '../src/analysis/swing.ts';
import { METHOD_IDS, stat, testEnsemble, testMethod, type MethodId, type MTrade } from '../src/analysis/methods.ts';
import { targetStats } from '../src/analysis/targets.ts';
import { exchangeSlot, WEEKDAYS } from '../src/analysis/today.ts';

const SERVER = process.env.JTRADING_SERVER_URL ?? 'https://trading-analisa.muchlis7771.workers.dev';
const out = process.argv[2] ?? 'latest.json';

async function chart(symbol: string, interval: string, range: string): Promise<Bar[]> {
  // range "max" via period1 supaya tetap bar HARIAN (range=max dari Yahoo memberi bar bulanan).
  const span = range === 'max' ? `period1=946684800&period2=${Math.floor(Date.now() / 1000)}` : `range=${range}`;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&${span}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; jtrading-learn/1.0)' } });
  if (!res.ok) throw new Error(`${symbol} ${interval}: HTTP ${res.status}`);
  const r = (await res.json() as any).chart.result[0];
  const q = r.indicators.quote[0];
  return (r.timestamp ?? [])
    .map((ts: number, i: number) => ({ ts, open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume[i] ?? 0 }))
    .filter((b: Bar) => b.open != null && b.close != null && b.high != null && b.low != null);
}

const symbols: { symbol: string; market: 'IDX' | 'US' | 'CRYPTO' }[] = await (await fetch(SERVER + '/api/public/symbols')).json() as any;
/** Arsip 5 menit dari JTRADING (terus bertambah tiap hari) -> bar 15 menit, digabung dengan 60 hari dari Yahoo. */
async function archive15m(symbol: string): Promise<Bar[]> {
  try {
    const res = await fetch(`${SERVER}/api/public/archive/${encodeURIComponent(symbol)}?days=1000`);
    if (!res.ok) return [];
    const j: any = await res.json();
    const out: Bar[] = [];
    for (const d of j.days ?? []) {
      const [t0s, rest] = String(d.bars).split('|');
      if (!rest) continue;
      const bars = rest.split(';').map((r: string) => { const [m, o, h, l, c, v] = r.split(',').map(Number); return { ts: Number(t0s) + m * 60, open: o, high: h, low: l, close: c, volume: v }; });
      for (const b of bars) {
        const k = Math.floor(b.ts / 900) * 900;
        const last = out[out.length - 1];
        if (last && last.ts === k) { last.high = Math.max(last.high, b.high); last.low = Math.min(last.low, b.low); last.close = b.close; last.volume += b.volume; }
        else out.push({ ...b, ts: k });
      }
    }
    return out;
  } catch { return []; }
}
const merge = (a: Bar[], b: Bar[]) => { const m = new Map<number, Bar>(); for (const x of a) m.set(x.ts, x); for (const x of b) m.set(x.ts, x); return [...m.values()].sort((x, y) => x.ts - y.ts); };

const results: Record<string, unknown> = {};
const tally: Record<'day' | 'hour', Record<'n' | 'k' | 'nd' | 'kd', number[]>> = { day: { n: [0, 0, 0], k: [0, 0, 0], nd: [0, 0, 0], kd: [0, 0, 0] }, hour: { n: [0, 0, 0], k: [0, 0, 0], nd: [0, 0, 0], kd: [0, 0, 0] } }; // [transaksi, menang, total %]
const add = (t: number[], r: { trades: number; wins: number; totalPnlPct: number }) => { t[0] += r.trades; t[1] += r.wins; t[2] += r.totalPnlPct; };
const pick = (r: any) => ({ trades: r.trades, wins: r.wins, winRate: r.winRate, totalPnlPct: r.totalPnlPct, maxDrawdownPct: r.maxDrawdownPct });
let failed = 0;
const pool: Record<'day' | 'hour', Record<'IDX' | 'US' | 'CRYPTO', TuneInput[]>> = { day: { IDX: [], US: [], CRYPTO: [] }, hour: { IDX: [], US: [], CRYPTO: [] } };
// Indeks & VIX riwayat penuh untuk menandai kondisi pasar (krisis, bergejolak, tren turun, normal).
const [jkse, gspc, vix, btcFull] = await Promise.all([chart('^JKSE', '1d', 'max'), chart('^GSPC', '1d', 'max'), chart('^VIX', '1d', 'max'), chart('BTC-USD', '1d', 'max')]);
const indexOf = (m: 'IDX' | 'US' | 'CRYPTO') => (m === 'IDX' ? jkse : m === 'CRYPTO' ? btcFull : gspc);
console.log(`indeks: JKSE ${jkse.length} hari, S&P ${gspc.length} hari, VIX ${vix.length} hari`);
const targets: Record<string, any> = {};
// Bobot yang sedang dipakai (juara) dari hasil latihan sebelumnya, untuk diadu dengan bobot baru.
const prevWeights: Record<string, any> = {};
try {
  const pr = await fetch(`https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY ?? 'muchlis7771-svg/trading-analisa'}/data/learning/latest.json`, { headers: { 'User-Agent': 'jtrading-ci' } });
  if (pr.ok) { const pj: any = await pr.json(); for (const [k, v] of Object.entries<any>(pj.results ?? {})) if (v?.accepted && v.weights && Object.keys(v.weights).length) prevWeights[k] = v.weights; }
  console.log(`juara sebelumnya: ${Object.keys(prevWeights).length} aset`);
} catch (e) { console.error('juara', String(e)); }
const symbolMethods: Record<string, any> = {};
const downPool: Record<string, { intra: Bar[][]; daily: Bar[][] }> = { IDX: { intra: [], daily: [] }, US: { intra: [], daily: [] }, CRYPTO: { intra: [], daily: [] } };
for (const s of symbols) {
  try {
    const [yahoo15, full, arch] = await Promise.all([chart(s.symbol, '15m', '60d'), chart(s.symbol, '1d', 'max'), archive15m(s.symbol)]);
    const intraday = merge(arch, yahoo15);
    const daily = full.slice(-520);
    downPool[s.market]?.intra.push(intraday); downPool[s.market]?.daily.push(full.slice(-2600));
    const r: any = learnWeights(intraday, daily, s.market, PROFILES.day, prevWeights[s.symbol] ?? null);
    try { const ts = targetStats(intraday, s.market); if (ts) { targets[s.symbol] = ts; console.log(`  CUAN ${s.symbol}: ` + ['2', '3', '5'].map((x) => `+${x}% ${ts.rows[x].all.p}% (uji ${ts.rows[x].test.p}%)`).join(' | ')); } } catch (e) { console.error('cuan', s.symbol, String(e)); }
    try {
      const sm = searchSymbol(intraday, daily, s.market);
      symbolMethods[s.symbol] = sm;
      console.log(`  KHUSUS ${s.symbol} [${sm.character.label}]: ${sm.best ? `${sm.best.id} k${sm.best.k} rr${sm.best.rr} latih ${sm.best.train.trades}x ${sm.best.train.winRate}% ${sm.best.train.exp}% | uji ${sm.best.test.trades}x ${sm.best.test.winRate}% ${sm.best.test.exp}%` : '-'} → ${sm.accepted ? 'DIPAKAI' : 'tidak'} (${sm.why})`);
    } catch (e) { console.error('khusus', s.symbol, String(e)); }
    const d = learnDaily(full, indexOf(s.market), vix, s.market);
    if (r) {
      if (d) r.daily = d;
      // Mode Ketat vs biasa (60 hari): 5 jam–1 hari (bar 15 menit) dan ±1 jam (bar 5 menit).
      const w = r.accepted ? r.weights : undefined;
      const y5 = await chart(s.symbol, '5m', '60d').catch(() => [] as Bar[]);
      const st: any = { day: { normal: pick(backtest(yahoo15, daily, s.market, PROFILES.day, undefined, { weights: w })), strict: pick(backtest(yahoo15, daily, s.market, PROFILES.day, undefined, { weights: w, strict: STRICT })), delayed: pick(backtest(yahoo15, daily, s.market, PROFILES.day, undefined, { weights: w, strict: STRICT, delayBars: 1, fillBars: 2 })), normalDelayed: pick(backtest(yahoo15, daily, s.market, PROFILES.day, undefined, { weights: w, delayBars: 1, fillBars: 2 })) } };
      if (y5.length > 200) st.hour = { normal: pick(backtest(y5, daily, s.market, PROFILES.hour, undefined, { weights: w })), strict: pick(backtest(y5, daily, s.market, PROFILES.hour, undefined, { weights: w, strict: STRICT })), delayed: pick(backtest(y5, daily, s.market, PROFILES.hour, undefined, { weights: w, strict: STRICT, delayBars: 3, fillBars: 6 })), normalDelayed: pick(backtest(y5, daily, s.market, PROFILES.hour, undefined, { weights: w, delayBars: 3, fillBars: 6 })) };
      r.strict = st;
      pool.day[s.market].push({ bars: yahoo15, daily, weights: w });
      if (y5.length > 200) pool.hour[s.market].push({ bars: y5, daily, weights: w });
      for (const h of ['day', 'hour'] as const) if (st[h]) { add(tally[h].n, st[h].normal); add(tally[h].k, st[h].strict); add(tally[h].nd, st[h].normalDelayed); add(tally[h].kd, st[h].delayed); }
      console.log(`  ketat ${s.symbol}: 1 hari biasa ${st.day.normal.trades}x ${st.day.normal.winRate}% ${st.day.normal.totalPnlPct}% | ketat ${st.day.strict.trades}x ${st.day.strict.winRate}% ${st.day.strict.totalPnlPct}%` +
        (st.hour ? ` || 1 jam biasa ${st.hour.normal.trades}x ${st.hour.normal.winRate}% ${st.hour.normal.totalPnlPct}% | ketat ${st.hour.strict.trades}x ${st.hour.strict.winRate}% ${st.hour.strict.totalPnlPct}%` : ''));
      results[s.symbol] = r;
      console.log(s.symbol, r.accepted ? 'DIPAKAI' : 'standar', JSON.stringify(r.test.base), '->', JSON.stringify(r.test.learned),
        d ? `| ${d.years} th, kondisi ${d.currentRegime}, harian ${d.accepted ? 'DIPAKAI' : 'standar'} ${d.test.baseAcc}% -> ${d.test.newAcc}%` : '');
    }
  } catch (e) {
    failed++;
    console.error(s.symbol, String(e));
  }
  await new Promise((res) => setTimeout(res, 800));
}
// Data tambahan: semua saham di daftar pemindai (±70) ikut dipakai untuk menyetel aturan pasar,
// supaya mesin belajar dari lebih banyak pola, bukan hanya 20 saham yang dipantau.
const active = new Set(symbols.map((s) => s.symbol));
let extra = 0;
for (const m of ['IDX', 'US', 'CRYPTO'] as const)
  for (const sym of UNIVERSE[m]) {
    if (active.has(sym)) continue;
    try {
      const [b15, b5, d1] = await Promise.all([chart(sym, '15m', '60d'), chart(sym, '5m', '60d'), chart(sym, '1d', '2y')]);
      if (b15.length > 200 && d1.length > 200) { pool.day[m].push({ bars: b15, daily: d1 }); extra++; }
      if (b5.length > 200 && d1.length > 200) pool.hour[m].push({ bars: b5, daily: d1 });
    } catch (e) { console.error('tambahan', sym, String(e)); }
    await new Promise((res) => setTimeout(res, 500));
  }
console.log(`data setelan: ${pool.day.IDX.length} saham IDX, ${pool.day.US.length} saham AS, ${pool.day.CRYPTO.length} kripto (${extra} tambahan dari daftar pemindai)`);

// Mesin menyetel sendiri aturan Mode Ketat per pasar & horizon (data tertunda 15 menit + antrian beli).
const strictRules: any = { day: {}, hour: {} };
for (const h of ['day', 'hour'] as const)
  for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
    if (pool[h][m].length < 3) continue;
    const t = tuneStrict(pool[h][m], m, h === 'day' ? PROFILES.day : PROFILES.hour, h === 'day' ? { delayBars: 1, fillBars: 2 } : { delayBars: 3, fillBars: 6 }, Math.max(15, pool[h][m].length));
    strictRules[h][m] = { rules: t.rules, accepted: t.accepted, tried: t.tried, train: t.train, test: t.test };
    const f = (x: any) => `${x.trades}x menang ${x.trades ? Math.round((x.wins / x.trades) * 100) : 0}% total ${x.pnl}% (rata² ${x.exp ?? '–'}%)`;
    console.log(`SETEL ${h} ${m}: ${t.accepted ? 'ATURAN BARU DIPAKAI' : 'tetap standar'} | uji data baru: standar ${f(t.test.standard)} -> terpilih ${f(t.test.chosen)} | aturan ${JSON.stringify({ ...t.rules, minDailyValue: undefined })}`);
  }
// Mesin menyetel sendiri jarak stop-loss & target (berbasis gejolak harian/ATR), diuji dengan data tertunda.
let riskParams: any = null;
// Saham (IDX+AS) disetel bersama; kripto disetel terpisah dengan datanya sendiri (gejolaknya beda).
function tuneRisk(items: (TuneInput & { m: 'IDX' | 'US' | 'CRYPTO' })[], label: string) {
  let riskParams: any = null;
  const evalP = (frac: number, rr: number, part: 'train' | 'test', exitMode: 'fixed' | 'partial' | 'trail' = 'fixed') => {
    let t = 0, w = 0, p = 0, tg = 0;
    for (const it of items) {
      if (it.bars.length < 100) continue;
      const cut = it.bars[Math.floor(it.bars.length * 0.6)].ts;
      const r = backtest(it.bars, it.daily, it.m, { ...PROFILES.day, dailyAtrFrac: frac, rewardRisk: rr }, undefined, { weights: it.weights, delayBars: 1, fillBars: 2, exitMode, ...(part === 'train' ? { toTs: cut } : { fromTs: cut }) });
      t += r.trades; w += r.wins; p += r.totalPnlPct; tg += r.targets ?? 0;
    }
    return { trades: t, winRate: t ? Math.round((w / t) * 1000) / 10 : 0, targetRate: t ? Math.round((tg / t) * 1000) / 10 : 0, pnl: Math.round(p * 100) / 100, exp: t ? Math.round((p / t) * 1000) / 1000 : null };
  };
  let best = { frac: 0.4, rr: 1.5, exit: 'fixed' as 'fixed' | 'partial' | 'trail' }, bestTrain = evalP(0.4, 1.5, 'train');
  const std = bestTrain;
  const cands: { frac: number; rr: number; exit: 'fixed' | 'partial' | 'trail'; r: ReturnType<typeof evalP> }[] = [];
  for (const frac of [0.4, 0.55, 0.7, 0.85, 1.0]) for (const rr of [0.8, 1.0, 1.2, 1.5, 2]) for (const exit of ['fixed', 'partial', 'trail'] as const) {
    const r = evalP(frac, rr, 'train', exit);
    cands.push({ frac, rr, exit, r });
    if (r.trades >= 50 && r.exp !== null && (bestTrain.exp === null || r.exp > bestTrain.exp)) { best = { frac, rr, exit }; bestTrain = r; }
  }
  // Pengguna ingin target lebih sering tercapai: di antara setelan yang hasil latihnya hampir sama baiknya
  // (selisih rata-rata ≤0,02% per transaksi), pilih yang paling sering kena target. Tetap harus lolos uji data baru.
  const topExp = bestTrain.exp;
  for (const c of cands)
    if (c.r.trades >= 50 && c.r.exp !== null && topExp !== null && c.r.exp >= topExp - 0.02 && c.r.targetRate >= bestTrain.targetRate + 5) { best = { frac: c.frac, rr: c.rr, exit: c.exit }; bestTrain = c.r; }
  for (const c of cands.filter((c) => c.frac === 0.4)) console.log(`  latih ${c.rr}R ${c.exit}: ${JSON.stringify(c.r)}`);
  const stdTest = evalP(0.4, 1.5, 'test'), bestTest = evalP(best.frac, best.rr, 'test', best.exit);
  for (const rr of [0.8, 1.0, 1.2, 1.5]) for (const exit of ['fixed', 'partial'] as const) console.log(`  TARGET ${rr}R ${exit}: uji data baru ${JSON.stringify(evalP(0.4, rr, 'test', exit))}`);
  for (const exit of ['fixed', 'partial', 'trail'] as const) console.log(`  cara keluar ${exit} (standar jarak): uji data baru ${JSON.stringify(evalP(0.4, 1.5, 'test', exit))}`);
  const accepted = (best.frac !== 0.4 || best.rr !== 1.5 || best.exit !== 'fixed') && bestTest.trades >= 30 && bestTest.exp !== null && stdTest.exp !== null && (bestTest.exp > stdTest.exp + 0.05 || bestTest.winRate >= stdTest.winRate + 2) && bestTest.exp >= stdTest.exp && bestTest.pnl >= stdTest.pnl;
  // (dipakai juga bila hasil sama/lebih baik tetapi persentase menang naik ≥2 poin: lebih sering untung, risiko sama)
  riskParams = { accepted, dailyAtrFrac: accepted ? best.frac : 0.4, rewardRisk: accepted ? best.rr : 1.5, exitMode: accepted ? best.exit : 'fixed', test: { standard: stdTest, chosen: bestTest }, train: { standard: std, chosen: bestTrain }, candidate: best };
  console.log(`SETEL STOP/TARGET ${label}: ${accepted ? 'DIPAKAI' : 'tetap standar'} kandidat ${JSON.stringify(best)} | uji data baru: standar ${JSON.stringify(stdTest)} -> ${JSON.stringify(bestTest)}`);
  return riskParams;
}
riskParams = tuneRisk([...pool.day.IDX.map((x) => ({ ...x, m: 'IDX' as const })), ...pool.day.US.map((x) => ({ ...x, m: 'US' as const }))], 'SAHAM');
if (pool.day.CRYPTO.length >= 3) { try { riskParams.CRYPTO = tuneRisk(pool.day.CRYPTO.map((x) => ({ ...x, m: 'CRYPTO' as const })), 'KRIPTO'); } catch (e) { console.error('risk kripto', String(e)); } }
// Mesin menguji filter masuk tambahan: tren indeks, jam sesi, harga di atas pembukaan.
// Dipilih di 60% data awal, dipakai live hanya bila juga lebih baik di 40% data terakhir.
let entryFilters: any = null;
try {
  const index: Record<'IDX' | 'US' | 'CRYPTO', Bar[]> = { IDX: await chart('^JKSE', '1d', '2y'), US: await chart('^GSPC', '1d', '2y'), CRYPTO: btcFull.slice(-800) };
  const rp = riskParams?.accepted ? { dailyAtrFrac: riskParams.dailyAtrFrac, rewardRisk: riskParams.rewardRisk, exitMode: riskParams.exitMode } : { dailyAtrFrac: 0.4, rewardRisk: 1.5, exitMode: 'fixed' };
  entryFilters = {};
  for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
    const items = pool.day[m].filter((x) => x.bars.length >= 100);
    if (items.length < 3) continue;
    const evalF = (f: EntryFilters | null, part: 'train' | 'test') => {
      let t = 0, w = 0, p = 0;
      for (const it of items) {
        const cut = it.bars[Math.floor(it.bars.length * 0.6)].ts;
        const r = backtest(it.bars, it.daily, m, { ...PROFILES.day, dailyAtrFrac: rp.dailyAtrFrac, rewardRisk: rp.rewardRisk }, undefined, { weights: it.weights, delayBars: 1, fillBars: 2, exitMode: rp.exitMode as any, filters: f, index: index[m], ...(part === 'train' ? { toTs: cut } : { fromTs: cut }) });
        t += r.trades; w += r.wins; p += r.totalPnlPct;
      }
      return { trades: t, winRate: t ? Math.round((w / t) * 1000) / 10 : 0, pnl: Math.round(p * 100) / 100, exp: t ? Math.round((p / t) * 1000) / 1000 : null };
    };
    const std = evalF(null, 'train');
    let best: EntryFilters | null = null, bestTrain = std;
    for (const f of filterGrid()) {
      const r = evalF(f, 'train');
      console.log(`  filter ${m} ${JSON.stringify(f)}: latih ${JSON.stringify(r)}`);
      if (r.trades >= 40 && r.exp !== null && (bestTrain.exp === null || r.exp > bestTrain.exp)) { best = f; bestTrain = r; }
    }
    const stdTest = evalF(null, 'test'), bestTest = best ? evalF(best, 'test') : stdTest;
    const accepted = !!best && bestTest.trades >= 25 && bestTest.exp !== null && stdTest.exp !== null && bestTest.exp > stdTest.exp + 0.05 && bestTest.pnl >= stdTest.pnl;
    entryFilters[m] = { accepted, filters: accepted ? best : null, candidate: best, train: { standard: std, chosen: bestTrain }, test: { standard: stdTest, chosen: bestTest } };
    console.log(`SETEL FILTER ${m}: ${accepted ? 'DIPAKAI' : 'tetap standar'} ${JSON.stringify(best)} | uji data baru: standar ${JSON.stringify(stdTest)} -> ${JSON.stringify(bestTest)}`);
  }
} catch (e) { console.error('filter', String(e)); }
// Uji aturan order yang dipakai live (stop ATR/swing low, target bersih >= 2x setelah biaya): swing 1–5 hari & intraday (yang utama per pasar: MAIN_PLAN),
// di 40% data terakhir, data tertunda. Hasil inilah yang menentukan gerbang BELI per pasar di Worker.
const planTests: any = {};
for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
  planTests[m] = {};
  for (const h of ['swing', 'day'] as const) {
    let t = 0, w = 0, p = 0, ex = 0;
    for (const it of pool.day[m]) {
      if (it.bars.length < 200) continue;
      const cut = it.bars[Math.floor(it.bars.length * 0.6)].ts;
      const r = backtest(it.bars, it.daily, m, PROFILES[h], undefined, { weights: it.weights, delayBars: 1, fillBars: 2, fromTs: cut });
      t += r.trades; w += r.wins; p += r.totalPnlPct; ex += r.expired ?? 0;
    }
    planTests[m][h] = { trades: t, winRate: t ? Math.round((w / t) * 1000) / 10 : 0, exp: t ? Math.round((p / t) * 1000) / 1000 : null, expired: t ? Math.round((ex / t) * 1000) / 10 : 0 };
    console.log(`UJI ATURAN ORDER ${m} ${h}: ${JSON.stringify(planTests[m][h])}`);
  }
}
// Kalibrasi peluang per pasar & horizon: % sinyal BELI per kelompok skor yang untung setelah biaya (uji 40% terakhir).
const calibration: any = {};
try {
  const rp = riskParams?.accepted ? { dailyAtrFrac: riskParams.dailyAtrFrac, rewardRisk: riskParams.rewardRisk, exitMode: riskParams.exitMode } : { dailyAtrFrac: 0.4, rewardRisk: 1.5, exitMode: 'fixed' };
  for (const h of ['swing', 'day', 'hour'] as const) {
    calibration[h] = {};
    for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
      const train: any[] = [], test: any[] = [];
      for (const it of pool[h === 'hour' ? 'hour' : 'day'][m]) {
        if (it.bars.length < 100) continue;
        const cut = it.bars[Math.floor(it.bars.length * 0.6)].ts;
        const log: any[] = [];
        backtest(it.bars, it.daily, m, h === MAIN_PLAN[m] || h === 'swing' ? PROFILES[h] : { ...PROFILES[h], dailyAtrFrac: rp.dailyAtrFrac, rewardRisk: rp.rewardRisk }, undefined,
          { weights: it.weights, delayBars: h === 'hour' ? 3 : 1, fillBars: h === 'hour' ? 6 : 2, exitMode: h === MAIN_PLAN[m] || h === 'swing' ? 'fixed' : (rp.exitMode as any), log });
        for (const x of log) (x.ts < cut ? train : test).push(x);
      }
      if (train.length + test.length < 40) continue;
      calibration[h][m] = calibrate(train, test);
      if (h === 'day') {
        // Hasil uji per jam & per hari (dipakai halaman Akurasi selagi hasil live belum ada).
        const grp = (key: (x: any) => string) => {
          const g = new Map<string, number[]>();
          for (const x of [...train, ...test]) { const k = key(x); const a = g.get(k) ?? [0, 0, 0, 0]; a[0]++; if (x.pnl > 0) a[1]++; if (x.target) a[2]++; a[3] += x.pnl; g.set(k, a); }
          return [...g.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, a]) => ({ key: k, n: a[0], winRate: Math.round((a[1] / a[0]) * 1000) / 10, target: a[2], totalPnl: Math.round(a[3] * 100) / 100 }));
        };
        calibration.breakdown ??= {};
        calibration.breakdown[m] = {
          byHour: grp((x) => String(exchangeSlot(x.ts, m).hour).padStart(2, '0') + '.00'),
          byWeekday: grp((x) => exchangeSlot(x.ts, m).weekday + ' ' + WEEKDAYS[exchangeSlot(x.ts, m).weekday]).map((r) => ({ ...r, key: r.key.slice(2) })),
        };
      }
      console.log(`PELUANG ${h} ${m}: ` + calibration[h][m].map((b: any) => `skor ${b.min}..${b.max}: uji ${b.n}x menang ${b.winRate}% (latih ${b.trainN}x ${b.trainWin}%) rata² ${b.exp}%`).join(' | '));
    }
  }
} catch (e) { console.error('kalibrasi', String(e)); }
// Metode analisa lain + gabungan: tiap metode diuji per pasar (latih 60% / uji 40%). Gabungan hanya memakai
// metode yang untung di data latih; dipakai live hanya bila juga untung di data uji (>= 30 transaksi).
const methods: any = {};
try {
  for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
    const items = pool.day[m].filter((x) => x.bars.length >= 200);
    if (items.length < 3) continue;
    const split = (f: (b: Bar[]) => MTrade[]) => {
      const tr: MTrade[] = [], te: MTrade[] = [];
      for (const it of items) { const cut = it.bars[Math.floor(it.bars.length * 0.6)].ts; for (const t of f(it.bars)) (t.ts < cut ? tr : te).push(t); }
      return { train: stat(tr), test: stat(te) };
    };
    const per: any = {};
    for (const id of METHOD_IDS) {
      per[id] = split((b) => testMethod(id, b, m));
      console.log(`  METODE ${m} ${id}: latih ${JSON.stringify(per[id].train)} | uji ${JSON.stringify(per[id].test)}`);
    }
    const good = METHOD_IDS.filter((id) => per[id].train.trades >= 30 && per[id].train.exp > 0).sort((a, b) => per[b].train.exp - per[a].train.exp);
    let ens: any = null;
    for (const votes of [1, 2]) {
      if (good.length < votes) continue;
      const r = split((b) => testEnsemble(good, b, m, votes));
      console.log(`  GABUNGAN ${m} ${votes} suara dari [${good.join(',')}]: latih ${JSON.stringify(r.train)} | uji ${JSON.stringify(r.test)}`);
      if (r.train.trades >= 30 && r.train.exp > 0 && (!ens || r.train.exp > ens.train.exp)) ens = { votes, ...r };
    }
    const accepted = !!ens && ens.test.trades >= 30 && ens.test.exp > 0;
    methods[m] = { accepted, ids: accepted ? good : [], votes: ens?.votes ?? null, train: ens?.train ?? null, test: ens?.test ?? null, per };
    console.log(`SETEL METODE ${m}: ${accepted ? 'DIPAKAI' : 'tidak dipakai'} [${good.join(',')}] ${ens ? `${ens.votes} suara, uji ${JSON.stringify(ens.test)}` : '(tidak ada metode untung di data latih)'}`);
  }
} catch (e) { console.error('metode', String(e)); }
// Machine learning: regresi linear/logistik, SVM, Decision Tree, Random Forest, KNN, LSTM + Ensemble per pasar.
const ml: any = {};
for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
  try {
    const t0 = Date.now();
    const r = trainMarket(pool.day[m].map((x) => x.bars), m, (x) => console.log(x));
    if (r) { ml[m] = r; console.log(`SETEL ML ${m}: ${r.chosen ? 'DIPAKAI ' + r.chosen : 'tidak ada model lolos'} (${r.samples.train} latih / ${r.samples.test} uji, ${Date.now() - t0} ms)`); }
  } catch (e) { console.error('ml', m, String(e)); }
}
// Tren turun: seberapa jauh lagi & berapa lama sampai dasar, per pasar.
const downside: any = {};
for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
  try {
    const r = trainDownside(downPool[m].intra, downPool[m].daily, m);
    downside[m] = r;
    for (const [k, v] of Object.entries<any>(r)) if (v) console.log(`SETEL TURUN ${m} ${k}: ${v.trained} kejadian, median lanjut turun ${v.base.q50}% (rentang ${v.base.q25}..${v.base.q75}%), dasar ±${v.base.t50} ${v.unit} | uji ${v.test?.n}x, masuk rentang ${v.test?.coverage}%, selisih ${v.test?.mae}% vs patokan ${v.test?.baseMae}%, waktu ${v.test?.tMae} vs ${v.test?.baseTMae} → ${v.accepted ? 'PER KEADAAN' : 'patokan'}`);
  } catch (e) { console.error('turun', m, String(e)); }
}
// Tren jangka pendek (±1 jam & ±3 jam), naik dan turun dinilai sama.
const shortTrend: any = {};
for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
  try {
    const r = trainShortTrend(downPool[m].intra);
    if (!r) continue;
    shortTrend[m] = r;
    for (const h of r.horizons) console.log(`SETEL TREN ${m} ${h * 15} menit: uji naik lanjut ${r.compare[h].naik.cont}% (${r.compare[h].naik.n}x, rata ${r.compare[h].naik.avg}%) | turun lanjut ${r.compare[h].turun.cont}% (${r.compare[h].turun.n}x, rata ${r.compare[h].turun.avg}%) | dipercaya: ${Object.entries<any>(r.keys[h]).filter(([, v]) => v.trusted).map(([k]) => k).join(',') || '-'}`);
  } catch (e) { console.error('tren', m, String(e)); }
}
// Trading harian / mingguan / bulanan (grafik harian), terpisah dari sinyal live.
const swing: any = {};
for (const m of ['IDX', 'US', 'CRYPTO'] as const) {
  try {
    const r = trainSwing(downPool[m].daily, m);
    if (!r) continue;
    swing[m] = r;
    for (const [h, v] of Object.entries<any>(r.h)) console.log(`SETEL SWING ${m} ${h}: uji ${v.test.calls} panggilan, tepat ${v.test.acc}% (patokan selalu-naik ${v.test.base}%), cakupan ${v.test.coverage}%, rata naik ${v.test.avgNaik}% | dipercaya: ${Object.entries<any>(v.keys).filter(([, k]) => k.trusted).map(([k, x]) => `${k}=${x.call} ${x.testAcc}%`).join(', ') || '-'}`);
  } catch (e) { console.error('swing', m, String(e)); }
}
writeFileSync(out, JSON.stringify({ trainedAt: new Date().toISOString(), swing, shortTrend, downside, ml, results, strictRules, riskParams, entryFilters, planTests, calibration, methods, targets, symbolMethods }));
for (const h of ['day', 'hour'] as const) {
  const f = (t: number[]) => `${t[0]} transaksi, menang ${t[0] ? Math.round((t[1] / t[0]) * 1000) / 10 : 0}%, total ${Math.round(t[2] * 10) / 10}%`;
  console.log(`RINGKASAN ${h === 'day' ? '5 jam-1 hari' : '±1 jam'}: biasa ${f(tally[h].n)} | KETAT ${f(tally[h].k)} | biasa+tunda15 ${f(tally[h].nd)} | KETAT+tunda15 ${f(tally[h].kd)}`);
}
console.log(`selesai: ${Object.keys(results).length} saham, gagal ${failed}`);
if (!Object.keys(results).length) process.exit(1);
