// Menyimpan hasil mesin belajar (dari GitHub Actions harian atau dari browser headadmin).
import { FACTOR_CATS } from './analysis/signal.ts';
import { type Env, HttpError, nowSec } from './lib/http.ts';
import { METHOD_IDS } from './analysis/methods.ts';
import { MODEL_NAMES, type ModelId } from './analysis/ml.ts';
const MODEL_IDS = Object.keys(MODEL_NAMES);
import { changeStmt, marketChanges, symbolChange, type Change } from './evolution.ts';

const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const REGIMES = ['krisis', 'volatil', 'turun', 'normal'];
/** Ringkasan belajar 10–20 tahun (riwayat harian + kondisi pasar + peristiwa), divalidasi sebelum disimpan. */
function cleanDaily(d: any) {
  if (!d || typeof d !== 'object') return null;
  const wbr: Record<string, Record<string, number>> = {};
  for (const reg of REGIMES) {
    const w = d.weightsByRegime?.[reg];
    if (!w) continue;
    wbr[reg] = {};
    for (const [k, v] of Object.entries<any>(w)) if (k in FACTOR_CATS && typeof v === 'number' && v >= 0 && v <= 2) wbr[reg][k] = Math.round(v * 100) / 100;
  }
  const rs = (x: any) => ({ key: String(x?.key ?? '').slice(0, 20), label: String(x?.label ?? '').slice(0, 60), days: num(x?.days), avgRetPct: num(x?.avgRetPct), upPct: num(x?.upPct), volPct: num(x?.volPct), signalAcc: num(x?.signalAcc) });
  return {
    years: num(d.years), from: String(d.from ?? '').slice(0, 10), days: num(d.days),
    currentRegime: REGIMES.includes(d.currentRegime) ? d.currentRegime : 'normal',
    accepted: !!d.accepted, weightsByRegime: d.accepted ? wbr : {},
    test: { from: String(d.test?.from ?? '').slice(0, 10), calls: num(d.test?.calls), baseAcc: num(d.test?.baseAcc), newAcc: num(d.test?.newAcc), baseExpPct: num(d.test?.baseExpPct), newExpPct: num(d.test?.newExpPct) },
    regimes: (d.regimes ?? []).slice(0, 6).map(rs),
    kinds: (d.kinds ?? []).slice(0, 10).map(rs),
    events: (d.events ?? []).slice(-40).map((e: any) => ({ name: String(e?.name ?? '').slice(0, 80), kind: String(e?.kind ?? '').slice(0, 20), start: String(e?.start ?? '').slice(0, 10), end: String(e?.end ?? '').slice(0, 10), changePct: num(e?.changePct), maxDrawdownPct: num(e?.maxDrawdownPct) })),
  };
}

/** Aturan Mode Ketat hasil setelan otomatis: hanya angka dalam batas wajar yang diterima. */
export function cleanStrictRules(x: any) {
  if (!x || typeof x !== 'object') return null;
  const lim = (v: any, lo: number, hi: number, d: number) => (typeof v === 'number' && v >= lo && v <= hi ? v : d);
  const out: any = { day: {}, hour: {} };
  for (const h of ['day', 'hour'])
    for (const m of ['IDX', 'US', 'CRYPTO']) {
      const e = x?.[h]?.[m];
      if (!e?.rules) continue;
      const r = e.rules;
      out[h][m] = {
        accepted: !!e.accepted,
        rules: e.accepted ? {
          minScore: lim(r.minScore, 35, 90, 55), minAgreement: lim(r.minAgreement, 60, 95, 75), maxConflicts: lim(r.maxConflicts, 0, 3, 1),
          needDailyUptrend: r.needDailyUptrend !== false, noDistribution: r.noDistribution !== false, maxRsi: lim(r.maxRsi, 55, 85, 70),
          minRewardFee: lim(r.minRewardFee, 1.5, 6, 3), minDailyValue: { IDX: 5e9, US: 5e7 },
        } : null,
        test: e.test ?? null,
        train: e.train ?? null,
      };
    }
  return out;
}

function cleanStrict(x: any) {
  if (!x || typeof x !== 'object') return null;
  const one = (r: any) => (r ? { trades: num(r.trades), wins: num(r.wins), winRate: num(r.winRate), totalPnlPct: num(r.totalPnlPct), maxDrawdownPct: num(r.maxDrawdownPct) } : null);
  const out: any = {};
  for (const h of ['day', 'hour']) if (x[h]) out[h] = { normal: one(x[h].normal), strict: one(x[h].strict), delayed: one(x[h].delayed), normalDelayed: one(x[h].normalDelayed) };
  return out;
}

/** Statement untuk menyimpan 1 hasil pelatihan; dijalankan dalam batch oleh pemanggil. */
export function learningStatements(env: Env, symbol: string, b: any): D1PreparedStatement[] {
  const weights: Record<string, number> = {};
  for (const [k, v] of Object.entries(b?.weights ?? {})) {
    if (!(k in FACTOR_CATS) || typeof v !== 'number' || !(v >= 0 && v <= 2)) throw new HttpError(400, 'Bobot tidak valid');
    weights[k] = Math.round(v * 100) / 100;
  }
  const t = b?.test ?? {};
  const accepted = b?.accepted ? 1 : 0;
  const daily = cleanDaily(b?.daily);
  return [
    env.DB.prepare(
      `INSERT INTO learned_weights (symbol, weights, accepted, stats, trained_at) VALUES (?,?,?,?, datetime('now'))
       ON CONFLICT(symbol) DO UPDATE SET weights = excluded.weights, accepted = excluded.accepted, stats = excluded.stats, trained_at = excluded.trained_at`,
    ).bind(symbol, JSON.stringify(weights), accepted, JSON.stringify({ cats: (b?.cats ?? []).slice(0, 30), test: t, samples: num(b?.samples), note: String(b?.note ?? '').slice(0, 300), daily, strict: cleanStrict(b?.strict) })),
    env.DB.prepare(
      `INSERT INTO learning_runs (symbol, samples, test_from, test_to, base_trades, base_win, base_pnl, new_trades, new_win, new_pnl, accepted)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(symbol, num(b?.samples), num(t.fromTs), num(t.toTs), num(t.base?.trades), num(t.base?.winRate), num(t.base?.totalPnlPct), num(t.learned?.trades), num(t.learned?.winRate), num(t.learned?.totalPnlPct), accepted),
  ];
}

/**
 * Hasil latihan diambil paling sering tiap 6 jam (sebelumnya ±4 menit). Alasannya dua:
 * 1) anti-overfitting: bobot tidak berganti-ganti mengikuti gangguan kecil di data uji yang sama;
 * 2) hemat: satu sinkronisasi menulis puluhan baris dan mengurai JSON ±250 KB.
 */
export const SYNC_EVERY_SEC = 6 * 3600;
const RETRY_SEC = 30 * 60;

/** Sidik jari isi (tanpa waktu latihan), untuk melewati penulisan bila isinya sama persis. */
export function contentHash(v: unknown): string {
  const t = JSON.stringify(v, (k, x) => (k === 'trainedAt' ? undefined : x)) ?? '';
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + t.length.toString(36);
}

/** Ambil hasil pelatihan (GitHub Actions) bila ada yang baru. */
export async function syncLearning(env: Env): Promise<{ fetched: boolean; stored?: number; error?: string }> {
  if (!env.LEARNING_URL) return { fetched: false };
  const meta = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'learning_meta'").first<{ data: string }>();
  const m = meta ? JSON.parse(meta.data) : { lastCheck: 0, trainedAt: '' };
  if (nowSec() - (m.lastStore ?? 0) < SYNC_EVERY_SEC || nowSec() - m.lastCheck < RETRY_SEC) return { fetched: false };
  const hashes: Record<string, string> = m.hashes ?? {};
  const changed = (key: string, v: unknown) => { const h = contentHash(v); if (hashes[key] === h) return false; hashes[key] = h; return true; };
  m.lastCheck = nowSec();
  const save = () =>
    env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('learning_meta', ?, ?)").bind(JSON.stringify(m), nowSec()).run();
  try {
    const res = await fetch(env.LEARNING_URL, { headers: { 'User-Agent': 'jtrading-worker' } });
    if (res.status === 404) { await save(); return { fetched: true }; } // belum ada pelatihan pertama
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j: any = await res.json();
    if (!j?.trainedAt || j.trainedAt <= m.trainedAt) { await save(); return { fetched: true }; }
    const active = await env.DB.prepare('SELECT symbol, market FROM symbols WHERE active = 1').all<{ symbol: string; market: string }>();
    const mOf = new Map(active.results.map((r) => [r.symbol, r.market]));
    const known = new Set(active.results.map((r) => r.symbol));
    const stmts: D1PreparedStatement[] = [];
    let stored = 0;
    // Simpan keadaan lama dulu, supaya setiap parameter yang bertambah/berkurang/berubah tercatat (sebelum → sesudah).
    const prevW = new Map((await env.DB.prepare('SELECT symbol, weights, accepted FROM learned_weights').all<any>()).results.map((r) => [r.symbol, { weights: JSON.parse(r.weights || '{}'), accepted: r.accepted }]));
    const ctx = new Map((await env.DB.prepare("SELECT key, data FROM market_context WHERE key IN ('risk_params','entry_filters','strict_rules','symbol_methods','iq_series','ml_summary','downside','short_trend','swing','market_methods')").all<any>()).results.map((r) => [r.key, JSON.parse(r.data)]));
    const changes: Change[] = [];
    const logRuns = !m.lastRunLog || nowSec() - m.lastRunLog >= 55 * 60;
    if (logRuns) m.lastRunLog = nowSec();
    let usedLearned = 0;
    for (const [sym, r] of Object.entries<any>(j.results ?? {})) {
      if (!known.has(sym)) continue;
      try {
        // Bobot selalu diperbarui; riwayat latihan (learning_runs) cukup dicatat ±1x per jam agar database tetap ringan.
        const st = learningStatements(env, sym, r);
        // Bobot yang isinya sama persis tidak ditulis ulang.
        if (changed('w:' + sym, r)) stmts.push(st[0]);
        if (logRuns) stmts.push(st[1]);
        stored++;
        if (r?.accepted) usedLearned++;
        const c = symbolChange(sym, prevW.get(sym), { weights: r?.weights ?? {}, accepted: r?.accepted ? 1 : 0, test: r?.test });
        if (c) changes.push(c);
      } catch { /* lewati data rusak */ }
    }
    const rp = j.riskParams;
    if (rp && typeof rp.dailyAtrFrac === 'number' && rp.dailyAtrFrac >= 0.2 && rp.dailyAtrFrac <= 1.5 && typeof rp.rewardRisk === 'number' && rp.rewardRisk >= 0.8 && rp.rewardRisk <= 3)
      { const v = { accepted: !!rp.accepted, dailyAtrFrac: rp.dailyAtrFrac, rewardRisk: rp.rewardRisk, exitMode: ['partial', 'trail'].includes(rp.exitMode) ? rp.exitMode : 'fixed', test: rp.test ?? null, trainedAt: j.trainedAt, CRYPTO: rp.CRYPTO && Number(rp.CRYPTO.dailyAtrFrac) > 0 && Number(rp.CRYPTO.rewardRisk) >= 0.8 ? { accepted: !!rp.CRYPTO.accepted, dailyAtrFrac: Math.min(2, Number(rp.CRYPTO.dailyAtrFrac)), rewardRisk: Math.min(4, Number(rp.CRYPTO.rewardRisk)), exitMode: ['partial', 'trail'].includes(rp.CRYPTO.exitMode) ? rp.CRYPTO.exitMode : 'fixed', test: rp.CRYPTO.test ?? null } : null }; if (changed('risk_params', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('risk_params', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    const ef = j.entryFilters;
    if (ef && typeof ef === 'object') {
      const clean = (x: any) => (x && typeof x === 'object' ? { accepted: !!x.accepted, filters: x.accepted && x.filters ? { indexTrend: !!x.filters.indexTrend, skipOpenMin: Math.min(120, Math.max(0, Number(x.filters.skipOpenMin) || 0)), skipCloseMin: Math.min(120, Math.max(0, Number(x.filters.skipCloseMin) || 0)), aboveDayOpen: !!x.filters.aboveDayOpen } : null, test: x.test ?? null } : null);
      { const v = { IDX: clean(ef.IDX), US: clean(ef.US), CRYPTO: clean(ef.CRYPTO), trainedAt: j.trainedAt }; if (changed('entry_filters', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('entry_filters', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    if (j.calibration && typeof j.calibration === 'object') {
      // Peluang terkalibrasi per pasar & horizon (angka saja, dibatasi ukurannya).
      const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      const cb = (arr: any) => (Array.isArray(arr) ? arr.slice(0, 12).map((b: any) => ({ min: num(b.min), max: num(b.max), n: num(b.n), winRate: num(b.winRate), targetRate: num(b.targetRate), exp: num(b.exp), trainN: num(b.trainN), trainWin: num(b.trainWin) })) : null);
      const cal: any = { trainedAt: j.trainedAt };
      for (const h of ['swing', 'day', 'hour']) { cal[h] = {}; for (const m of ['IDX', 'US', 'CRYPTO']) cal[h][m] = cb(j.calibration?.[h]?.[m]); }
      const rows = (a: any) => (Array.isArray(a) ? a.slice(0, 30).map((r: any) => ({ key: String(r.key).slice(0, 16), n: num(r.n), winRate: num(r.winRate), target: num(r.target), totalPnl: num(r.totalPnl) })) : []);
      cal.breakdown = {};
      for (const m of ['IDX', 'US', 'CRYPTO']) { const b = j.calibration?.breakdown?.[m]; if (b) cal.breakdown[m] = { byHour: rows(b.byHour), byWeekday: rows(b.byWeekday) }; }
      { const v = cal; if (changed('calibration', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('calibration', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    if (j.planTests && typeof j.planTests === 'object') {
      // Uji aturan order baru (swing & intraday) per pasar di data uji: dasar gerbang BELI.
      const nm = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      const pt: any = { trainedAt: j.trainedAt };
      for (const m of ['IDX', 'US', 'CRYPTO']) for (const h of ['swing', 'day']) {
        const x = j.planTests?.[m]?.[h];
        if (x) (pt[m] ??= {})[h] = { trades: nm(x.trades), winRate: nm(x.winRate), exp: x.exp === null ? null : nm(x.exp), expired: nm(x.expired) };
      }
      if (changed('plan_tests', pt)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('plan_tests', ?, ?)").bind(JSON.stringify(pt), nowSec()));
    }
    if (j.targets && typeof j.targets === 'object') {
      // Peluang +2/3/5% per saham/koin (angka saja).
      const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      const rate = (r: any) => ({ n: num(r?.n), p: num(r?.p) });
      const tg: any = { trainedAt: j.trainedAt, symbols: {} };
      for (const [sym, t] of Object.entries<any>(j.targets).slice(0, 200)) {
        if (!known.has(sym) || !t?.rows) continue;
        const rows: any = {};
        for (const x of ['2', '3', '5']) {
          const r = t.rows[x];
          if (!r) continue;
          rows[x] = { all: rate(r.all), test: rate(r.test), byState: Object.fromEntries(Object.entries<any>(r.byState || {}).slice(0, 12).map(([k, v]) => [String(k).slice(0, 20), rate(v)])) };
        }
        tg.symbols[sym] = { horizonBars: num(t.horizonBars), rows };
      }
      { const v = tg; if (changed('targets', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('targets', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    if (j.symbolMethods && typeof j.symbolMethods === 'object') {
      // Algoritma khusus per saham/koin (metode + cara keluar) dan sifat asetnya.
      const nm = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      const st = (x: any) => (x ? { trades: nm(x.trades), winRate: nm(x.winRate), exp: nm(x.exp), pnl: nm(x.pnl) } : null);
      const prevSm = ctx.get('symbol_methods')?.symbols ?? {};
      const smOut: any = { trainedAt: j.trainedAt, symbols: {} };
      for (const [sym, v] of Object.entries<any>(j.symbolMethods).slice(0, 200)) {
        if (!known.has(sym) || !v) continue;
        const b = v.best && METHOD_IDS.includes(v.best.id) ? { id: v.best.id, name: String(v.best.name ?? '').slice(0, 80), k: Math.min(3, Math.max(0.5, nm(v.best.k))), rr: Math.min(3, Math.max(0.5, nm(v.best.rr))), train: st(v.best.train), test: st(v.best.test) } : null;
        const c = v.character ?? {};
        smOut.symbols[sym] = { accepted: !!(v.accepted && b), best: b, why: String(v.why ?? '').slice(0, 120), tried: nm(v.tried), character: { label: String(c.label ?? '').slice(0, 60), autocorr: nm(c.autocorr), dailyVol: nm(c.dailyVol), trendShare: nm(c.trendShare), note: String(c.note ?? '').slice(0, 160) } };
        const was = prevSm[sym], now = smOut.symbols[sym];
        const sig = (x: any) => (x?.accepted && x.best ? `${x.best.name} (stop ${x.best.k}×ATR, target ${x.best.rr}×risiko)` : '(tidak ada)');
        if (sig(was) !== sig(now)) changes.push({ scope: sym, kind: 'metode', title: now.accepted ? `${sym}: algoritma khusus ditemukan & dipakai` : `${sym}: algoritma khusus dilepas`, before: sig(was), after: sig(now), result: now.best ? `latih ${now.best.train?.trades}x menang ${now.best.train?.winRate}% · uji ${now.best.test?.trades}x menang ${now.best.test?.winRate}%, ${now.best.test?.exp}%/transaksi · ${now.why}` : now.why });
      }
      { const v = smOut; if (changed('symbol_methods', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('symbol_methods', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    if (j.ml && typeof j.ml === 'object') {
      // Model machine learning per pasar: ringkasan hasil uji (untuk halaman) + model terpilih (untuk analisa live).
      const prevMl = ctx.get('ml_summary') ?? {};
      const sum: any = { trainedAt: j.trainedAt }, models: any = { trainedAt: j.trainedAt };
      for (const m of ['IDX', 'US', 'CRYPTO']) {
        const x = j.ml[m];
        if (!x || typeof x !== 'object') continue;
        const ev = (e: any) => (e ? { trades: Number(e.trades) || 0, winRate: Number(e.winRate) || 0, exp: Number(e.exp) || 0, pnl: Number(e.pnl) || 0 } : null);
        const res: any = {};
        for (const [k, v] of Object.entries<any>(x.results ?? {})) if (MODEL_IDS.includes(k as any)) res[k] = { train: ev(v.train), test: ev(v.test), accepted: !!v.accepted };
        const chosen = MODEL_IDS.includes(x.chosen) ? x.chosen : null;
        sum[m] = { samples: x.samples ?? null, base: ev(x.base), results: res, members: (x.members ?? []).filter((k: any) => MODEL_IDS.includes(k)), chosen, importance: (x.importance ?? []).slice(0, 6) };
        const raw = JSON.stringify(x.models ?? {});
        if (chosen && raw.length < 400000) models[m] = { chosen, thr: Number(x.results?.[chosen]?.thr) || 1, members: sum[m].members, models: x.models };
        const was = prevMl[m]?.chosen ?? null;
        if (was !== chosen) changes.push({ scope: m, kind: 'ml', title: chosen ? `Model ML ${m} dipakai: ${MODEL_NAMES[chosen as ModelId]}` : `Model ML ${m}: tidak ada yang lolos uji`, before: was ? MODEL_NAMES[was as ModelId] : '(tidak ada)', after: chosen ? MODEL_NAMES[chosen as ModelId] : '(tidak ada)', result: chosen ? `uji ${res[chosen].test.trades}x menang ${res[chosen].test.winRate}%, ${res[chosen].test.exp}%/transaksi (dasar ${sum[m].base?.exp}%)` : Object.entries<any>(res).map(([k, v]) => `${k} ${v.test?.exp}%`).join(', ').slice(0, 380) });
      }
      { const v = sum; if (changed('ml_summary', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('ml_summary', ?, ?)").bind(JSON.stringify(v), nowSec())); }
      { const v = models; if (changed('ml_models', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('ml_models', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    if (j.downside && typeof j.downside === 'object') {
      // Tren turun: seberapa jauh lagi & berapa lama sampai dasar (per pasar, intraday + harian).
      const nm = (v: any) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : 0);
      const bk = (b: any) => (b && typeof b === 'object' ? { n: nm(b.n), q25: nm(b.q25), q50: nm(b.q50), q75: nm(b.q75), t50: nm(b.t50), rebound: nm(b.rebound) } : null);
      const sc = (x: any) => {
        if (!x || typeof x !== 'object' || !bk(x.base)) return null;
        const buckets: any = {};
        for (const [k, v] of Object.entries<any>(x.buckets ?? {})) if (/^(naik|turun)\|(jenuh|lemah|normal)\|(tajam|biasa)$/.test(k)) buckets[k] = bk(v);
        const t = x.test ?? {};
        return { unit: x.unit === 'hari' ? 'hari' : 'bar15', horizon: nm(x.horizon), trained: nm(x.trained), accepted: !!x.accepted, base: bk(x.base), buckets, test: { n: nm(t.n), coverage: nm(t.coverage), mae: nm(t.mae), baseMae: nm(t.baseMae), tMae: nm(t.tMae), baseTMae: nm(t.baseTMae) }, note: String(x.note ?? '').slice(0, 240) };
      };
      const dOut: any = { trainedAt: j.trainedAt }, prevD = ctx.get('downside') ?? {};
      for (const m of ['IDX', 'US', 'CRYPTO']) {
        const x = j.downside[m];
        if (!x) continue;
        dOut[m] = { intraday: sc(x.intraday), harian: sc(x.harian) };
        for (const k of ['intraday', 'harian']) {
          const a = prevD[m]?.[k], b = dOut[m][k];
          if (b && (!a || a.accepted !== b.accepted)) changes.push({ scope: m, kind: 'turun', title: `Tren turun ${m} (${k === 'harian' ? 'beberapa hari' : 'dalam hari'}): ${b.accepted ? 'perkiraan per keadaan dipakai' : 'pakai rata-rata pasar'}`, before: a ? (a.accepted ? 'per keadaan' : 'rata-rata pasar') : '(belum ada)', after: b.accepted ? 'per keadaan' : 'rata-rata pasar', result: `${b.trained} kejadian; uji ${b.test.n}x: selisih ${b.test.mae}% vs patokan ${b.test.baseMae}%, masuk rentang ${b.test.coverage}%` });
        }
      }
      { const v = dOut; if (changed('downside', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('downside', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    if (j.shortTrend && typeof j.shortTrend === 'object') {
      const nm = (v: any) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 1000) / 1000 : 0);
      const st = (x: any) => ({ n: nm(x?.n), cont: nm(x?.cont), avg: nm(x?.avg) });
      const tOut: any = { trainedAt: j.trainedAt }, prevT = ctx.get('short_trend') ?? {};
      for (const m of ['IDX', 'US', 'CRYPTO']) {
        const x = j.shortTrend[m];
        if (!x || typeof x !== 'object') continue;
        const keys: any = {}, compare: any = {};
        for (const h of ['4', '12']) {
          keys[h] = {};
          for (const k of ['naik|kuat', 'naik|lemah', 'turun|kuat', 'turun|lemah']) { const v = x.keys?.[h]?.[k]; if (v) keys[h][k] = { train: st(v.train), test: st(v.test), trusted: !!v.trusted }; }
          compare[h] = { naik: st(x.compare?.[h]?.naik), turun: st(x.compare?.[h]?.turun) };
        }
        tOut[m] = { horizons: [4, 12], keys, compare, trained: nm(x.trained) };
        const tr = (o: any) => Object.entries<any>(o?.keys?.['4'] ?? {}).filter(([, v]) => v.trusted).map(([k]) => k).sort().join(', ') || '(tidak ada)';
        if (tr(prevT[m]) !== tr(tOut[m])) changes.push({ scope: m, kind: 'tren', title: `Tren pendek ${m}: keadaan yang dipercaya berubah`, before: tr(prevT[m]), after: tr(tOut[m]), result: `uji ±1 jam: naik lanjut ${compare['4'].naik.cont}% (${compare['4'].naik.n}x) · turun lanjut ${compare['4'].turun.cont}% (${compare['4'].turun.n}x)` });
      }
      { const v = tOut; if (changed('short_trend', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('short_trend', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    if (j.swing && typeof j.swing === 'object') {
      const nm = (v: any) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : 0);
      const ss = (x: any) => ({ n: nm(x?.n), pUp: nm(x?.pUp), avg: nm(x?.avg), q25: nm(x?.q25), q75: nm(x?.q75) });
      const sOut: any = { trainedAt: j.trainedAt }, prevS = ctx.get('swing') ?? {};
      for (const m of ['IDX', 'US', 'CRYPTO']) {
        const x = j.swing[m];
        if (!x || typeof x !== 'object') continue;
        const h: any = {};
        for (const hn of ['harian', 'mingguan', 'bulanan']) {
          const v = x.h?.[hn];
          if (!v) continue;
          const keys: any = {};
          for (const [k, kv] of Object.entries<any>(v.keys ?? {})) if (/^(naik|turun)\|[+-]\|(rendah|sedang|tinggi)$/.test(k)) keys[k] = { train: ss(kv.train), test: ss(kv.test), call: ['naik', 'turun'].includes(kv.call) ? kv.call : 'netral', testAcc: nm(kv.testAcc), trusted: !!kv.trusted };
          h[hn] = { keys, test: { calls: nm(v.test?.calls), acc: nm(v.test?.acc), base: nm(v.test?.base), coverage: nm(v.test?.coverage), avgNaik: nm(v.test?.avgNaik) } };
          const a = prevS[m]?.h?.[hn]?.test?.acc, b = h[hn].test.acc;
          if (a == null || Math.abs(a - b) >= 1) changes.push({ scope: m, kind: 'swing', title: `Trading ${hn} ${m}: ketepatan uji ${a == null ? 'pertama' : b > a ? 'naik' : 'turun'}`, before: a == null ? '(belum ada)' : `${a}%`, after: `${b}%`, result: `${h[hn].test.calls} panggilan di data uji, patokan selalu-naik ${h[hn].test.base}%, cakupan ${h[hn].test.coverage}%` });
        }
        sOut[m] = { trained: nm(x.trained), h };
      }
      { const v = sOut; if (changed('swing', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('swing', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    if (j.methods && typeof j.methods === 'object') {
      // Gabungan metode per pasar (termasuk strategi terkenal dari luar): dipakai live hanya bila lolos uji data baru.
      const mm: any = { trainedAt: j.trainedAt }, prevM = ctx.get('market_methods') ?? {};
      for (const m of ['IDX', 'US', 'CRYPTO']) {
        const v = j.methods[m];
        if (!v) continue;
        const ids = (v.ids ?? []).filter((x: any) => METHOD_IDS.includes(x));
        const st = (x: any) => (x ? { trades: Number(x.trades) || 0, winRate: Number(x.winRate) || 0, exp: Number(x.exp) || 0 } : null);
        const per: any = {};
        for (const [id, r] of Object.entries<any>(v.per ?? {})) if (METHOD_IDS.includes(id as any)) per[id] = { train: st(r.train), test: st(r.test) };
        mm[m] = { accepted: !!v.accepted && ids.length > 0, ids, votes: Math.max(1, Number(v.votes) || 1), test: st(v.test), per };
        const a = prevM[m], sig = (x: any) => (x?.accepted ? x.ids.join('+') + ' (' + x.votes + ' suara)' : '(tidak ada)');
        if (sig(a) !== sig(mm[m])) changes.push({ scope: m, kind: 'metode', title: mm[m].accepted ? `Gabungan strategi ${m} lolos uji & dipakai` : `Gabungan strategi ${m}: tidak ada yang lolos`, before: sig(a), after: sig(mm[m]), result: mm[m].test ? `uji ${mm[m].test.trades}x menang ${mm[m].test.winRate}%, ${mm[m].test.exp}%/transaksi` : '' });
      }
      { const v = mm; if (changed('market_methods', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('market_methods', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    }
    const sr = cleanStrictRules(j.strictRules);
    if (sr) { const v = { ...sr, trainedAt: j.trainedAt }; if (changed('strict_rules', v)) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('strict_rules', ?, ?)").bind(JSON.stringify(v), nowSec())); }
    changes.push(...marketChanges(
      { risk: ctx.get('risk_params'), filters: ctx.get('entry_filters'), strict: ctx.get('strict_rules') },
      { risk: j.riskParams, filters: j.entryFilters, strict: sr },
    ));
    const meth = j.methods && typeof j.methods === 'object' ? Object.entries<any>(j.methods).map(([mk, v]) => `${mk}: ${v?.accepted ? 'gabungan metode lolos uji (' + (v.ids ?? []).join(', ') + ')' : 'belum ada metode lolos'}`).join(' · ') : '';
    // Deret kecerdasan teruji per latihan (% menang di data uji memakai algoritma aktif), untuk naik/turun per jam/hari/minggu.
    try {
      const agg: any = { ALL: { s: 0, n: 0 }, IDX: { s: 0, n: 0 }, US: { s: 0, n: 0 }, CRYPTO: { s: 0, n: 0 } };
      for (const [sym, r] of Object.entries<any>(j.results ?? {})) {
        const mk = mOf.get(sym); const t = r?.test;
        const w = r?.accepted ? t?.learned?.winRate : t?.base?.winRate;
        if (!mk || typeof w !== 'number' || !Number.isFinite(w)) continue;
        for (const k of ['ALL', mk]) { agg[k].s += w; agg[k].n++; }
      }
      const point: any = { at: j.trainedAt };
      // Ketepatan uji trading harian/mingguan/bulanan per pasar (untuk grafik kecerdasan).
      if (j.swing && typeof j.swing === 'object') { point.swing = {}; for (const m of ['IDX', 'US', 'CRYPTO']) { const h = j.swing[m]?.h; if (h) point.swing[m] = { harian: Number(h.harian?.test?.acc) || null, mingguan: Number(h.mingguan?.test?.acc) || null, bulanan: Number(h.bulanan?.test?.acc) || null }; } }
      for (const k of Object.keys(agg)) point[k] = agg[k].n ? { iq: Math.round((agg[k].s / agg[k].n) * 10) / 10, runs: agg[k].n } : null;
      let old: any[] = Array.isArray(ctx.get('iq_series')) ? ctx.get('iq_series') : [];
      if (!old.length) {
        // Pertama kali: isi deret dari riwayat latihan 30 hari terakhir (sekali saja).
        const h = await env.DB.prepare(`SELECT strftime('%Y-%m-%dT%H:00:00Z', r.trained_at) AS at, s.market AS m, COUNT(*) AS n, AVG(CASE WHEN r.accepted = 1 THEN r.new_win ELSE r.base_win END) AS iq
          FROM learning_runs r JOIN symbols s ON s.symbol = r.symbol WHERE r.trained_at >= datetime('now', '-30 days') AND (r.new_win IS NOT NULL OR r.base_win IS NOT NULL) GROUP BY at, m ORDER BY at`).all<{ at: string; m: string; n: number; iq: number }>();
        const byAt = new Map<string, any>();
        for (const r of h.results) {
          const p = byAt.get(r.at) ?? { at: r.at, ALL: { s: 0, n: 0 } };
          p[r.m] = { iq: Math.round(r.iq * 10) / 10, runs: r.n };
          p.ALL.s += r.iq * r.n; p.ALL.n += r.n;
          byAt.set(r.at, p);
        }
        old = [...byAt.values()].map((p) => ({ ...p, ALL: p.ALL.n ? { iq: Math.round((p.ALL.s / p.ALL.n) * 10) / 10, runs: p.ALL.n } : null }));
      }
      // Satu titik per jam: latihan dalam jam yang sama menimpa titik terakhir.
      const last = old[old.length - 1];
      const sameHour = last && String(last.at).slice(0, 13) === String(point.at).slice(0, 13);
      const series = (sameHour ? old.slice(0, -1) : old).concat([point]).slice(-720);
      stmts.push(env.DB.prepare("INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES ('iq_series', ?, ?)").bind(JSON.stringify(series), nowSec()));
    } catch { /* lewati */ }
    changes.unshift({ scope: 'SEMUA', kind: 'latihan', title: `Latihan selesai: ${stored} aset diuji ulang, ${usedLearned} memakai bobot hasil belajar (${Object.values<any>(j.results ?? {}).filter((r) => r?.test?.kept).length} juara lama dipertahankan karena penantang lebih buruk), ${changes.length} perubahan`, result: meth.slice(0, 400) });
    for (const c of changes.slice(0, 120)) stmts.push(changeStmt(env, c));
    await env.DB.batch(stmts);
    m.trainedAt = j.trainedAt;
    m.lastStore = nowSec();
    m.hashes = hashes;
    m.error = null;
    await save();
    return { fetched: true, stored };
  } catch (e) {
    m.error = String(e).slice(0, 200);
    await save();
    return { fetched: true, error: 'belajar: ' + m.error };
  }
}
