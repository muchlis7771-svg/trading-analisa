import { analyze, marketOf, PROFILES } from './analysis/signal.ts';
import type { Market } from './analysis/signal.ts';
import { AuthContext, loadAuth, login, logout, register, requireAdmin, requireAuth, requireFeature } from './auth.ts';
import { fetchChart, fetchChartCached, fetchSpark } from './data/yahoo.ts';
import { archiveStats } from './archive.ts';
import { analyzeSymbol, dayProfile, liveRegime, loadOnline, getContext, loadBars, loadForeign, loadModels, loadWeights, marketRegime, marketTestOf, marketOpen, newsSentiment, runIngest, updateForeign } from './ingest.ts';
import { runScanner, UNIVERSE } from './scanner.ts';
import { learningStatements } from './learning.ts';
import { FACTOR_CATS, ROUND_TRIP_FEE_PCT } from './analysis/signal.ts';
import { combineWeights } from './analysis/online.ts';
import { bayes, smoothSeries, smoothTrend } from './analysis/smooth.ts';
import { shares, type Cause } from './analysis/drop.ts';
import { gateBuy, isAvoid, MIN_BUY_SCORE, splitStats } from './analysis/orders.ts';
import { lastRetention, POLICIES, retentionMode, runRetention } from './retention.ts';
import { contextScore } from './analysis/context.ts';
import { audit, body, Env, HttpError, json, nowSec } from './lib/http.ts';
import { ensureSchema } from './migrate.ts';
import { breakEven, chanceNow, stateKey, TARGETS } from './analysis/targets.ts';
import { tgClear, tgLink, tgSaveToken, tgSend, tgStatus, cryptoAlertText } from './telegram.ts';
import { dateLabel, marketStatus } from './analysis/calendar.ts';
import { exchangeSlot, judgeToday, MONTHS, WEEKDAYS } from './analysis/today.ts';

type Handler = (req: Request, env: Env, ctx: AuthContext | null, params: Record<string, string>, ec: ExecutionContext) => Promise<Response>;
const routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler }[] = [];

function route(method: string, path: string, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, pattern, keys, handler });
}

const featureForMarket = (m: string) => (m === 'IDX' ? 'signals_idx' : m === 'CRYPTO' ? 'signals_crypto' : 'signals_global');
const parseMarket = (v: string | null): Market => { const m = (v ?? 'IDX').toUpperCase(); return m === 'US' || m === 'CRYPTO' ? m : 'IDX'; };

/** Baris JUAL di IDX/kripto bukan posisi (tidak bisa short): dikeluarkan dari win rate & PnL, dihitung sebagai filter hindari. */
const TRADE_SQL = "(h.action = 'BUY' OR (h.action = 'SELL' AND s.market = 'US'))";
/** Sinyal BELI peninggalan aturan lama (belum dianalisa ulang) yang tidak memenuhi batas skor tidak ditampilkan sebagai BELI. */
const liveAction = (r: any) => (r.action === 'BUY' && r.score < MIN_BUY_SCORE ? 'HOLD' : r.action);

async function symbolRow(env: Env, symbol: string) {
  const row = await env.DB.prepare('SELECT symbol, name, market, active FROM symbols WHERE symbol = ?')
    .bind(decodeURIComponent(symbol).toUpperCase())
    .first<{ symbol: string; name: string; market: Market; active: number }>();
  if (!row) throw new HttpError(404, 'Saham tidak ditemukan');
  return row;
}

// ---------- Auth ----------
route('POST', '/api/auth/register', (req, env) => register(req, env));
route('POST', '/api/auth/login', (req, env) => login(req, env));
route('POST', '/api/auth/logout', (req, env) => logout(req, env));
route('GET', '/api/me', async (_req, env, ctx) => {
  const c = requireAuth(ctx);
  const inbox = c.user.role === 'headadmin'
    ? await env.DB.prepare("SELECT (SELECT COUNT(*) FROM messages WHERE status = 'baru') + (SELECT COUNT(*) FROM orders WHERE status = 'menunggu_cek') AS n").first<{ n: number }>()
    : null;
  // Lisensi perpanjangan yang sudah dibayar (mulai setelah yang sekarang habis).
  const until = c.license ? await env.DB.prepare("SELECT MAX(expires_at) AS e FROM licenses WHERE user_id = ? AND status = 'active'").bind(c.user.id).first<{ e: string | null }>() : null;
  return json({ user: c.user, features: [...c.features], license: c.license ? { ...c.license, until: until?.e ?? c.license.expires_at } : null, inbox: inbox?.n ?? 0 });
});
route('GET', '/api/plans', async (_req, env) => {
  const plans = await env.DB.prepare('SELECT id, code, name, price_idr, duration_days FROM plans WHERE active = 1 ORDER BY price_idr').all();
  const pf = await env.DB.prepare('SELECT pf.plan_id, f.code, f.name FROM plan_features pf JOIN features f ON f.code = pf.feature_code').all<any>();
  return json(
    plans.results.map((p: any) => ({ ...p, features: pf.results.filter((x: any) => x.plan_id === p.id).map((x: any) => x.name) })),
  );
});

// ---------- Kontak WA, pembelian lisensi, inbox ----------
async function setting(env: Env, key: string): Promise<string> {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return r?.value ?? '';
}
const ORDER_STATUS = ['menunggu_bayar', 'menunggu_cek', 'disetujui', 'ditolak', 'batal'];
route('GET', '/api/public/contact', async (_req, env) => {
  const [wa, pay, qris] = await Promise.all([setting(env, 'admin_wa'), setting(env, 'pay_info'), setting(env, 'qris')]);
  return json({ wa, payInfo: pay, qris: !!qris });
});
route('GET', '/api/public/qris', async (_req, env) => {
  const q = await setting(env, 'qris');
  const m = q.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
  if (!m) throw new HttpError(404, 'QRIS belum diisi');
  const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { 'content-type': m[1], 'cache-control': 'public, max-age=300' } });
});
route('POST', '/api/public/message', async (req, env, ctx) => {
  const b = await body<any>(req);
  const text = String(b?.body ?? '').trim().slice(0, 1500);
  if (text.length < 3) throw new HttpError(400, 'Pesan masih kosong');
  const contact = String(b?.contact ?? '').trim().slice(0, 60);
  if (!ctx && contact.length < 6) throw new HttpError(400, 'Isi nomor WA atau email agar admin bisa membalas');
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE created_at > datetime('now', '-1 hour')").first<{ n: number }>();
  if ((recent?.n ?? 0) > 60) throw new HttpError(429, 'Terlalu banyak pesan, coba lagi nanti');
  const topic = ['umum', 'registrasi', 'pembayaran', 'bantuan'].includes(b?.topic) ? b.topic : 'umum';
  await env.DB.prepare('INSERT INTO messages (user_id, name, contact, topic, body) VALUES (?,?,?,?,?)')
    .bind(ctx?.user.id ?? null, String(b?.name ?? ctx?.user.name ?? '').slice(0, 60), contact || (ctx?.user.email ?? ''), topic, text).run();
  return json({ ok: true });
});
route('GET', '/api/orders', async (_req, env, ctx) => {
  const c = requireAuth(ctx);
  const [orders, lic] = await Promise.all([
    env.DB.prepare('SELECT o.id, o.plan_id, p.name AS plan, p.duration_days, o.amount_idr, o.status, o.note, o.admin_note, o.created_at, o.paid_at, o.reviewed_at, o.proof IS NOT NULL AS has_proof FROM orders o JOIN plans p ON p.id = o.plan_id WHERE o.user_id = ? ORDER BY o.id DESC LIMIT 30').bind(c.user.id).all(),
    env.DB.prepare("SELECT l.id, p.name AS plan, l.status, l.starts_at, l.expires_at, l.paid_idr FROM licenses l JOIN plans p ON p.id = l.plan_id WHERE l.user_id = ? ORDER BY l.id DESC LIMIT 30").bind(c.user.id).all(),
  ]);
  return json({ orders: orders.results, licenses: lic.results });
});
route('POST', '/api/orders', async (req, env, ctx) => {
  const c = requireAuth(ctx);
  const b = await body<{ plan_id: number }>(req);
  const plan = await env.DB.prepare('SELECT id, price_idr FROM plans WHERE id = ? AND active = 1').bind(Number(b.plan_id)).first<{ id: number; price_idr: number }>();
  if (!plan) throw new HttpError(400, 'Paket tidak ditemukan');
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE user_id = ? AND status IN ('menunggu_bayar','menunggu_cek')").bind(c.user.id).first<{ n: number }>();
  if ((open?.n ?? 0) >= 3) throw new HttpError(400, 'Masih ada 3 pesanan yang belum selesai. Selesaikan atau batalkan dulu.');
  // Kode unik 3 digit supaya transfer mudah dicocokkan di mutasi rekening.
  const code = plan.price_idr > 0 ? 100 + Math.floor(Math.random() * 900) : 0;
  const r = await env.DB.prepare('INSERT INTO orders (user_id, plan_id, amount_idr) VALUES (?,?,?) RETURNING id').bind(c.user.id, plan.id, plan.price_idr + code).first<{ id: number }>();
  await audit(env, c.user.id, 'order.create', { id: r?.id, plan: plan.id });
  return json({ id: r?.id });
});
async function myOrder(env: Env, ctx: AuthContext | null, id: string) {
  const c = requireAuth(ctx);
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').bind(Number(id), c.user.id).first<any>();
  if (!o) throw new HttpError(404, 'Pesanan tidak ditemukan');
  return { c, o };
}
route('POST', '/api/orders/:id/confirm', async (req, env, ctx, p) => {
  const { c, o } = await myOrder(env, ctx, p.id);
  if (!['menunggu_bayar', 'menunggu_cek', 'ditolak'].includes(o.status)) throw new HttpError(400, 'Pesanan ini sudah diproses');
  const b = await body<{ proof?: string; note?: string }>(req);
  const proof = String(b.proof ?? '');
  if (proof && (!/^data:image\/(jpeg|png|webp);base64,/.test(proof) || proof.length > 700000)) throw new HttpError(400, 'Foto bukti tidak valid atau terlalu besar');
  if (!proof && !String(b.note ?? '').trim()) throw new HttpError(400, 'Lampirkan foto bukti transfer atau tulis keterangan pembayaran');
  await env.DB.batch([
    env.DB.prepare("UPDATE orders SET status = 'menunggu_cek', proof = COALESCE(?, proof), note = ?, paid_at = datetime('now') WHERE id = ?").bind(proof || null, String(b.note ?? '').slice(0, 300), o.id),
    env.DB.prepare("INSERT INTO messages (user_id, name, contact, topic, body, order_id) VALUES (?,?,?,?,?,?)").bind(c.user.id, c.user.name, c.user.email, 'pembayaran', `Konfirmasi pembayaran pesanan #${o.id} (Rp ${o.amount_idr.toLocaleString('id-ID')}). ${String(b.note ?? '').slice(0, 300)}`, o.id),
  ]);
  return json({ ok: true });
});
route('POST', '/api/orders/:id/cancel', async (_req, env, ctx, p) => {
  const { o } = await myOrder(env, ctx, p.id);
  if (o.status !== 'menunggu_bayar') throw new HttpError(400, 'Pesanan ini tidak bisa dibatalkan');
  await env.DB.prepare("UPDATE orders SET status = 'batal' WHERE id = ?").bind(o.id).run();
  return json({ ok: true });
});
route('GET', '/api/admin/inbox', async (_req, env, ctx) => {
  requireAdmin(ctx);
  const [orders, msgs] = await Promise.all([
    env.DB.prepare(`SELECT o.id, o.user_id, u.email, u.name, p.name AS plan, p.duration_days, o.amount_idr, o.status, o.note, o.admin_note, o.created_at, o.paid_at, o.reviewed_at, o.proof IS NOT NULL AS has_proof
      FROM orders o JOIN users u ON u.id = o.user_id JOIN plans p ON p.id = o.plan_id ORDER BY (o.status = 'menunggu_cek') DESC, o.id DESC LIMIT 60`).all(),
    env.DB.prepare(`SELECT m.*, u.email FROM messages m LEFT JOIN users u ON u.id = m.user_id ORDER BY (m.status = 'baru') DESC, m.id DESC LIMIT 80`).all(),
  ]);
  return json({ orders: orders.results, messages: msgs.results });
});
route('GET', '/api/admin/orders/:id/proof', async (_req, env, ctx, p) => {
  requireAdmin(ctx);
  const o = await env.DB.prepare('SELECT proof FROM orders WHERE id = ?').bind(Number(p.id)).first<{ proof: string | null }>();
  const m = o?.proof?.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
  if (!m) throw new HttpError(404, 'Tidak ada bukti');
  return new Response(Uint8Array.from(atob(m[2]), (ch) => ch.charCodeAt(0)), { headers: { 'content-type': m[1], 'cache-control': 'private, no-store' } });
});
route('POST', '/api/admin/orders/:id/approve', async (req, env, ctx, p) => {
  const c = requireAdmin(ctx);
  const o = await env.DB.prepare('SELECT o.*, p.duration_days FROM orders o JOIN plans p ON p.id = o.plan_id WHERE o.id = ?').bind(Number(p.id)).first<any>();
  if (!o) throw new HttpError(404, 'Pesanan tidak ditemukan');
  if (o.status === 'disetujui') throw new HttpError(400, 'Sudah disetujui');
  const b = await body<{ admin_note?: string }>(req).catch(() => ({}) as any);
  // Perpanjangan: masa aktif baru dimulai dari akhir lisensi aktif yang masih berjalan (tidak hangus).
  const cur = await env.DB.prepare("SELECT MAX(expires_at) AS e FROM licenses WHERE user_id = ? AND status = 'active' AND expires_at > datetime('now')").bind(o.user_id).first<{ e: string | null }>();
  const start = cur?.e ?? null;
  const lic = await env.DB.prepare(
    `INSERT INTO licenses (user_id, plan_id, starts_at, expires_at, paid_idr, payment_ref, granted_by)
     VALUES (?, ?, COALESCE(?, datetime('now')), datetime(COALESCE(?, datetime('now')), ?), ?, ?, ?) RETURNING id`,
  ).bind(o.user_id, o.plan_id, start, start, `+${o.duration_days} days`, o.amount_idr, `pesanan #${o.id}`, c.user.id).first<{ id: number }>();
  await env.DB.batch([
    env.DB.prepare("UPDATE orders SET status = 'disetujui', license_id = ?, admin_note = ?, reviewed_at = datetime('now') WHERE id = ?").bind(lic?.id ?? null, String(b?.admin_note ?? '').slice(0, 300), o.id),
    env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ? AND status = 'pending'").bind(o.user_id),
    env.DB.prepare("UPDATE messages SET status = 'selesai' WHERE order_id = ?").bind(o.id),
  ]);
  await audit(env, c.user.id, 'order.approve', { id: o.id, license: lic?.id });
  return json({ ok: true });
});
route('POST', '/api/admin/orders/:id/reject', async (req, env, ctx, p) => {
  const c = requireAdmin(ctx);
  const b = await body<{ admin_note?: string }>(req).catch(() => ({}) as any);
  await env.DB.prepare("UPDATE orders SET status = 'ditolak', admin_note = ?, reviewed_at = datetime('now') WHERE id = ? AND status != 'disetujui'").bind(String(b?.admin_note ?? '').slice(0, 300), Number(p.id)).run();
  await audit(env, c.user.id, 'order.reject', p.id);
  return json({ ok: true });
});
route('PATCH', '/api/admin/messages/:id', async (req, env, ctx, p) => {
  requireAdmin(ctx);
  const b = await body<{ status?: string; admin_note?: string }>(req);
  if (b.status && !['baru', 'diproses', 'selesai'].includes(b.status)) throw new HttpError(400, 'Status tidak valid');
  await env.DB.prepare('UPDATE messages SET status = COALESCE(?, status), admin_note = COALESCE(?, admin_note) WHERE id = ?').bind(b.status ?? null, b.admin_note === undefined ? null : String(b.admin_note).slice(0, 300), Number(p.id)).run();
  return json({ ok: true });
});

// Status publik sederhana (tanpa data pribadi) untuk memantau apakah update data berjalan.
route('GET', '/api/health', async (_req, env) => {
  const [sym, err, ff, fm] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS total, SUM(last_intraday_at IS NOT NULL) AS withData, MAX(last_intraday_at) AS lastUpdate FROM symbols WHERE active = 1').first(),
    env.DB.prepare("SELECT created_at, detail FROM audit_log WHERE action = 'ingest.error' ORDER BY id DESC LIMIT 1").first<{ created_at: string; detail: string }>(),
    env.DB.prepare('SELECT COUNT(DISTINCT date) AS days, MAX(date) AS latest FROM foreign_flow').first<{ days: number; latest: string | null }>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'foreign_meta'").first<{ data: string }>(),
  ]);
  const lm = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'learning_meta'").first<{ data: string }>();
  const lmeta = lm ? JSON.parse(lm.data) : null;
  const meta = fm ? JSON.parse(fm.data) : null;
  return json({
    ok: true,
    symbols: sym,
    foreign: { days: ff?.days ?? 0, latest: ff?.latest ?? null, error: meta?.error ?? null },
    learning: { trainedAt: lmeta?.trainedAt || null, error: lmeta?.error ?? null },
    archive: await archiveStats(env).catch(() => null),
    lastError: err ? { at: err.created_at, detail: String(err.detail).slice(0, 300) } : null,
  });
});

// Daftar saham yang dipantau (publik; dipakai pelatihan harian GitHub Actions).
route('GET', '/api/public/symbols', async (_req, env) => {
  const r = await env.DB.prepare('SELECT symbol, market FROM symbols WHERE active = 1').all();
  return json(r.results);
});

// Arsip bar 5 menit (dipadatkan) untuk mesin belajar harian di GitHub Actions.
route('GET', '/api/public/archive/:symbol', async (req, env, _ctx, p) => {
  const days = Math.min(1000, Math.max(1, Number(new URL(req.url).searchParams.get('days') ?? 400) || 400));
  const r = await env.DB.prepare('SELECT day, bars FROM intraday_archive WHERE symbol = ? AND n > 0 ORDER BY day DESC LIMIT ?').bind(p.symbol, days).all<{ day: string; bars: string }>();
  return json({ symbol: p.symbol, days: r.results.reverse() });
});

// Halaman awal publik: saham dengan skor tertinggi (tanpa entry/target/stop agar pengunjung mendaftar).
route('GET', '/api/public/top', async (_req, env) => {
  const r = await env.DB.prepare(
    `SELECT s.symbol, s.name, s.market, g.price, g.action, g.score, g.confidence, g.generated_at,
            json_extract(g.details, '$.flow.status') AS flow,
            json_extract(g.details, '$.prob.p') AS prob, json_extract(g.details, '$.prob.n') AS prob_n,
            (SELECT close FROM price_bars p WHERE p.symbol = s.symbol AND p.interval = '1d' ORDER BY ts DESC LIMIT 1 OFFSET 1) AS prev_close
     FROM signals g JOIN symbols s ON s.symbol = g.symbol
     WHERE s.active = 1 AND g.action = 'BUY' AND g.score >= ${MIN_BUY_SCORE} ORDER BY g.score DESC LIMIT 8`,
  ).all();
  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM symbols WHERE active = 1').first<{ n: number }>();
  return json({ items: r.results, monitored: total?.n ?? 0, marketOpen: { IDX: marketOpen('IDX'), US: marketOpen('US') } });
});

// ---------- Sinyal & saham ----------
route('GET', '/api/signals', async (req, env, ctx) => {
  const market = (new URL(req.url).searchParams.get('market') ?? 'IDX').toUpperCase();
  requireFeature(ctx, featureForMarket(market));
  const rows = await env.DB.prepare(
    `SELECT s.symbol, s.name, s.market, g.generated_at, g.price, g.action, g.score, g.confidence, g.entry, g.target, g.stop_loss,
            json_extract(g.details, '$.flow.status') AS flow,
            json_extract(g.details, '$.ref.entry') AS ref_entry, json_extract(g.details, '$.ref.target') AS ref_target, json_extract(g.details, '$.ref.stopLoss') AS ref_stop,
            json_extract(g.indicators, '$.atr') AS atr15,
            json_extract(g.details, '$.prob.p') AS prob, json_extract(g.details, '$.gate') AS gate, json_extract(g.details, '$.intraday') AS intraday, json_extract(g.details, '$.prevClose') AS arb_base, json_extract(g.details, '$.hz') AS hz,
            (SELECT close FROM price_bars p WHERE p.symbol = s.symbol AND p.interval = '1d' ORDER BY ts DESC LIMIT 1 OFFSET 1) AS prev_close
     FROM symbols s LEFT JOIN signals g ON g.symbol = s.symbol
     WHERE s.active = 1 AND s.market = ? ORDER BY ABS(COALESCE(g.score, 0)) DESC`,
  )
    .bind(market)
    .all<any>();
  const acc = await env.DB.prepare(
    `SELECT h.action, s.market, h.entry, h.exit_price FROM signal_history h JOIN symbols s ON s.symbol = h.symbol WHERE s.market = ? AND h.outcome IS NOT NULL AND h.generated_at > ?`,
  )
    .bind(market, nowSec() - 365 * 86400)
    .all<any>();
  const st = splitStats(acc.results, ROUND_TRIP_FEE_PCT);
  const models = await loadModels(env), gctx = await getContext(env);
  const calRow = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'calibration'").first<{ data: string }>();
  let calibration: any = null;
  try { const c = calRow ? JSON.parse(calRow.data) : null; calibration = c ? { swing: c.swing?.[market] ?? null, day: c.day?.[market] ?? null, hour: c.hour?.[market] ?? null, trainedAt: c.trainedAt } : null; } catch { /* lama */ }
  return json({
    market,
    calibration,
    minScore: MIN_BUY_SCORE,
    marketTest: marketTestOf(models, market as Market),
    regime: marketRegime(market as Market, gctx),
    marketOpen: marketOpen(market as Market),
    // Level acuan untuk saham yang belum BELI (dipantau, bukan untuk masuk). Data lama tanpa acuan: perkiraan dari ATR 15 menit.
    items: rows.results.map((r: any) => {
      if (r.ref_entry == null && r.price && r.atr15) {
        const risk = 2 * r.atr15, rr = 2;
        const dp = r.price >= 100 ? 0 : r.price >= 1 ? 2 : 6;
        const rd = (v: number) => Math.round(v * 10 ** dp) / 10 ** dp;
        r.ref_entry = rd(r.price); r.ref_stop = rd(r.price - risk); r.ref_target = rd(r.price + rr * risk); r.ref_rough = 1;
      }
      delete r.atr15;
      r.action = liveAction(r);
      for (const k of ['gate', 'intraday']) try { r[k] = r[k] ? JSON.parse(r[k]) : null; } catch { r[k] = null; }
      return r;
    }),
    // Untung/rugi setelah biaya, 365 hari terakhir; JUAL IDX/kripto dipisah sebagai filter hindari.
    accuracy: st.trade.n ? { closed: st.trade.n, wins: st.trade.wins, losses: st.trade.n - st.trade.wins, winRate: st.trade.winRate, pnl: st.trade.pnl } : null,
    avoid: st.avoid,
  });
});

// Sinyal bayangan: BELI yang ditahan tetap dinilai (apakah sebenarnya akan untung?), untuk belajar dari aset yang diblokir.
route('GET', '/api/shadow', async (req, env, ctx) => {
  const market = parseMarket(new URL(req.url).searchParams.get('market'));
  requireFeature(ctx, featureForMarket(market));
  const fee = ROUND_TRIP_FEE_PCT[market];
  const [rows, recent] = await Promise.all([
    env.DB.prepare(`SELECT symbol, COUNT(*) AS n, SUM(outcome IS NOT NULL) AS done, SUM(CASE WHEN outcome IS NOT NULL AND (exit_price - entry) / entry * 100 - ? > 0 THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN outcome IS NOT NULL THEN (exit_price - entry) / entry * 100 - ? ELSE 0 END) AS pnl FROM shadow_signals WHERE market = ? GROUP BY symbol ORDER BY pnl DESC`).bind(fee, fee, market).all<any>(),
    env.DB.prepare('SELECT symbol, generated_at, source, why, entry, target, stop_loss, outcome, exit_price, closed_at FROM shadow_signals WHERE market = ? ORDER BY generated_at DESC LIMIT 15').bind(market).all<any>(),
  ]);
  const t = rows.results.reduce((a: any, r: any) => ({ n: a.n + r.n, done: a.done + (r.done ?? 0), wins: a.wins + (r.wins ?? 0), pnl: a.pnl + (r.pnl ?? 0) }), { n: 0, done: 0, wins: 0, pnl: 0 });
  return json({ market, total: { ...t, pnl: Math.round(t.pnl * 100) / 100, winRate: t.done ? Math.round((t.wins / t.done) * 1000) / 10 : null }, bySymbol: rows.results.map((r: any) => ({ ...r, pnl: Math.round((r.pnl ?? 0) * 100) / 100 })), recent: recent.results });
});

// Pelacak penyebab penurunan: riwayat penurunan + dugaan penyebab + apa yang terjadi sesudahnya.
route('GET', '/api/drops', async (req, env, ctx) => {
  const q = new URL(req.url).searchParams;
  const sym = (q.get('symbol') ?? '').toUpperCase();
  let market: Market;
  if (sym) { const r = await symbolRow(env, sym); market = r.market as Market; } else market = parseMarket(q.get('market'));
  requireFeature(ctx, featureForMarket(market));
  const [ev, ds] = await Promise.all([
    env.DB.prepare(`SELECT d.id, d.symbol, s.name, d.market, d.at, d.kind, d.drop_pct, d.hour_pct, d.price, d.action, d.causes, d.after_pct, d.pred, d.low_pct FROM drop_events d JOIN symbols s ON s.symbol = d.symbol WHERE ${sym ? 'd.symbol = ?' : 'd.market = ?'} ORDER BY d.at DESC LIMIT ${sym ? 20 : 40}`).bind(sym || market).all<any>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'drop_stats'").first<{ data: string }>(),
  ]);
  const stats = ds ? JSON.parse(ds.data) : null;
  // Tren turun sekarang: perkiraan seberapa jauh lagi & berapa lama sampai dasar, plus hasil uji modelnya.
  const [fcRows, dm] = await Promise.all([
    env.DB.prepare(`SELECT g.symbol, s.name, g.price, json_extract(g.details, '$.down') AS down FROM signals g JOIN symbols s ON s.symbol = g.symbol WHERE ${sym ? 'g.symbol = ?' : 's.market = ? AND s.active = 1'} AND json_extract(g.details, '$.down') IS NOT NULL`).bind(sym || market).all<any>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'downside'").first<{ data: string }>(),
  ]);
  const dmod = dm ? JSON.parse(dm.data) : null;
  const down = {
    now: fcRows.results.map((r) => ({ symbol: r.symbol, name: r.name, price: r.price, ...JSON.parse(r.down) })).sort((a, b) => a.q50 - b.q50).slice(0, 30),
    model: dmod?.[market] ?? null, trainedAt: dmod?.trainedAt ?? null, live: stats?.downLive?.[market] ?? null,
  };
  return json({
    market, symbol: sym || null, down,
    events: ev.results.map((e) => { let c: Cause[] = []; try { c = JSON.parse(e.causes); } catch { /* rusak */ } return { ...e, causes: shares(c) }; }),
    stats: stats?.[market] ?? [], statsAt: stats?.at ?? null, statsN: stats?.n ?? 0,
  });
});

// Trading harian / mingguan / bulanan per aset (terpisah dari sinyal live) + ketepatan uji & live.
route('GET', '/api/swing', async (req, env, ctx) => {
  const market = parseMarket(new URL(req.url).searchParams.get('market'));
  requireFeature(ctx, featureForMarket(market));
  const [rows, sm, ds] = await Promise.all([
    env.DB.prepare(`SELECT g.symbol, s.name, g.price, g.action, g.generated_at, json_extract(g.details, '$.swing') AS swing FROM signals g JOIN symbols s ON s.symbol = g.symbol WHERE s.market = ? AND s.active = 1`).bind(market).all<any>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'swing'").first<{ data: string }>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'drop_stats'").first<{ data: string }>(),
  ]);
  const model = sm ? JSON.parse(sm.data) : null, st = ds ? JSON.parse(ds.data) : null;
  const mm = model?.[market];
  return json({
    market, trainedAt: model?.trainedAt ?? null,
    items: rows.results.map((r) => ({ symbol: r.symbol, name: r.name, price: r.price, action: r.action, at: r.generated_at, swing: r.swing ? JSON.parse(r.swing) : null })),
    test: mm ? Object.fromEntries(Object.entries<any>(mm.h).map(([k, v]) => [k, v.test])) : null,
    live: st?.swingLive?.[market] ?? null,
  });
});

// Tren jangka pendek (±1 & ±3 jam) per aset + perbandingan jujur analisa naik vs turun (uji mesin & live).
route('GET', '/api/trend', async (req, env, ctx) => {
  const market = parseMarket(new URL(req.url).searchParams.get('market'));
  requireFeature(ctx, featureForMarket(market));
  const [rows, tm, ds, buy] = await Promise.all([
    env.DB.prepare(`SELECT g.symbol, s.name, g.price, g.action, g.generated_at, json_extract(g.details, '$.trend') AS trend, json_extract(g.details, '$.down') AS down FROM signals g JOIN symbols s ON s.symbol = g.symbol WHERE s.market = ? AND s.active = 1`).bind(market).all<any>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'short_trend'").first<{ data: string }>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'drop_stats'").first<{ data: string }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n, SUM((h.exit_price - h.entry) / h.entry * 100 > ${ROUND_TRIP_FEE_PCT[market]}) AS wins FROM signal_history h JOIN symbols s ON s.symbol = h.symbol WHERE s.market = ? AND h.action = 'BUY' AND h.outcome IS NOT NULL AND h.exit_price IS NOT NULL AND h.generated_at > strftime('%s','now','-90 days')`).bind(market).first<{ n: number; wins: number }>(),
  ]);
  const model = tm ? JSON.parse(tm.data) : null, st = ds ? JSON.parse(ds.data) : null;
  const items = rows.results.map((r) => ({ symbol: r.symbol, name: r.name, price: r.price, action: r.action, at: r.generated_at, trend: r.trend ? JSON.parse(r.trend) : null, down: r.down ? JSON.parse(r.down) : null }));
  return json({
    market, items, model: model?.[market] ?? null, trainedAt: model?.trainedAt ?? null,
    live: st?.trendLive?.[market] ?? null, downLive: st?.downLive?.[market] ?? null,
    buyLive: buy && buy.n ? { n: buy.n, win: Math.round((buy.wins / buy.n) * 1000) / 10 } : null,
  });
});

route('GET', '/api/targets', async (req, env, ctx) => {
  const market = parseMarket(new URL(req.url).searchParams.get('market'));
  requireFeature(ctx, featureForMarket(market));
  const [rows, tg] = await Promise.all([
    env.DB.prepare(
      `SELECT s.symbol, s.name, s.market, g.generated_at, g.price, g.action, json_extract(g.indicators, '$.ema9') AS e9, json_extract(g.indicators, '$.ema21') AS e21, json_extract(g.indicators, '$.rsi') AS rsi
       FROM symbols s LEFT JOIN signals g ON g.symbol = s.symbol WHERE s.active = 1 AND s.market = ?`,
    ).bind(market).all<any>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'targets'").first<{ data: string }>(),
  ]);
  const t = tg ? JSON.parse(tg.data) : null;
  const items = rows.results.filter((r) => r.price).map((r) => {
    const key = stateKey(r.e9, r.e21, r.rsi);
    const st = t?.symbols?.[r.symbol];
    return {
      symbol: r.symbol, name: r.name, price: r.price, action: r.action, at: r.generated_at, state: key,
      chances: st ? TARGETS.map((x) => ({ x, ...chanceNow(st, key, x), breakEven: breakEven(x, market as Market), target: r.price * (1 + x / 100), stop: r.price * (1 - x / 200) })) : null,
    };
  });
  return json({ market, trainedAt: t?.trainedAt ?? null, fee: ROUND_TRIP_FEE_PCT[market as Market], items });
});

route('GET', '/api/scanner', async (req, env, ctx) => {
  const market = parseMarket(new URL(req.url).searchParams.get('market'));
  requireFeature(ctx, featureForMarket(market));
  const data: any = await runScanner(env, market);
  return json({ ...data, marketOpen: marketOpen(market) });
});

// Harga penutupan harian 2 tahun untuk semua saham pemindai (strategi siap pakai dihitung di HP).
route('GET', '/api/strategies/data', async (req, env, ctx) => {
  const market = parseMarket(new URL(req.url).searchParams.get('market'));
  requireFeature(ctx, featureForMarket(market));
  const key = 'strat_' + market;
  const hit = await env.DB.prepare('SELECT data, updated_at FROM market_context WHERE key = ?').bind(key).first<{ data: string; updated_at: number }>();
  const maxAge = marketOpen(market) ? 15 * 60 : 6 * 3600;
  if (hit && nowSec() - hit.updated_at < maxAge) return new Response(hit.data, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  const syms = [...new Set([...(await env.DB.prepare('SELECT symbol FROM symbols WHERE active = 1 AND market = ?').bind(market).all<{ symbol: string }>()).results.map((r) => r.symbol), ...UNIVERSE[market]])];
  const series: any[] = [];
  for (let i = 0; i < syms.length; i += 20) {
    try { series.push(...(await fetchSpark(syms.slice(i, i + 20), '2y', '1d')).map((s) => ({ symbol: s.symbol, last: s.ts[s.ts.length - 1] ?? null, close: s.close.map((c) => (c == null ? c : Number(c.toPrecision(6)))) }))); } catch { /* sebagian gagal: pakai yang ada */ }
  }
  if (!series.length && hit) return new Response(hit.data, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  const body = JSON.stringify({ market, generatedAt: nowSec(), series });
  await env.DB.prepare('INSERT OR REPLACE INTO market_context (key, data, updated_at) VALUES (?, ?, ?)').bind(key, body, nowSec()).run();
  return new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
});

route('GET', '/api/stock/:symbol', async (_req, env, ctx, p) => {
  const s = await symbolRow(env, p.symbol);
  const c = requireFeature(ctx, featureForMarket(s.market));
  const [sig, intraday, daily, news, history, foreign] = await Promise.all([
    env.DB.prepare('SELECT * FROM signals WHERE symbol = ?').bind(s.symbol).first<any>(),
    loadBars(env, s.symbol, '15m', 300),
    loadBars(env, s.symbol, '1d', 1300),
    c.features.has('news')
      ? env.DB.prepare('SELECT title, url, source, published_at, sentiment FROM news_items WHERE symbol = ? ORDER BY published_at DESC LIMIT 20')
          .bind(s.symbol)
          .all()
      : Promise.resolve(null),
    env.DB.prepare('SELECT generated_at, action, score, entry, target, stop_loss, outcome FROM signal_history WHERE symbol = ? ORDER BY generated_at DESC LIMIT 15')
      .bind(s.symbol)
      .all(),
    loadForeign(env, s.symbol),
  ]);
  if (sig) {
    sig.action = liveAction(sig);
    sig.reasons = JSON.parse(sig.reasons);
    sig.indicators = JSON.parse(sig.indicators);
    sig.details = JSON.parse(sig.details || '{}');
  }
  return json({ ...s, marketOpen: marketOpen(s.market), signal: sig, intraday, daily, news: news ? news.results : null, history: history.results, foreign });
});

// Data mentah untuk backtest & proyeksi. Perhitungannya dijalankan di browser pengguna
// (public/analysis.js) karena Worker gratis dibatasi CPU 10 ms per request.
route('GET', '/api/stock/:symbol/bars', async (req, env, ctx, p) => {
  const s = await symbolRow(env, p.symbol);
  requireFeature(ctx, featureForMarket(s.market));
  const interval = new URL(req.url).searchParams.get('interval') === '15m' ? '15m' : '5m';
  const ctxP = getContext(env);
  const [q, daily, sent, context, foreign, weights] = await Promise.all([
    // Kripto 24 jam: 1 bulan (15 menit) / 5 hari (5 menit) sudah ±3.000 bar, setara 60 hari bursa saham.
    fetchChartCached(s.symbol, interval, s.market === 'CRYPTO' ? (interval === '15m' ? '1mo' : '5d') : '60d', s.market === 'CRYPTO' ? 240 : 600),
    loadBars(env, s.symbol, '1d', 1300),
    newsSentiment(env, s.symbol),
    ctxP,
    loadForeign(env, s.symbol),
    ctxP.then((c) => loadWeights(env, s.symbol, c)),
  ]);
  const extra = contextScore(s.market, context);
  if (foreign) extra.factors.push(...foreign.factors);
  const sr = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'strict_rules'").first<{ data: string }>();
  const liveRecord = (await loadOnline(env, [s.symbol])).get(s.symbol) ?? null;
  const lwRow = await env.DB.prepare('SELECT stats FROM learned_weights WHERE symbol = ?').bind(s.symbol).first<{ stats: string }>();
  const regime = (() => { try { return liveRegime(JSON.parse(lwRow?.stats || '{}').daily?.currentRegime, context); } catch { return null; } })();
  const tuned = sr ? JSON.parse(sr.data)?.[interval === '15m' ? 'day' : 'hour']?.[s.market] ?? null : null;
  const marketTest = marketTestOf(await loadModels(env), s.market);
  return json({ marketTest, symbol: s.symbol, market: s.market, interval, bars: q.bars, daily, newsSentiment: sent, extra, weights, strict: tuned, liveRecord, regime, regimeSwitch: marketRegime(s.market, context), profile: interval === '15m' ? PROFILES.swing : null, dayProfile: interval === '15m' ? await dayProfile(env, s.market) : null, strictTrainedAt: sr ? JSON.parse(sr.data).trainedAt : null });
});

// ---------- Akurasi jujur & mesin belajar ----------
/** Laba/rugi bersih (setelah biaya) dari 1 baris signal_history yang sudah selesai. */
function closedPnl(r: any): number | null {
  if (isAvoid(r.market, r.action)) return null; // hindari beli = tetap tunai, tidak ada untung/rugi
  const exit = r.exit_price ?? (r.outcome === 'target' ? r.target : r.outcome === 'stop' ? r.stop_loss : null);
  if (!exit || !r.entry) return null;
  const gross = ((r.action === 'BUY' ? exit - r.entry : r.entry - exit) / r.entry) * 100;
  return Math.round((gross - ROUND_TRIP_FEE_PCT[r.market as Market]) * 100) / 100;
}
const agg = (list: any[]) => {
  const p = list.map(closedPnl).filter((x): x is number => x !== null);
  return { n: p.length, winRate: p.length ? Math.round((p.filter((x) => x > 0).length / p.length) * 1000) / 10 : null, pnl: Math.round(p.reduce((a, x) => a + x, 0) * 100) / 100 };
};

// Kesimpulan "Layak trading hari ini": semua parameter mesin digabung per saham.
route('GET', '/api/today', async (req, env, ctx) => {
  const market = (new URL(req.url).searchParams.get('market') ?? 'IDX').toUpperCase() as Market;
  requireFeature(ctx, featureForMarket(market));
  const [rows, hist, cx] = await Promise.all([
    env.DB.prepare(
      `SELECT s.symbol, s.name, g.generated_at, g.price, g.action, g.score, g.confidence, g.entry, g.target, g.stop_loss, g.details, g.indicators, l.stats
       FROM symbols s LEFT JOIN signals g ON g.symbol = s.symbol LEFT JOIN learned_weights l ON l.symbol = s.symbol
       WHERE s.active = 1 AND s.market = ?`,
    ).bind(market).all<any>(),
    env.DB.prepare(
      `SELECT h.symbol, s.market, h.generated_at, h.action, h.entry, h.target, h.stop_loss, h.exit_price, h.outcome
       FROM signal_history h JOIN symbols s ON s.symbol = h.symbol WHERE s.market = ? AND h.outcome IS NOT NULL AND h.generated_at > ?`,
    ).bind(market, nowSec() - 365 * 86400).all<any>(),
    getContext(env),
  ]);
  const marketTest = marketTestOf(await loadModels(env), market);
  const regimeNow = marketRegime(market, cx);
  const status = marketStatus(market);
  // Bursa tutup: jam/hari yang dipakai adalah pembukaan sesi berikutnya, bukan jam sekarang.
  const inSession = status.phase === 'buka' || status.phase === 'istirahat';
  const now = exchangeSlot(inSession ? nowSec() : status.nextOpenTs, market);
  const slotRows = hist.results.filter((r) => exchangeSlot(r.generated_at, market).hour === now.hour);
  const slot = { label: inSession ? `jam ${String(now.hour).padStart(2, '0')}.00 bursa` : `jam buka sesi berikutnya (${String(now.hour).padStart(2, '0')}.00)`, ...agg(slotRows) };
  const dayRows = hist.results.filter((r) => exchangeSlot(r.generated_at, market).weekday === now.weekday);
  const items = rows.results.filter((r) => r.action).map((r) => {
    r.action = liveAction(r);
    let det: any = {}, ind: any = {}, st: any = {};
    try { det = JSON.parse(r.details || '{}'); ind = JSON.parse(r.indicators || '{}'); st = JSON.parse(r.stats || '{}'); } catch { /* data lama */ }
    const live = agg(hist.results.filter((h) => h.symbol === r.symbol));
    const bt = st.strict?.day?.normalDelayed ?? st.strict?.day?.normal ?? null;
    const regime = liveRegime(st.daily?.currentRegime, cx);
    const j = judgeToday({
      action: r.action, score: r.score, confidence: r.confidence, agreement: det.agreement ?? null,
      dailyPatterns: det.patterns?.daily ?? [], flow: det.flow?.status ?? null, foreign: det.foreign?.status ?? null,
      rsi: ind.rsi ?? null,
      dailyUptrend: ind.dailyEma20 && ind.dailyEma50 ? ind.dailyEma20 > ind.dailyEma50 : null,
      regime, eventRisk: cx?.eventRisk?.level ?? null,
      macro: cx ? (market === 'IDX' ? cx.macroId : market === 'CRYPTO' ? cx.macroCrypto ?? cx.macroGlobal : cx.macroGlobal) : null,
      marketChangePct: market === 'IDX' ? cx?.ihsg?.changePct ?? null : market === 'CRYPTO' ? cx?.btc?.changePct ?? null : cx?.spx?.lastDayPct ?? null,
      live: live.n ? live : null,
      backtest: bt ? { trades: bt.trades, winRate: bt.winRate, pnl: bt.totalPnlPct } : null,
      slot, // Saat bursa tutup data memang berasal dari sesi terakhir, jadi umur data tidak dipakai untuk menilai.
      dataAgeMin: inSession && r.generated_at ? (nowSec() - r.generated_at) / 60 : null, marketTest,
    });
    return { symbol: r.symbol, name: r.name, price: r.price, action: r.action, score: r.score, entry: r.entry, target: r.target, stop_loss: r.stop_loss, generated_at: r.generated_at, patterns: det.patterns?.daily ?? [], regime, gate: det.gate ?? null, hz: det.hz ?? null, arb_base: det.prevClose ?? null, intraday: det.intraday ?? null, flow: det.flow?.status ?? null, ...j };
  });
  const rank = { LAYAK: 0, PANTAU: 1, HINDARI: 2 } as const;
  items.sort((a, b) => rank[a.verdict] - rank[b.verdict] || b.points - a.points);
  return json({
    market, marketOpen: marketOpen(market), at: nowSec(), minScore: MIN_BUY_SCORE, marketTest, regime: regimeNow,
    status: { phase: status.phase, inSession, nextSession: dateLabel(status.nextSession), nextOpenTs: status.nextOpenTs, lastSession: dateLabel(status.lastSession) },
    context: { eventRisk: cx?.eventRisk ?? null, ihsg: cx?.ihsg ?? null, spx: cx?.spx ?? null, btc: cx?.btc ?? null, usdidr: cx?.usdidr ?? null, vix: cx?.vix ?? null, macroId: cx?.macroId ?? null, macroGlobal: cx?.macroGlobal ?? null },
    slot, weekday: { label: WEEKDAYS[now.weekday], ...agg(dayRows) }, month: MONTHS[now.month - 1],
    items,
  });
});

route('GET', '/api/learning', async (req, env, ctx) => {
  requireAuth(ctx);
  const sym = new URL(req.url).searchParams.get('symbol');
  const mkQ = new URL(req.url).searchParams.get('market');
  const mk = !sym && mkQ && ['IDX', 'US', 'CRYPTO'].includes(mkQ) ? mkQ : null;
  const since = Math.floor(Date.now() / 1000) - 365 * 86400;
  const [rows, lw, runs] = await Promise.all([
    env.DB.prepare(
      `SELECT h.symbol, s.market, h.generated_at, h.action, h.entry, h.target, h.stop_loss, h.exit_price, h.outcome, h.confidence, h.closed_at,
              json_extract(h.factors, '$.learned') AS learned, json_extract(h.factors, '$.ctx') AS ctxp
       FROM signal_history h JOIN symbols s ON s.symbol = h.symbol
       WHERE h.generated_at > ? ${sym ? 'AND h.symbol = ?' : mk ? 'AND s.market = ?' : ''} ORDER BY h.generated_at`,
    )
      .bind(...(sym ? [since, sym] : mk ? [since, mk] : [since]))
      .all<any>(),
    env.DB.prepare(`SELECT l.symbol, s.name, s.market, l.weights, l.accepted, l.stats, l.trained_at FROM learned_weights l JOIN symbols s ON s.symbol = l.symbol ${sym ? 'WHERE l.symbol = ?' : mk ? 'WHERE s.market = ?' : ''}`)
      .bind(...(sym ? [sym] : mk ? [mk] : []))
      .all<any>(),
    env.DB.prepare(`SELECT symbol, trained_at, samples, base_trades, base_win, base_pnl, new_trades, new_win, new_pnl, accepted FROM learning_runs ${sym ? 'WHERE symbol = ?' : mk ? 'WHERE symbol IN (SELECT symbol FROM symbols WHERE market = ?)' : ''} ORDER BY id DESC LIMIT 300`)
      .bind(...(sym ? [sym] : mk ? [mk] : []))
      .all<any>(),
  ]);
  // Hasil tiap sinyal live: untung/rugi bersih setelah perkiraan biaya.
  const doneAll = rows.results.filter((r) => r.outcome && r.entry);
  const avoidRows = doneAll.filter((r) => isAvoid(r.market, r.action));
  const avoidBy = new Map<string, any[]>();
  for (const r of avoidRows) (avoidBy.get(r.symbol) ?? avoidBy.set(r.symbol, []).get(r.symbol)!).push(r);
  const closed = doneAll
    .filter((r) => !isAvoid(r.market, r.action))
    .map((r) => {
      const exit = r.exit_price ?? (r.outcome === 'target' ? r.target : r.outcome === 'stop' ? r.stop_loss : null);
      const gross = exit ? ((r.action === 'BUY' ? exit - r.entry : r.entry - exit) / r.entry) * 100 : null;
      let params: any = null;
      try { params = r.ctxp ? JSON.parse(r.ctxp) : null; } catch { /* lama */ }
      return { ...r, ctxp: undefined, params, pnl: gross === null ? null : Math.round((gross - ROUND_TRIP_FEE_PCT[r.market as Market]) * 100) / 100 };
    });
  const group = (key: (r: any) => string) => {
    const m = new Map<string, any[]>();
    for (const r of closed) {
      const k = key(r);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    }
    return [...m.entries()].map(([k, list]) => summarize(k, list));
  };
  const summarize = (k: string, list: any[]) => {
    const withPnl = list.filter((x) => x.pnl !== null);
    const wins = withPnl.filter((x) => x.pnl > 0).length;
    return {
      key: k,
      n: list.length,
      target: list.filter((x) => x.outcome === 'target').length,
      stop: list.filter((x) => x.outcome === 'stop').length,
      expired: list.filter((x) => x.outcome === 'expired').length,
      winRate: withPnl.length ? Math.round((wins / withPnl.length) * 1000) / 10 : null,
      totalPnl: Math.round(withPnl.reduce((a, x) => a + x.pnl, 0) * 100) / 100,
    };
  };
  const week = (ts: number) => {
    const d = new Date((ts + 8 * 3600) * 1000);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  return json({
    cats: FACTOR_CATS,
    live: {
      periodDays: 365,
      open: rows.results.filter((r) => !r.outcome && !isAvoid(r.market, r.action)).length,
      // Keberhasilan Filter Hindari: JUAL IDX/kripto benar bila harga turun sesudahnya (uang tetap tunai, tanpa biaya).
      avoid: { ...splitStats(avoidRows, ROUND_TRIP_FEE_PCT).avoid, open: rows.results.filter((r) => !r.outcome && isAvoid(r.market, r.action)).length, bySymbol: [...avoidBy].map(([k, l]) => ({ key: k, ...splitStats(l, ROUND_TRIP_FEE_PCT).avoid })).sort((a, b) => b.n - a.n) },
      all: summarize('Semua', closed),
      bySymbol: group((r) => r.symbol).sort((a, b) => b.n - a.n),
      byWeek: group((r) => week(r.generated_at)).sort((a, b) => a.key.localeCompare(b.key)),
      byMonth: group((r) => new Date(r.generated_at * 1000).toISOString().slice(0, 7)).sort((a, b) => a.key.localeCompare(b.key)),
      byHour: group((r) => String(exchangeSlot(r.generated_at, r.market).hour).padStart(2, '0') + '.00').sort((a, b) => a.key.localeCompare(b.key)),
      byWeekday: group((r) => exchangeSlot(r.generated_at, r.market).weekday + ' ' + WEEKDAYS[exchangeSlot(r.generated_at, r.market).weekday]).sort((a, b) => a.key.localeCompare(b.key)).map((x) => ({ ...x, key: x.key.slice(2) })),
      byYear: group((r) => String(exchangeSlot(r.generated_at, r.market).year)),
      byRegime: group((r) => r.params?.regime || 'tidak tercatat'),
      byEvent: group((r) => (r.params?.ev ? 'Risiko berita ' + r.params.ev : 'tidak tercatat')),
      byAgreement: group((r) => (r.params?.agree == null ? 'tidak tercatat' : r.params.agree >= 85 ? '≥85% searah' : r.params.agree >= 75 ? '75–84% searah' : '<75% searah')),
      byPattern: group((r) => (r.params?.pat?.length ? r.params.pat.join(', ') : 'tanpa pola candle')).sort((a, b) => b.n - a.n).slice(0, 12),
      byConfidence: group((r) => r.confidence || 'tidak tercatat'),
      byLearned: group((r) => (r.learned ? 'Dengan bobot belajar' : 'Bobot standar')),
      recent: closed.slice(-30).reverse(),
    },
    learning: lw.results.map((r) => {
      const stats = JSON.parse(r.stats);
      // Daftar semua saham: ringkas (tabel peristiwa hanya dikirim saat 1 saham diminta).
      if (!sym && stats.daily) stats.daily = { ...stats.daily, events: undefined, kinds: undefined, regimes: undefined };
      return { ...r, weights: JSON.parse(r.weights), stats };
    }),
    runs: runs.results,
    online: Object.fromEntries(await loadOnline(env, sym ? [sym, marketOf(sym)] : ['IDX', 'US', 'CRYPTO', ...lw.results.map((r: any) => r.symbol)])),
    market: mk,
    testBreakdown: mk ? await (async () => { const c = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'calibration'").first<{ data: string }>(); try { return c ? JSON.parse(c.data)?.breakdown?.[mk] ?? null : null; } catch { return null; } })() : null,
    minScore: MIN_BUY_SCORE,
    marketTest: mk ? await (async () => { const M = await loadModels(env), t = marketTestOf(M, mk as Market); return t ? { standard: t, at: Math.floor(Date.parse((M.plan_tests?.[mk]?.swing ? M.plan_tests : M.entry_filters)?.trainedAt ?? '') / 1000) || null } : null; })() : null,
    regime: mk ? marketRegime(mk as Market, await getContext(env)) : null,
  });
});

/** Kecerdasan teruji per pasar dari deret latihan (dihaluskan), dipakai bersama oleh Headadmin dan Perkembangan. */
async function testedIq(env: Env): Promise<any> {
  const tested: any = {};
  try {
    const ser: any[] = (await env.DB.prepare("SELECT data FROM market_context WHERE key = 'iq_series'").first<{ data: string }>().then((r) => (r ? JSON.parse(r.data) : []))) ?? [];
    for (const mk of ['ALL', 'IDX', 'US', 'CRYPTO']) {
      const per: any = {};
      for (const [unit, len] of [['jam', 13], ['hari', 10], ['minggu', 7]] as const) {
        const bucket = new Map<string, { s: number; n: number }>();
        for (const p of ser) {
          const v = p[mk];
          if (!v || v.iq == null || !v.runs) continue;
          const d = new Date(p.at);
          const k = unit === 'jam' ? p.at.slice(0, 13) : unit === 'hari' ? p.at.slice(0, 10) : `${d.getUTCFullYear()}-${Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 604800000)}`;
          const b = bucket.get(k) ?? { s: 0, n: 0 };
          b.s += v.iq * v.runs; b.n += v.runs; bucket.set(k, b);
        }
        const rows = [...bucket.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([, b]) => ({ iq: Math.round((b.s / b.n) * 10) / 10, runs: b.n }));
        const sm = smoothSeries(rows);
        per[unit] = { now: sm[0] ?? null, prev: sm[1] ?? null, delta: sm[0] != null && sm[1] != null ? Math.round((sm[0] - sm[1]) * 10) / 10 : null, raw: rows[0]?.iq ?? null, points: rows.length };
        void len;
      }
      tested[mk] = per;
    }
  } catch { /* belum ada deret */ }
  return tested;
}

// Perkembangan algoritma (khusus headadmin): setiap perubahan parameter + linimasa + profil per saham/koin.
route('GET', '/api/admin/evolution', async (req, env, ctx) => {
  requireAdmin(ctx);
  const q = new URL(req.url).searchParams;
  const mk = ['IDX', 'US', 'CRYPTO'].includes(q.get('market') ?? '') ? q.get('market')! : '';
  const scopeSql = mk ? `WHERE (scope IN (SELECT symbol FROM symbols WHERE market = ?) OR scope = ? OR scope = 'SEMUA' OR (scope = 'IDX+US' AND ? != 'CRYPTO'))` : '';
  const sb = mk ? [mk, mk, mk] : [];
  const bucket = async (fmt: string, since: string, n: number) => {
    const [c, l, o] = await Promise.all([
      env.DB.prepare(`SELECT strftime('${fmt}', at) AS k, kind, COUNT(*) AS n FROM algo_changes ${scopeSql ? scopeSql + ' AND' : 'WHERE'} at >= datetime('now', ?) GROUP BY k, kind`).bind(...sb, since).all<any>(),
      env.DB.prepare(`SELECT strftime('${fmt}', r.trained_at) AS k, COUNT(*) AS n, SUM(r.accepted) AS acc, AVG(CASE WHEN r.accepted = 1 THEN r.new_win ELSE r.base_win END) AS iq FROM learning_runs r ${mk ? 'JOIN symbols s ON s.symbol = r.symbol AND s.market = ?' : ''} WHERE r.trained_at >= datetime('now', ?) GROUP BY k`).bind(...(mk ? [mk] : []), since).all<any>(),
      env.DB.prepare(`SELECT strftime('${fmt}', h.closed_at, 'unixepoch') AS k, COUNT(*) AS n, SUM(CASE WHEN (h.action='BUY' AND h.exit_price > h.entry) OR (h.action='SELL' AND h.exit_price < h.entry) THEN 1 ELSE 0 END) AS up FROM signal_history h JOIN symbols s ON s.symbol = h.symbol ${mk ? 'AND s.market = ?' : ''} WHERE ${TRADE_SQL} AND h.outcome IS NOT NULL AND h.closed_at >= strftime('%s', 'now', ?) GROUP BY k`).bind(...(mk ? [mk] : []), since).all<any>(),
    ]);
    const map = new Map<string, any>();
    const get = (k: string) => map.get(k) ?? (map.set(k, { k, changes: 0, live: 0, runs: 0, accepted: 0, outcomes: 0, right: 0, iq: null }), map.get(k));
    for (const r of c.results) { const e = get(r.k); e.changes += r.n; if (r.kind === 'live') e.live += r.n; }
    for (const r of l.results) { const e = get(r.k); e.runs += r.n; e.accepted += r.acc ?? 0; e.iq = r.iq == null ? null : Math.round(r.iq * 10) / 10; }
    for (const r of o.results) { const e = get(r.k); e.outcomes += r.n; e.right += r.up ?? 0; }
    const rows = [...map.values()].sort((a, b) => (a.k < b.k ? 1 : -1)).slice(0, n);
    const sm = smoothSeries(rows);
    rows.forEach((r, i) => { r.iqRaw = r.iq; r.iq = sm[i]; });
    return rows;
  };
  const [changes, minute, hour, day, week, month, lw, onl, syms, lastSig, outs, runs2, smRow, shRows] = await Promise.all([
    env.DB.prepare(`SELECT id, at, scope, kind, title, before, after, result FROM algo_changes ${scopeSql} ORDER BY at DESC, id DESC LIMIT 80`).bind(...sb).all<any>(),
    bucket('%Y-%m-%d %H:%M', '-60 minutes', 60),
    bucket('%Y-%m-%d %H:00', '-48 hours', 48),
    bucket('%Y-%m-%d', '-30 days', 30),
    bucket('%Y-W%W', '-84 days', 12),
    bucket('%Y-%m', '-365 days', 12),
    env.DB.prepare(`SELECT l.symbol, s.name, s.market, l.weights, l.accepted, l.stats, l.trained_at FROM learned_weights l JOIN symbols s ON s.symbol = l.symbol WHERE s.active = 1 ${mk ? 'AND s.market = ?' : ''}`).bind(...(mk ? [mk] : [])).all<any>(),
    env.DB.prepare("SELECT SUBSTR(scope, 4) AS scope, adj, n, wins, pnl, last, updated_at FROM online_weights WHERE scope LIKE 'v2:%'").all<any>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM symbols WHERE active = 1 ${mk ? 'AND market = ?' : ''}`).bind(...(mk ? [mk] : [])).first<{ n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n, MAX(g.generated_at) AS last FROM signals g JOIN symbols s ON s.symbol = g.symbol WHERE g.generated_at > ? ${mk ? 'AND s.market = ?' : ''}`).bind(nowSec() - 3600, ...(mk ? [mk] : [])).first<{ n: number; last: number }>(),
    env.DB.prepare(`SELECT h.symbol, CASE WHEN (h.action='BUY' AND h.exit_price > h.entry) OR (h.action='SELL' AND h.exit_price < h.entry) THEN 1 ELSE 0 END AS ok FROM signal_history h JOIN symbols s ON s.symbol = h.symbol WHERE ${TRADE_SQL} AND h.outcome IS NOT NULL AND h.exit_price IS NOT NULL AND h.generated_at > ? ${mk ? 'AND s.market = ?' : ''} ORDER BY h.generated_at`).bind(nowSec() - 365 * 86400, ...(mk ? [mk] : [])).all<{ symbol: string; ok: number }>(),
    env.DB.prepare(`SELECT symbol, iq, rn FROM (SELECT symbol, CASE WHEN accepted = 1 THEN new_win ELSE base_win END AS iq, ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY id DESC) AS rn FROM learning_runs) WHERE rn <= 6`).all<{ symbol: string; iq: number | null; rn: number }>(),
    env.DB.prepare("SELECT data FROM market_context WHERE key = 'symbol_methods'").first<{ data: string }>(),
    env.DB.prepare(`SELECT symbol, COUNT(*) AS n, SUM(outcome IS NOT NULL) AS done, SUM(outcome IS NOT NULL AND exit_price > entry) AS up FROM shadow_signals ${mk ? 'WHERE market = ?' : ''} GROUP BY symbol`).bind(...(mk ? [mk] : [])).all<any>().catch(() => ({ results: [] as any[] })),
  ]);
  const smap = smRow ? JSON.parse(smRow.data)?.symbols ?? {} : {};
  const mlRow = await env.DB.prepare("SELECT data FROM market_context WHERE key = 'ml_summary'").first<{ data: string }>();
  const mlSummary = mlRow ? JSON.parse(mlRow.data) : null;
  const shMap = new Map(shRows.results.map((r: any) => [r.symbol, r]));
  // Perubahan kecerdasan live yang dihaluskan (rata-rata Bayes): skor sekarang vs sebelum 10 sinyal terakhir.
  const liveTrend = (oks: number[]) => smoothTrend(oks, 10);
  const bySym = new Map<string, number[]>();
  for (const o of outs.results) (bySym.get(o.symbol) ?? bySym.set(o.symbol, []).get(o.symbol)!).push(o.ok);
  // Per aset: rata-rata 3 latihan terakhir vs 3 sebelumnya (bukan 1 vs 1), supaya tidak melonjak tajam.
  const runIq = new Map<string, { now: number | null; prev: number | null }>();
  const acc = new Map<string, { a: number[]; b: number[] }>();
  for (const r of runs2.results) { if (r.iq == null) continue; const e = acc.get(r.symbol) ?? { a: [], b: [] }; (r.rn <= 3 ? e.a : e.b).push(r.iq); acc.set(r.symbol, e); }
  const avg = (x: number[]) => (x.length ? x.reduce((p, v) => p + v, 0) / x.length : null);
  for (const [k, e] of acc) runIq.set(k, { now: avg(e.a), prev: e.b.length ? avg(e.b) : null });
  const online = new Map(onl.results.map((r) => [r.scope, { adj: JSON.parse(r.adj || '{}'), n: r.n, wins: r.wins, pnl: r.pnl, last: r.last, at: r.updated_at }]));
  const profiles = lw.results.map((r) => {
    const st = (() => { try { return JSON.parse(r.stats || '{}'); } catch { return {}; } })();
    const base = r.accepted ? JSON.parse(r.weights || '{}') : {};
    const so = online.get(r.symbol), mo = online.get(r.market);
    const w = combineWeights(base, (so as any) ?? null, (mo as any) ?? null) ?? {};
    const facs = Object.keys(FACTOR_CATS).map((k) => {
      const c = (st.cats ?? []).find((x: any) => x.cat === k);
      return { k, label: (FACTOR_CATS as any)[k], w: (w as any)[k] ?? 1, ci: base[k] ?? 1, live: so && so.n >= 3 ? so.adj[k] ?? 1 : 1, hit: c?.hitRate ?? null, n: c?.n ?? 0 };
    });
    const moved = facs.filter((f) => Math.abs(f.w - 1) >= 0.05).sort((a, b) => Math.abs(b.w - 1) - Math.abs(a.w - 1));
    return {
      symbol: r.symbol, name: r.name, market: r.market, accepted: !!r.accepted, trainedAt: r.trained_at,
      test: st.test ? { base: st.test.base ?? null, learned: st.test.learned ?? null } : null,
      samples: st.samples ?? null, note: st.note ?? '',
      up: moved.filter((f) => f.w > 1).slice(0, 4), down: moved.filter((f) => f.w < 1).slice(0, 4),
      best: facs.filter((f) => f.hit != null && f.n >= 10 && f.hit > 50).sort((a, b) => b.hit - a.hit).slice(0, 2),
      worst: facs.filter((f) => f.hit != null && f.n >= 10 && f.hit < 50).sort((a, b) => a.hit - b.hit).slice(0, 2),
      live: so ? { n: so.n, wins: so.wins, pnl: so.pnl, last: so.last } : null,
      unique: moved.length,
      special: smap[r.symbol] ?? null,
      kept: !!st.test?.kept,
      shadow: shMap.get(r.symbol) ?? null,
      iq: (() => {
        const t = st.test, ri = runIq.get(r.symbol);
        const gain = t?.base && t?.learned && r.accepted ? Math.round((t.learned.winRate - t.base.winRate) * 10) / 10 : 0;
        return { test: t?.base ? (r.accepted ? t.learned?.winRate : t.base.winRate) : null, gain, sinceLast: ri?.now != null && ri?.prev != null ? Math.round((ri.now - ri.prev) * 10) / 10 : null, live: liveTrend(bySym.get(r.symbol) ?? []) };
      })(),
    };
  }).sort((a, b) => b.unique - a.unique);
  return json({
    market: mk || 'SEMUA',
    now: { analysesLastHour: lastSig?.n ?? 0, lastAnalysis: lastSig?.last ?? null, symbols: syms?.n ?? 0, specialized: profiles.filter((p) => p.accepted || p.live?.n).length },
    marketOnline: mk ? online.get(mk) ?? null : null,
    // Angka yang sama persis dengan Headadmin: rumus, rentang (365 hari), dan sumbernya satu.
    iq: { live: liveTrend(outs.results.map((o) => o.ok)), n: outs.results.length, tested: (await testedIq(env))[mk || 'ALL'] ?? null, periodDays: 365 },
    timeline: { minute, hour, day, week, month },
    ...(await (async () => {
      // Grafik kecerdasan (deret per latihan) + perpustakaan strategi + trading harian/mingguan/bulanan.
      const rows = (await env.DB.prepare("SELECT key, data FROM market_context WHERE key IN ('iq_series','market_methods','swing','drop_stats')").all<{ key: string; data: string }>()).results;
      const g = (k: string) => { const r = rows.find((x) => x.key === k); try { return r ? JSON.parse(r.data) : null; } catch { return null; } };
      const sw = g('swing'), ds = g('drop_stats');
      return { iqSeries: (g('iq_series') ?? []).slice(-720), strategies: g('market_methods'), swing: sw ? { trainedAt: sw.trainedAt, IDX: sw.IDX ? { h: Object.fromEntries(Object.entries<any>(sw.IDX.h).map(([k, v]) => [k, v.test])) } : null, US: sw.US ? { h: Object.fromEntries(Object.entries<any>(sw.US.h).map(([k, v]) => [k, v.test])) } : null, CRYPTO: sw.CRYPTO ? { h: Object.fromEntries(Object.entries<any>(sw.CRYPTO.h).map(([k, v]) => [k, v.test])) } : null } : null, swingLive: ds?.swingLive ?? null };
    })()),
    ml: mlSummary,
    changes: changes.results,
    profiles,
  });
});

// Skor kecerdasan JTRADING (khusus headadmin): ketepatan analisa dibanding pergerakan harga nyata.
route('GET', '/api/admin/intelligence', async (_req, env, ctx) => {
  requireAdmin(ctx);
  const since = nowSec() - 365 * 86400;
  const [hist, open, lw, mc] = await Promise.all([
    env.DB.prepare(
      `SELECT h.symbol, s.market, h.generated_at, h.action, h.entry, h.target, h.stop_loss, h.exit_price, h.outcome
       FROM signal_history h JOIN symbols s ON s.symbol = h.symbol WHERE h.outcome IS NOT NULL AND h.generated_at > ? ORDER BY h.generated_at`,
    ).bind(since).all<any>(),
    env.DB.prepare(
      `SELECT h.symbol, s.market, h.action, h.entry, g.price FROM signal_history h JOIN symbols s ON s.symbol = h.symbol
       LEFT JOIN signals g ON g.symbol = h.symbol WHERE h.outcome IS NULL AND h.entry IS NOT NULL`,
    ).all<any>(),
    env.DB.prepare('SELECT COUNT(*) AS n, SUM(accepted) AS acc FROM learned_weights').first<{ n: number; acc: number }>(),
    env.DB.prepare("SELECT key, data FROM market_context WHERE key IN ('risk_params','strict_rules','entry_filters')").all<{ key: string; data: string }>(),
  ]);
  // Arah benar = harga bergerak searah analisa (sebelum biaya); untung = setelah biaya.
  const rows = hist.results.filter((r) => !isAvoid(r.market, r.action)).map((r) => {
    const exit = r.exit_price ?? (r.outcome === 'target' ? r.target : r.outcome === 'stop' ? r.stop_loss : null);
    const move = exit && r.entry ? ((r.action === 'BUY' ? exit - r.entry : r.entry - exit) / r.entry) * 100 : null;
    return { ...r, move, pnl: move === null ? null : move - ROUND_TRIP_FEE_PCT[r.market as Market] };
  }).filter((r) => r.move !== null);
  const sum = (list: any[]) => {
    const n = list.length;
    const dir = list.filter((r) => r.move > 0).length, win = list.filter((r) => r.pnl > 0).length;
    return {
      n, direction: bayes(dir, n), directionRaw: n ? Math.round((dir / n) * 1000) / 10 : null, profit: bayes(win, n), profitRaw: n ? Math.round((win / n) * 1000) / 10 : null,
      target: list.filter((r) => r.outcome === 'target').length,
      avgMove: n ? Math.round((list.reduce((a, r) => a + r.move, 0) / n) * 100) / 100 : null,
      pnl: Math.round(list.reduce((a, r) => a + r.pnl, 0) * 100) / 100,
    };
  };
  const byDay = new Map<string, any[]>();
  for (const r of rows) {
    const d = new Date((r.generated_at + 8 * 3600) * 1000).toISOString().slice(0, 10);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(r);
  }
  const tested = await testedIq(env);
  const openRows = open.results.filter((r) => r.price && r.entry && !isAvoid(r.market, r.action)).map((r) => ({ move: ((r.action === 'BUY' ? r.price - r.entry : r.entry - r.price) / r.entry) * 100 }));
  const ctxd: any = Object.fromEntries(mc.results.map((x) => [x.key, JSON.parse(x.data)]));
  return json({
    periodDays: 365,
    avoid: Object.fromEntries(['IDX', 'CRYPTO'].map((m) => [m, splitStats(hist.results.filter((r) => r.market === m), ROUND_TRIP_FEE_PCT).avoid])),
    live: sum(rows),
    last20: sum(rows.slice(-20)),
    trend: smoothTrend(rows.map((r) => (r.move > 0 ? 1 : 0)), 10),
    tested,
    byMarket: { IDX: sum(rows.filter((r) => r.market === 'IDX')), US: sum(rows.filter((r) => r.market === 'US')), CRYPTO: sum(rows.filter((r) => r.market === 'CRYPTO')) },
    byDay: [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 14).map(([d, l]) => ({ day: d, ...sum(l) })),
    open: { n: openRows.length, rightSoFar: openRows.filter((r) => r.move > 0).length, avgMove: openRows.length ? Math.round((openRows.reduce((a, r) => a + r.move, 0) / openRows.length) * 100) / 100 : null, at: nowSec() },
    learning: { stocks: lw?.n ?? 0, improved: lw?.acc ?? 0 },
    backtest: ctxd.risk_params?.test ?? null,
    filters: ctxd.entry_filters ?? null,
    trainedAt: ctxd.risk_params?.trainedAt ?? null,
  });
});

route('GET', '/api/admin/learning/due', async (_req, env, ctx) => {
  requireAdmin(ctx);
  const r = await env.DB.prepare(
    `SELECT s.symbol, s.market, l.trained_at FROM symbols s LEFT JOIN learned_weights l ON l.symbol = s.symbol
     WHERE s.active = 1 AND (l.trained_at IS NULL OR l.trained_at < datetime('now', '-20 hours')) ORDER BY l.trained_at`,
  ).all();
  return json(r.results);
});

route('POST', '/api/admin/learning/:symbol', async (req, env, ctx, p) => {
  const c = requireAdmin(ctx);
  const s = await symbolRow(env, p.symbol);
  const b = await body<any>(req);
  const accepted = b.accepted ? 1 : 0;
  await env.DB.batch(learningStatements(env, s.symbol, b));
  await audit(env, c.user.id, 'learning.update', { symbol: s.symbol, accepted });
  // Langsung hitung ulang sinyal dengan bobot baru.
  try { await analyzeSymbol(env, s); } catch { /* sinyal diperbarui pada jadwal berikutnya */ }
  return json({ ok: true });
});

route('GET', '/api/context', async (_req, env, ctx) => {
  requireAuth(ctx);
  const [context, news] = await Promise.all([
    getContext(env),
    env.DB.prepare("SELECT symbol, title, url, source, published_at, sentiment FROM news_items WHERE symbol IN ('MACRO_ID','MACRO_GLOBAL','MACRO_POLITIK','MACRO_CRYPTO') ORDER BY published_at DESC LIMIT 40").all(),
  ]);
  return json({ context, news: news.results });
});

// Mode per jam: harga terbaru + sinyal dari bar 5 menit, diambil saat diminta (maks. 1x/menit per saham).
route('GET', '/api/stock/:symbol/live', async (_req, env, ctx, p) => {
  const s = await symbolRow(env, p.symbol);
  requireFeature(ctx, featureForMarket(s.market));
  const [q, daily, sent, context] = await Promise.all([
    fetchChartCached(s.symbol, '5m', '5d'),
    loadBars(env, s.symbol, '1d', 260),
    newsSentiment(env, s.symbol),
    getContext(env),
  ]);
  const signal = analyze(q.bars, daily, s.market, sent, PROFILES.hour, contextScore(s.market, context));
  // Peluang ±1 jam memakai gerbang yang sama dengan rencana utama.
  const wanted = signal?.action === 'BUY';
  const blocks = wanted ? gateBuy({ market: s.market, score: signal!.score, entry: signal!.entry, stop: signal!.stopLoss, target: signal!.target, feePct: ROUND_TRIP_FEE_PCT[s.market], marketTest: marketTestOf(await loadModels(env), s.market), regime: marketRegime(s.market, context) }) : [];
  if (signal && blocks.length) signal.action = 'HOLD';
  const last = q.bars[q.bars.length - 1];
  return json({
    symbol: s.symbol,
    market: s.market,
    price: q.regularMarketPrice ?? last?.close ?? null,
    priceTime: q.regularMarketTime ?? last?.ts ?? null,
    fetchedAt: Math.floor(Date.now() / 1000),
    marketOpen: marketOpen(s.market),
    signal,
    gate: { wanted, blocks },
    context,
    bars: q.bars.slice(-120),
  });
});

// ---------- Watchlist ----------
route('GET', '/api/watchlist', async (_req, env, ctx) => {
  const c = requireFeature(ctx, 'watchlist');
  const r = await env.DB.prepare(
    `SELECT w.symbol, s.name, s.market, g.action, g.score, g.price FROM watchlists w
     JOIN symbols s ON s.symbol = w.symbol LEFT JOIN signals g ON g.symbol = w.symbol WHERE w.user_id = ?`,
  )
    .bind(c.user.id)
    .all();
  return json(r.results);
});
route('POST', '/api/watchlist', async (req, env, ctx) => {
  const c = requireFeature(ctx, 'watchlist');
  const { symbol } = await body<{ symbol: string }>(req);
  const s = await symbolRow(env, symbol);
  await env.DB.prepare('INSERT OR IGNORE INTO watchlists (user_id, symbol) VALUES (?, ?)').bind(c.user.id, s.symbol).run();
  return json({ ok: true });
});
route('DELETE', '/api/watchlist/:symbol', async (_req, env, ctx, p) => {
  const c = requireFeature(ctx, 'watchlist');
  await env.DB.prepare('DELETE FROM watchlists WHERE user_id = ? AND symbol = ?').bind(c.user.id, decodeURIComponent(p.symbol).toUpperCase()).run();
  return json({ ok: true });
});

// ---------- Headadmin ----------
route('GET', '/api/admin/users', async (_req, env, ctx) => {
  requireAdmin(ctx);
  const r = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.status, u.created_at, u.last_login_at, u.last_seen_at, u.login_count,
       (u.last_seen_at > datetime('now', '-5 minutes')) AS online,
       (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > datetime('now')) AS sessions,
       (SELECT s.user_agent FROM sessions s WHERE s.user_id = u.id ORDER BY s.last_seen_at DESC LIMIT 1) AS device,
       (SELECT TRIM(s.city || ' ' || s.country) FROM sessions s WHERE s.user_id = u.id ORDER BY s.last_seen_at DESC LIMIT 1) AS location,
       (SELECT COUNT(*) FROM watchlists w WHERE w.user_id = u.id) AS watchlist_count,
       (SELECT p.name FROM licenses l JOIN plans p ON p.id = l.plan_id WHERE l.user_id = u.id AND l.status = 'active' AND l.expires_at > datetime('now') ORDER BY l.expires_at DESC LIMIT 1) AS plan,
       (SELECT MAX(l.expires_at) FROM licenses l WHERE l.user_id = u.id AND l.status = 'active') AS license_expires
     FROM users u ORDER BY online DESC, u.last_seen_at DESC, u.created_at DESC`,
  ).all();
  return json(r.results);
});
route('POST', '/api/admin/users/:id/logout', async (_req, env, ctx, p) => {
  const c = requireAdmin(ctx);
  if (Number(p.id) === c.user.id) throw new HttpError(400, 'Gunakan tombol Keluar untuk akun sendiri');
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(Number(p.id)).run();
  await audit(env, c.user.id, 'user.force_logout', p.id);
  return json({ ok: true });
});
route('GET', '/api/admin/settings', async (_req, env, ctx) => {
  requireAdmin(ctx);
  const r = await env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  return json(Object.fromEntries(r.results.filter((x) => !x.key.startsWith('tg_')).map((x) => [x.key, x.key === 'qris' ? (x.value ? 'ada' : '') : x.value])));
});
route('PUT', '/api/admin/settings', async (req, env, ctx) => {
  const c = requireAdmin(ctx);
  const b = await body<{ trial_days?: number; trial_plan?: string }>(req);
  const stmts: D1PreparedStatement[] = [];
  if (b.trial_days !== undefined) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('trial_days', ?)").bind(String(Math.max(0, Math.min(30, Number(b.trial_days) || 0)))));
  if (b.trial_plan) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('trial_plan', ?)").bind(String(b.trial_plan)));
  const x = b as any;
  if (x.admin_wa !== undefined) {
    let wa = String(x.admin_wa).replace(/[^0-9]/g, '');
    if (wa.startsWith('0')) wa = '62' + wa.slice(1);
    if (wa && (wa.length < 9 || wa.length > 15)) throw new HttpError(400, 'Nomor WA tidak valid');
    stmts.push(env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('admin_wa', ?)").bind(wa));
  }
  if (x.pay_info !== undefined) stmts.push(env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('pay_info', ?)").bind(String(x.pay_info).slice(0, 1000)));
  if (x.qris !== undefined) {
    const q = String(x.qris);
    if (q && (!/^data:image\/(jpeg|png|webp);base64,/.test(q) || q.length > 700000)) throw new HttpError(400, 'Gambar QRIS tidak valid atau terlalu besar');
    stmts.push(env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('qris', ?)").bind(q));
  }
  if (stmts.length) await env.DB.batch(stmts);
  await audit(env, c.user.id, 'settings.update', b);
  return json({ ok: true });
});
route('GET', '/api/admin/telegram', async (_req, env, ctx) => {
  requireAdmin(ctx);
  return json(await tgStatus(env));
});
route('PUT', '/api/admin/telegram', async (req, env, ctx) => {
  const c = requireAdmin(ctx);
  const b = await body<{ token?: string }>(req);
  const r = await tgSaveToken(env, String(b.token ?? ''));
  await audit(env, c.user.id, 'telegram.token', { bot: r.bot }); // token tidak dicatat
  return json(r);
});
route('POST', '/api/admin/telegram/link', async (_req, env, ctx) => {
  requireAdmin(ctx);
  return json(await tgLink(env));
});
route('POST', '/api/admin/telegram/test', async (req, env, ctx) => {
  requireAdmin(ctx);
  const site = new URL(req.url).origin;
  const ok = await tgSend(env, '🧪 <b>CONTOH</b> (bukan sinyal nyata)\n\n' + cryptoAlertText({
    symbol: 'BTC-USD', price: 90000, entry: 89800, target: 91600, stop: 88600, score: 62, agreement: 80, rsi: 58,
    patterns: ['Bullish engulfing'], reasons: ['Tren harian naik (EMA20 di atas EMA50)', 'Volume beli menguat'],
    usdidr: 16500, marketTest: { trades: 320, winRate: 38, exp: -0.43 }, live: null,
  }, site));
  if (!ok) throw new HttpError(400, 'Bot belum terhubung ke chat Telegram');
  return json({ ok: true });
});
route('DELETE', '/api/admin/telegram', async (_req, env, ctx) => {
  const c = requireAdmin(ctx);
  await tgClear(env);
  await audit(env, c.user.id, 'telegram.clear', {});
  return json({ ok: true });
});
route('PATCH', '/api/admin/users/:id', async (req, env, ctx, p) => {
  const c = requireAdmin(ctx);
  const b = await body<{ status?: string; role?: string }>(req);
  const id = Number(p.id);
  if (id === c.user.id && (b.role === 'user' || b.status === 'suspended')) throw new HttpError(400, 'Tidak bisa menurunkan atau menonaktifkan akun sendiri');
  if (b.status && !['pending', 'active', 'suspended'].includes(b.status)) throw new HttpError(400, 'Status tidak valid');
  if (b.role && b.role !== 'user') throw new HttpError(400, 'Headadmin hanya boleh satu akun dan tidak bisa ditambah');
  if (b.status) await env.DB.prepare('UPDATE users SET status = ? WHERE id = ?').bind(b.status, id).run();
  if (b.role) await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(b.role, id).run();
  if (b.status === 'suspended') await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
  await audit(env, c.user.id, 'user.update', { id, ...b });
  return json({ ok: true });
});
route('GET', '/api/admin/users/:id/licenses', async (_req, env, ctx, p) => {
  requireAdmin(ctx);
  const r = await env.DB.prepare(
    'SELECT l.*, p.name AS plan FROM licenses l JOIN plans p ON p.id = l.plan_id WHERE l.user_id = ? ORDER BY l.created_at DESC',
  )
    .bind(Number(p.id))
    .all();
  return json(r.results);
});
route('POST', '/api/admin/licenses', async (req, env, ctx) => {
  const c = requireAdmin(ctx);
  const b = await body<{ user_id: number; plan_id: number; days?: number; paid_idr?: number; payment_ref?: string }>(req);
  const plan = await env.DB.prepare('SELECT id, duration_days FROM plans WHERE id = ?').bind(Number(b.plan_id)).first<{ id: number; duration_days: number }>();
  if (!plan) throw new HttpError(400, 'Paket tidak ditemukan');
  const days = Math.max(1, Math.min(3650, Number(b.days ?? plan.duration_days)));
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO licenses (user_id, plan_id, expires_at, paid_idr, payment_ref, granted_by) VALUES (?, ?, datetime('now', ?), ?, ?, ?)`,
    ).bind(Number(b.user_id), plan.id, `+${days} days`, Number(b.paid_idr ?? 0), String(b.payment_ref ?? ''), c.user.id),
    env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ? AND status = 'pending'").bind(Number(b.user_id)),
  ]);
  await audit(env, c.user.id, 'license.grant', { ...b, days });
  return json({ ok: true });
});
route('POST', '/api/admin/licenses/:id/revoke', async (_req, env, ctx, p) => {
  const c = requireAdmin(ctx);
  await env.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE id = ?").bind(Number(p.id)).run();
  await audit(env, c.user.id, 'license.revoke', p.id);
  return json({ ok: true });
});
route('GET', '/api/admin/plans', async (_req, env, ctx) => {
  requireAdmin(ctx);
  const [plans, feats, pf] = await Promise.all([
    env.DB.prepare('SELECT * FROM plans ORDER BY price_idr').all<any>(),
    env.DB.prepare('SELECT * FROM features').all(),
    env.DB.prepare('SELECT * FROM plan_features').all<any>(),
  ]);
  return json({
    plans: plans.results.map((p) => ({ ...p, features: pf.results.filter((x) => x.plan_id === p.id).map((x) => x.feature_code) })),
    features: feats.results,
  });
});
async function savePlanFeatures(env: Env, planId: number, features: string[]) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM plan_features WHERE plan_id = ?').bind(planId),
    ...features.map((f) => env.DB.prepare('INSERT OR IGNORE INTO plan_features (plan_id, feature_code) SELECT ?, code FROM features WHERE code = ?').bind(planId, f)),
  ]);
}
route('POST', '/api/admin/plans', async (req, env, ctx) => {
  const c = requireAdmin(ctx);
  const b = await body<{ code: string; name: string; price_idr: number; duration_days: number; features: string[] }>(req);
  if (!b.code || !b.name) throw new HttpError(400, 'Kode dan nama paket wajib diisi');
  const r = await env.DB.prepare('INSERT INTO plans (code, name, price_idr, duration_days) VALUES (?, ?, ?, ?)')
    .bind(String(b.code).toLowerCase(), b.name, Number(b.price_idr ?? 0), Number(b.duration_days ?? 30))
    .run();
  await savePlanFeatures(env, Number(r.meta.last_row_id), b.features ?? []);
  await audit(env, c.user.id, 'plan.create', b);
  return json({ ok: true });
});
route('PUT', '/api/admin/plans/:id', async (req, env, ctx, p) => {
  const c = requireAdmin(ctx);
  const b = await body<{ name: string; price_idr: number; duration_days: number; active: boolean; features: string[] }>(req);
  await env.DB.prepare('UPDATE plans SET name = ?, price_idr = ?, duration_days = ?, active = ? WHERE id = ?')
    .bind(b.name, Number(b.price_idr), Number(b.duration_days), b.active ? 1 : 0, Number(p.id))
    .run();
  await savePlanFeatures(env, Number(p.id), b.features ?? []);
  await audit(env, c.user.id, 'plan.update', { id: p.id, ...b });
  return json({ ok: true });
});
route('GET', '/api/admin/symbols', async (_req, env, ctx) => {
  requireAdmin(ctx);
  return json((await env.DB.prepare('SELECT * FROM symbols ORDER BY market, symbol').all()).results);
});
route('POST', '/api/admin/symbols', async (req, env, ctx) => {
  const c = requireAdmin(ctx);
  const b = await body<{ symbol: string; name?: string; market: string }>(req);
  const market = String(b.market).toUpperCase();
  if (!['IDX', 'US', 'CRYPTO'].includes(market)) throw new HttpError(400, 'Market harus IDX, US, atau CRYPTO');
  let symbol = String(b.symbol ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol)) throw new HttpError(400, 'Kode saham tidak valid');
  if (market === 'IDX' && !symbol.endsWith('.JK')) symbol += '.JK';
  if (market === 'CRYPTO' && !symbol.endsWith('-USD')) symbol += '-USD';
  // Validasi bahwa sumber data mengenali kode ini.
  const q = await fetchChart(symbol, '1d', '5d').catch(() => null);
  if (!q || !q.bars.length) throw new HttpError(400, `Data untuk ${symbol} tidak ditemukan di sumber harga`);
  await env.DB.prepare('INSERT INTO symbols (symbol, name, market, active) VALUES (?, ?, ?, 1) ON CONFLICT(symbol) DO UPDATE SET name = excluded.name, market = excluded.market, active = 1').bind(symbol, b.name ?? '', market).run();
  await audit(env, c.user.id, 'symbol.add', symbol);
  return json({ ok: true, symbol });
});
route('PATCH', '/api/admin/symbols/:symbol', async (req, env, ctx, p) => {
  const c = requireAdmin(ctx);
  const b = await body<{ active: boolean }>(req);
  await env.DB.prepare('UPDATE symbols SET active = ? WHERE symbol = ?').bind(b.active ? 1 : 0, decodeURIComponent(p.symbol).toUpperCase()).run();
  await audit(env, c.user.id, 'symbol.update', { symbol: p.symbol, ...b });
  return json({ ok: true });
});
route('POST', '/api/admin/refresh', async (_req, env, ctx) => {
  requireAdmin(ctx);
  return json(await runIngest(env, true));
});
route('POST', '/api/admin/foreign/refresh', async (_req, env, ctx) => {
  requireAdmin(ctx);
  return json(await updateForeign(env, true));
});
route('POST', '/api/admin/analyze/:symbol', async (_req, env, ctx, p) => {
  requireAdmin(ctx);
  const s = await symbolRow(env, p.symbol);
  return json(await analyzeSymbol(env, s));
});
// ---------- Monitoring pengunjung (tanpa IP) ----------
function parseUA(ua: string) {
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : /CrOS/i.test(ua) ? 'ChromeOS' : /Linux/i.test(ua) ? 'Linux' : 'Lainnya';
  const browser = /; wv\)|JTRADING/i.test(ua) ? 'Aplikasi JTRADING' : /Edg\//i.test(ua) ? 'Edge' : /OPR\/|Opera/i.test(ua) ? 'Opera' : /SamsungBrowser/i.test(ua) ? 'Samsung Internet' : /Chrome\//i.test(ua) ? 'Chrome' : /Firefox\//i.test(ua) ? 'Firefox' : /Safari\//i.test(ua) ? 'Safari' : 'Lainnya';
  const device = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua)) ? 'Tablet' : /Mobi|Android|iPhone/i.test(ua) ? 'HP' : 'Komputer';
  // Merek/model HP Android bila tersedia di user-agent (mis. "SM-A515F", "Redmi Note 9").
  const m = ua.match(/Android [\d.]+; (?:[a-z]{2}-[a-z]{2}; )?([^;)]+?)(?: Build|\))/i);
  const model = m && !/^K$/.test(m[1].trim()) ? m[1].trim().slice(0, 40) : null;
  return { os, browser, device: model ? `${device} · ${model}` : device };
}
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|headless|lighthouse|curl|python|firecrawl/i;

route('POST', '/api/public/visit', async (req, env, ctx) => {
  const ua = req.headers.get('User-Agent') ?? '';
  if (BOT.test(ua)) return json({ ok: true });
  const b = await body<any>(req).catch(() => ({}));
  const vid = String(b?.vid ?? '').replace(/[^a-z0-9]/gi, '').slice(0, 24);
  const path = String(b?.path ?? '').slice(0, 40);
  if (!vid || !path) return json({ ok: true });
  const cf = (req as any).cf ?? {};
  const u = parseUA(ua);
  let ref = String(b?.ref ?? '').slice(0, 60);
  try { if (/^https?:/.test(ref)) ref = new URL(ref).hostname.replace(/^www\./, ''); } catch { ref = ''; }
  if (ref && /muchlis7771\.workers\.dev$/.test(ref) && ref.startsWith('trading-analisa')) ref = '';
  await env.DB.prepare(
    'INSERT INTO visits (at, vid, user_id, path, detail, os, browser, device, country, region, city, ref, screen) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).bind(nowSec(), vid, ctx?.user.id ?? null, path, String(b?.detail ?? '').slice(0, 30) || null, u.os, u.browser, u.device,
    String(cf.country ?? ''), String(cf.region ?? ''), String(cf.city ?? ''), ref || null, String(b?.screen ?? '').slice(0, 12) || null).run();
  return json({ ok: true });
});

route('GET', '/api/admin/visitors', async (req, env, ctx) => {
  requireAdmin(ctx);
  const days = Math.min(90, Math.max(1, Number(new URL(req.url).searchParams.get('days')) || 7));
  const since = nowSec() - days * 86400;
  const q = (sql: string) => env.DB.prepare(sql).bind(since).all<any>().then((r) => r.results);
  const grp = (col: string, extra = '') => q(`SELECT ${col} AS k, COUNT(*) AS views, COUNT(DISTINCT vid) AS visitors FROM visits WHERE at > ? ${extra} GROUP BY 1 ORDER BY visitors DESC, views DESC LIMIT 15`);
  const [tot, byDay, byPath, byDevice, byOs, byBrowser, byCity, byCountry, byRef, byStock, recent, reg, newUsers] = await Promise.all([
    q('SELECT COUNT(*) AS views, COUNT(DISTINCT vid) AS visitors, COUNT(DISTINCT user_id) AS users FROM visits WHERE at > ?'),
    q("SELECT date(at + 28800, 'unixepoch') AS k, COUNT(*) AS views, COUNT(DISTINCT vid) AS visitors FROM visits WHERE at > ? GROUP BY 1 ORDER BY 1 DESC"),
    grp('path'), grp('device'), grp('os'), grp('browser'),
    grp("COALESCE(NULLIF(city,''),'?') || ', ' || COALESCE(NULLIF(country,''),'?')"),
    grp("COALESCE(NULLIF(country,''),'?')"),
    grp("COALESCE(ref,'langsung / tidak diketahui')"),
    grp('detail', "AND path = '#/stock' AND detail IS NOT NULL"),
    q(`SELECT v.at, v.vid, v.path, v.detail, v.os, v.browser, v.device, v.city, v.region, v.country, v.ref, u.email FROM visits v LEFT JOIN users u ON u.id = v.user_id WHERE v.at > ? ORDER BY v.id DESC LIMIT 60`),
    q("SELECT COUNT(DISTINCT vid) AS n FROM visits WHERE at > ? AND path = '#/register'"),
    q("SELECT COUNT(*) AS n FROM users WHERE created_at > datetime(?, 'unixepoch')"),
  ]);
  return json({ days, total: tot[0], byDay, byPath, byDevice, byOs, byBrowser, byCity, byCountry, byRef, byStock, recent, funnel: { registerPage: reg[0]?.n ?? 0, newUsers: newUsers[0]?.n ?? 0 } });
});

// ---------- Pemeliharaan data (retensi): dry-run dulu, hapus hanya setelah disetujui headadmin ----------
route('GET', '/api/admin/retention', async (_req, env, ctx) => {
  requireAdmin(ctx);
  return json({ mode: await retentionMode(env), report: await lastRetention(env), policies: POLICIES.map((p) => ({ id: p.id, label: p.label, table: p.table, days: p.days })) });
});
/** Hitung sekarang tanpa menghapus apa pun. */
route('POST', '/api/admin/retention/preview', async (_req, env, ctx) => {
  requireAdmin(ctx);
  return json({ mode: await retentionMode(env), report: await runRetention(env, 'dry-run') });
});
/** Setujui / matikan penghapusan terjadwal. Menyalakan butuh konfirmasi tertulis dan dry-run terbaru (maks. 24 jam). */
route('PUT', '/api/admin/retention', async (req, env, ctx) => {
  const c = requireAdmin(ctx);
  const b = await body<{ mode?: string; confirm?: string }>(req);
  const mode = b.mode === 'aktif' ? 'aktif' : 'dry-run';
  if (mode === 'aktif') {
    if (b.confirm !== 'HAPUS DATA LAMA') throw new HttpError(400, 'Ketik HAPUS DATA LAMA untuk menyetujui');
    const last = await lastRetention(env);
    if (!last || nowSec() - last.at > 86400) throw new HttpError(400, 'Jalankan dry-run dulu supaya jumlah baris terdampak terlihat');
  }
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('retention_mode', ?)").bind(mode).run();
  await audit(env, c.user.id, 'retention.mode', mode);
  return json({ ok: true, mode });
});

route('GET', '/api/admin/stats', async (_req, env, ctx) => {
  requireAdmin(ctx);
  const [users, lic, revenue, acc, audits, activity] = await Promise.all([
    env.DB.prepare('SELECT status, COUNT(*) AS n FROM users GROUP BY status').all(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM licenses WHERE status = 'active' AND expires_at > datetime('now')").first<{ n: number }>(),
    env.DB.prepare("SELECT COALESCE(SUM(paid_idr), 0) AS total FROM licenses WHERE created_at > datetime('now', '-30 days')").first<{ total: number }>(),
    env.DB.prepare(
      `SELECT s.market, h.action, h.entry, h.exit_price FROM signal_history h JOIN symbols s ON s.symbol = h.symbol WHERE h.outcome IS NOT NULL AND h.generated_at > ?`,
    ).bind(nowSec() - 365 * 86400).all<any>(),
    env.DB.prepare('SELECT a.*, u.email FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 50').all(),
    env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE last_seen_at > datetime('now', '-5 minutes')) AS online,
         (SELECT COUNT(*) FROM users WHERE last_seen_at > datetime('now', '-1 day')) AS active24h,
         (SELECT COUNT(*) FROM audit_log WHERE action = 'login' AND created_at > datetime('now', '-1 day')) AS logins24h,
         (SELECT COUNT(*) FROM users WHERE created_at > datetime('now', '-7 days')) AS new7d`,
    ).first(),
  ]);
  return json({ users: users.results, activeLicenses: lic?.n ?? 0, revenue30d: revenue?.total ?? 0, accuracy: ['IDX', 'US', 'CRYPTO'].map((m) => { const x = splitStats(acc.results.filter((r) => r.market === m), ROUND_TRIP_FEE_PCT); return { market: m, ...x.trade, avoid: x.avoid }; }).filter((x) => x.n || x.avoid.n), audit: audits.results, activity });
});

// ---------- Aplikasi Android (versi & unduhan, dipakai APK & halaman promo HomeTech) ----------
const GH_RELEASE = 'https://github.com/muchlis7771-svg/trading-analisa/releases/latest/download';
const APK_URL = `${GH_RELEASE}/jtrading.apk`;

async function publicApps(): Promise<Response> {
  let info: { version?: string; versionCode?: number; built_at?: string } = {};
  try {
    const r = await fetch(`${GH_RELEASE}/version.json`, { cf: { cacheTtl: 300, cacheEverything: true } } as RequestInit);
    if (r.ok) info = await r.json();
  } catch {
    // belum ada rilis APK / GitHub tidak terjangkau
  }
  return new Response(
    JSON.stringify({
      app: 'JTRADING',
      version: info.version ?? null,
      versionCode: info.versionCode ?? 0,
      built_at: info.built_at ?? null,
      web: 'https://trading-analisa.muchlis7771.workers.dev/',
      register: 'https://trading-analisa.muchlis7771.workers.dev/#/register',
      login: 'https://trading-analisa.muchlis7771.workers.dev/#/login',
      downloads: { android: 'https://trading-analisa.muchlis7771.workers.dev/download/jtrading.apk' },
    }),
    {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=60',
      },
    },
  );
}

// ---------- Entry ----------
export default {
  async fetch(req: Request, env: Env, ec: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // APK Android: file disimpan di GitHub Releases (gratis), dibangun otomatis oleh GitHub Actions.
    if (url.pathname === '/download/jtrading.apk') return Response.redirect(APK_URL, 302);
    if (url.pathname === '/api/public/apps') return publicApps();
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    // Perlindungan CSRF sederhana: request yang mengubah data harus dari origin yang sama.
    if (req.method !== 'GET') {
      const origin = req.headers.get('Origin');
      if (origin && origin !== url.origin) return json({ error: 'Origin tidak diizinkan' }, 403);
    }
    try {
      await ensureSchema(env);
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.pattern);
        if (!m) continue;
        const params: Record<string, string> = {};
        r.keys.forEach((k, i) => (params[k] = m[i + 1]));
        const ctx = await loadAuth(req, env);
        return await r.handler(req, env, ctx, params, ec);
      }
      return json({ error: 'Tidak ditemukan' }, 404);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Terjadi kesalahan server' }, 500);
    }
  },

  async scheduled(_ev: ScheduledController, env: Env, ec: ExecutionContext) {
    ec.waitUntil(
      ensureSchema(env)
        .then(() => runIngest(env))
        .then(async (r) => {
          console.log('ingest', JSON.stringify(r));
          if (r.errors.length) await audit(env, null, 'ingest.error', r.errors.slice(0, 5));
        }),
    );
  },
};
