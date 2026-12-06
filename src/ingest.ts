// Pengambilan data terjadwal + analisa.
// Batas paket gratis Workers: 50 subrequest (fetch) per eksekusi dan CPU 10 ms,
// jadi tiap eksekusi hanya memproses sebagian saham (bergiliran, yang paling lama
// belum diperbarui lebih dulu).

import type { Bar } from './analysis/indicators.ts';
import { analyze, Market, MARKET_UTC_OFFSET } from './analysis/signal.ts';
import { fetchNews } from './data/news.ts';
import { fetchChart } from './data/yahoo.ts';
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

/** Apakah bursa sedang buka (dengan kelonggaran 30 menit setelah tutup). */
export function marketOpen(market: Market, d = new Date()): boolean {
  const off = MARKET_UTC_OFFSET[market];
  const local = new Date(d.getTime() + off * 3600_000);
  const dow = local.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const m = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (market === 'IDX') return m >= 9 * 60 && m <= 16 * 60 + 45; // 09:00-16:15 WIB + 30 mnt
  // US: 09:30-16:00 ET. Offset tetap -5 (EST); saat musim panas (EDT) jendela digeser 1 jam lebih awal.
  return m >= 8 * 60 + 30 && m <= 16 * 60 + 30;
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
function resolveOutcomes(history: { id: number; generated_at: number; action: string; target: number; stop_loss: number }[], bars: Bar[]) {
  const updates: { id: number; outcome: string }[] = [];
  for (const h of history) {
    const after = bars.filter((b) => b.ts > h.generated_at);
    let outcome: string | null = null;
    for (const b of after) {
      const long = h.action === 'BUY';
      if (long ? b.low <= h.stop_loss : b.high >= h.stop_loss) { outcome = 'stop'; break; }
      if (long ? b.high >= h.target : b.low <= h.target) { outcome = 'target'; break; }
    }
    if (!outcome && nowSec() - h.generated_at > 36 * 3600) outcome = 'expired';
    if (outcome) updates.push({ id: h.id, outcome });
  }
  return updates;
}

export async function analyzeSymbol(env: Env, s: Pick<SymbolRow, 'symbol' | 'market'>) {
  const [intraday, daily, sent] = await Promise.all([
    loadBars(env, s.symbol, '15m', 400),
    loadBars(env, s.symbol, '1d', 300),
    newsSentiment(env, s.symbol),
  ]);
  const sig = analyze(intraday, daily, s.market, sent);
  if (!sig) return null;
  const ts = intraday[intraday.length - 1].ts;
  const prev = await env.DB.prepare('SELECT action FROM signals WHERE symbol = ?').bind(s.symbol).first<{ action: string }>();
  const stmts = [
    env.DB.prepare(
      `INSERT OR REPLACE INTO signals (symbol, generated_at, price, action, score, confidence, entry, target, stop_loss, reasons, indicators, details)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(s.symbol, ts, sig.price, sig.action, sig.score, sig.confidence, sig.entry, sig.target, sig.stopLoss, JSON.stringify(sig.reasons), JSON.stringify(sig.indicators), JSON.stringify({ patterns: sig.patterns, flow: sig.flow })),
  ];
  if (sig.action !== 'HOLD' && prev?.action !== sig.action) {
    stmts.push(
      env.DB.prepare('INSERT INTO signal_history (symbol, generated_at, action, score, entry, target, stop_loss) VALUES (?,?,?,?,?,?,?)')
        .bind(s.symbol, ts, sig.action, sig.score, sig.entry, sig.target, sig.stopLoss),
    );
  }
  const open = await env.DB.prepare(
    'SELECT id, generated_at, action, target, stop_loss FROM signal_history WHERE symbol = ? AND outcome IS NULL AND target IS NOT NULL',
  )
    .bind(s.symbol)
    .all<{ id: number; generated_at: number; action: string; target: number; stop_loss: number }>();
  for (const u of resolveOutcomes(open.results, intraday)) {
    stmts.push(env.DB.prepare('UPDATE signal_history SET outcome = ? WHERE id = ?').bind(u.outcome, u.id));
  }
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
export async function runIngest(env: Env, force = false): Promise<IngestReport> {
  const report: IngestReport = { processed: [], errors: [], fetches: 0 };
  const markets = (['IDX', 'US'] as Market[]).filter((m) => force || marketOpen(m));
  const rows = await env.DB.prepare(
    `SELECT symbol, name, market, last_intraday_at, last_daily_at, last_news_at, history_backfilled FROM symbols
     WHERE active = 1 ORDER BY COALESCE(last_intraday_at, '1970-01-01') ASC`,
  ).all<SymbolRow>();
  const batch = Number(env.BATCH_SIZE ?? 6);

  let cost = 0;
  for (const s of rows.results) {
    if (cost >= batch || report.fetches >= FETCH_BUDGET - 3) break;
    const needIntraday = markets.includes(s.market) || s.last_intraday_at === null;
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
      await analyzeSymbol(env, s);
      report.processed.push(s.symbol);
    } catch (e) {
      report.errors.push(`${s.symbol}: ${String(e)}`);
    }
  }

  // Bersihkan data lama supaya tetap di bawah kuota D1 gratis.
  if (new Date().getUTCMinutes() < 10) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM price_bars WHERE interval = '15m' AND ts < ?").bind(nowSec() - 90 * 86400),
      env.DB.prepare('DELETE FROM news_items WHERE published_at < ?').bind(nowSec() - 30 * 86400),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')"),
    ]);
  }
  return report;
}
