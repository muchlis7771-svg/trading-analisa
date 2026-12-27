// Notifikasi Telegram untuk headadmin: bot dibuat sendiri lewat @BotFather, token disimpan di D1 (tidak pernah dikirim balik ke browser).
import { ROUND_TRIP_FEE_PCT } from './analysis/signal.ts';
import { displaySymbol, MIN_BUY_SCORE } from './analysis/orders.ts';
import { HttpError, nowSec } from './lib/http.ts';
import type { Env } from './lib/http.ts';

type Tg = { token: string; bot: string; code: string; chat: string };

export async function getTg(env: Env): Promise<Tg> {
  const r = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('tg_token','tg_bot','tg_code','tg_chat')").all<{ key: string; value: string }>();
  const m = Object.fromEntries(r.results.map((x) => [x.key, x.value]));
  return { token: m.tg_token ?? '', bot: m.tg_bot ?? '', code: m.tg_code ?? '', chat: m.tg_chat ?? '' };
}

const put = (env: Env, key: string, value: string) => env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(key, value);

async function tgApi(token: string, method: string, payload: Record<string, unknown> = {}) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!j.ok) throw new HttpError(400, 'Telegram: ' + (j.description || 'HTTP ' + res.status));
  return j.result;
}

export async function tgStatus(env: Env) {
  const t = await getTg(env);
  return {
    hasToken: !!t.token,
    bot: t.bot || null,
    linked: !!t.chat,
    linkUrl: t.bot && t.code && !t.chat ? `https://t.me/${t.bot}?start=${t.code}` : null,
  };
}

export async function tgSaveToken(env: Env, token: string) {
  token = String(token || '').trim();
  if (!/^\d{6,12}:[A-Za-z0-9_-]{30,50}$/.test(token)) throw new HttpError(400, 'Format token tidak cocok. Salin token lengkap dari BotFather (angka:huruf).');
  const me = await tgApi(token, 'getMe');
  const code = 'jt' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  await env.DB.batch([put(env, 'tg_token', token), put(env, 'tg_bot', String(me.username)), put(env, 'tg_code', code), put(env, 'tg_chat', '')]);
  return tgStatus(env);
}

export async function tgLink(env: Env) {
  const t = await getTg(env);
  if (!t.token) throw new HttpError(400, 'Simpan token bot dulu');
  const ups: any[] = await tgApi(t.token, 'getUpdates', { limit: 100, allowed_updates: ['message'] });
  const hit = ups.map((u) => u.message).filter(Boolean).reverse().find((m) => String(m.text || '').trim() === '/start ' + t.code);
  if (!hit) return { ...(await tgStatus(env)), found: false };
  await env.DB.batch([put(env, 'tg_chat', String(hit.chat.id))]);
  await tgApi(t.token, 'sendMessage', { chat_id: hit.chat.id, text: '✅ JTRADING terhubung. Anda akan menerima notifikasi peluang beli kripto yang lolos filter Mode Ketat.\n\nBukan jaminan untung; selalu pasang stop-loss.' });
  return { ...(await tgStatus(env)), found: true };
}

export async function tgClear(env: Env) {
  await env.DB.prepare("DELETE FROM settings WHERE key IN ('tg_token','tg_bot','tg_code','tg_chat')").run();
}

export async function tgSend(env: Env, text: string) {
  const t = await getTg(env);
  if (!t.token || !t.chat) return false;
  await tgApi(t.token, 'sendMessage', { chat_id: t.chat, text, parse_mode: 'HTML', disable_web_page_preview: true });
  return true;
}

const f = (n: number | null | undefined) =>
  n == null || !isFinite(n) ? '–' : Math.abs(n) >= 1 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toPrecision(4);
const pc = (n: number) => (Math.round(n * 100) / 100).toString();
const rp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID');

export type CryptoAlert = {
  symbol: string; price: number; entry: number; target: number; stop: number; score: number; agreement: number;
  rsi: number | null; patterns: string[]; reasons: string[]; usdidr: number | null;
  marketTest: { trades: number; winRate: number; exp: number } | null;
  live: { n: number; wins: number } | null;
  prob?: { p: number; n: number; exp: number } | null;
  strictOk?: boolean;
};

export function cryptoAlertText(a: CryptoAlert, site: string) {
  const risk = ((a.entry - a.stop) / a.entry) * 100, reward = ((a.target - a.entry) / a.entry) * 100;
  const idr = (x: number) => (a.usdidr ? ` (≈ ${rp(x * a.usdidr)})` : '');
  const mt = a.marketTest && a.marketTest.trades >= 30
    ? `Uji 30 hari pasar kripto (dengan biaya): menang ${a.marketTest.winRate}% dari ${a.marketTest.trades} transaksi, rata-rata ${a.marketTest.exp >= 0 ? '+' : ''}${pc(a.marketTest.exp)}%/transaksi.${a.marketTest.exp <= 0 ? ' ⚠️ Masih rugi rata-rata: pakai modal kecil.' : ''}`
    : 'Uji pasar kripto belum cukup data.';
  const lv = a.live && a.live.n ? `Rekam jejak live ${displaySymbol(a.symbol).replace('-USD', '')}: ${a.live.wins}/${a.live.n} untung.` : '';
  return [
    `🪙 <b>Peluang BELI ${displaySymbol(a.symbol).replace('-USD', '')}</b> (JTRADING)${a.prob ? ` · peluang ${Math.round(a.prob.p)}% (uji)` : ''}`,
    a.strictOk ? '✅ Lolos Mode Ketat' : '⚠️ <b>Bukan BELI Mode Ketat</b> (ada syarat yang belum lolos / uji pasar masih rugi): modal kecil saja.',
    a.prob ? `Peluang untung setelah biaya: <b>${Math.round(a.prob.p)}%</b> dari ${a.prob.n} sinyal serupa di uji (rata-rata ${a.prob.exp >= 0 ? '+' : ''}${pc(a.prob.exp)}%/transaksi).` : '',
    `Harga: $${f(a.price)}${idr(a.price)}`,
    '',
    `🟢 Masuk (limit): <b>$${f(a.entry)}</b>${idr(a.entry)}`,
    `🎯 Ambil untung: <b>$${f(a.target)}</b> (+${pc(reward)}%)`,
    `🛑 Stop-loss: <b>$${f(a.stop)}</b> (−${pc(risk)}%)`,
    `Skor ${Math.round(a.score)} · faktor searah ${Math.round(a.agreement)}%${a.rsi != null ? ` · RSI ${Math.round(a.rsi)}` : ''}`,
    a.patterns.length ? `Candle: ${a.patterns.slice(0, 3).join(', ')}` : '',
    '',
    '<b>Alasan utama:</b>',
    ...a.reasons.slice(0, 4).map((r) => '• ' + r.replace(/[<>&]/g, '')),
    '',
    mt, lv,
    `Saran: risiko maks. 1–2% modal. Contoh modal $1.000, risiko 1% = $10, beli ±$${f(Math.min(1000, 10 / ((risk + ROUND_TRIP_FEE_PCT.CRYPTO) / 100)))} (pasang stop-loss langsung). Order berlaku ±30 menit; batalkan bila harga sudah lari jauh di atas entry. Posisi ditutup paling lambat 5 hari bila target dan stop belum kena.`,
    '',
    `Detail: ${site}/#/stock/${encodeURIComponent(a.symbol)}`,
    '<i>Bukan rekomendasi investasi dan tidak menjamin untung.</i>',
  ].filter((x, i, arr) => x !== '' || arr[i - 1] !== '').join('\n');
}

// Dipanggil ingest tiap analisa kripto. Kirim bila peluang terkalibrasi >= 50% atau lolos filter inti Mode Ketat.
// Maks. 1 pesan per koin tiap 3 jam supaya tidak banjir.
export async function maybeAlertCrypto(env: Env, a: CryptoAlert, dailyUp: boolean) {
  if (!(a.entry > a.stop && a.target > a.entry)) return false;
  const core = a.score >= MIN_BUY_SCORE && a.agreement >= 75 && dailyUp && !(a.rsi != null && a.rsi > 70);
  const good = !!a.prob && a.prob.p >= 50;
  if (!core && !good) return false;
  a.strictOk = core && !!a.marketTest && a.marketTest.trades >= 100 && a.marketTest.exp > 0;
  const t = await getTg(env);
  if (!t.token || !t.chat) return false;
  const key = 'tg_last:' + a.symbol;
  const last = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  if (last && nowSec() - Number(last.value) < 3 * 3600) return false;
  const site = env.PUBLIC_URL || 'https://trading-analisa.muchlis7771.workers.dev';
  try {
    await tgSend(env, cryptoAlertText(a, site));
    await env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(key, String(nowSec())).run();
    return true;
  } catch {
    return false;
  }
}

/** Peringatan sistem ke headadmin (maks. 1 per jenis tiap 6 jam). */
export async function tgSystemAlert(env: Env, kind: string, text: string) {
  const t = await getTg(env);
  if (!t.token || !t.chat) return false;
  const key = 'tg_sys:' + kind;
  const last = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  if (last && nowSec() - Number(last.value) < 6 * 3600) return false;
  try {
    await tgSend(env, '⚠️ <b>JTRADING penjaga</b>\n' + text);
    await env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(key, String(nowSec())).run();
    return true;
  } catch {
    return false;
  }
}
