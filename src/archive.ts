// Arsip bar 5 menit harian di D1: dijalankan otomatis setelah bursa tutup, tanpa perlu membuka aplikasi.
// 1 baris per saham per hari (teks padat ±3 KB) -> 70 saham x 250 hari ≈ 50 MB/tahun. Disimpan maks. 4 tahun.
import { exchangeOffset, marketStatus } from './analysis/calendar.ts';
import type { Bar } from './analysis/indicators.ts';
import type { Market } from './analysis/signal.ts';
import { fetchChart } from './data/yahoo.ts';
import type { Env } from './lib/http.ts';

export const ARCHIVE_PER_RUN = 3;
const KEEP_DAYS = 4 * 365;

const dayOf = (market: Market, ts: number) => new Date((ts + exchangeOffset(market, ts) * 3600) * 1000).toISOString().slice(0, 10);

export function packBars(bars: Bar[]): string {
  const t0 = bars[0].ts;
  return t0 + '|' + bars.map((b) => [Math.round((b.ts - t0) / 60), b.open, b.high, b.low, b.close, b.volume].join(',')).join(';');
}

export function unpackBars(s: string): Bar[] {
  const [t0s, rest] = s.split('|');
  const t0 = Number(t0s);
  if (!rest) return [];
  return rest.split(';').map((r) => {
    const [m, open, high, low, close, volume] = r.split(',').map(Number);
    return { ts: t0 + m * 60, open, high, low, close, volume };
  });
}

/** Kelompokkan bar 5 menit per tanggal bursa; hanya hari yang sesinya sudah selesai. */
export function splitDays(market: Market, bars: Bar[], nowTs: number): Map<string, Bar[]> {
  const st = marketStatus(market, nowTs);
  const out = new Map<string, Bar[]>();
  for (const b of bars) {
    if (!(b.close > 0)) continue;
    const d = dayOf(market, b.ts);
    if (d === st.today && st.phase !== 'sudah tutup') continue; // sesi hari ini belum selesai
    if (!out.has(d)) out.set(d, []);
    out.get(d)!.push(b);
  }
  return out;
}

/** Arsipkan beberapa saham per eksekusi cron, hanya saat bursanya tidak sedang buka. */
export async function archiveIntraday(env: Env, nowTs = Math.floor(Date.now() / 1000)): Promise<{ fetches: number; stored: number; error?: string }> {
  const closed = (['IDX', 'US'] as Market[]).filter((m) => !marketStatus(m, nowTs).open);
  if (!closed.length) return { fetches: 0, stored: 0 };
  const rows = await env.DB.prepare(
    `SELECT s.symbol, s.market, (SELECT MAX(day) FROM intraday_archive a WHERE a.symbol = s.symbol) AS last
     FROM symbols s WHERE s.active = 1`,
  ).all<{ symbol: string; market: Market; last: string | null }>();
  const due = rows.results
    .filter((r) => closed.includes(r.market) && (!r.last || r.last < marketStatus(r.market, nowTs).lastSession))
    .sort((a, b) => (a.last ?? '').localeCompare(b.last ?? ''))
    .slice(0, ARCHIVE_PER_RUN);
  let fetches = 0, stored = 0, error: string | undefined;
  for (const r of due) {
    try {
      const q = await fetchChart(r.symbol, '5m', '5d');
      fetches++;
      const days = [...splitDays(r.market, q.bars, nowTs)].filter(([d, b]) => (!r.last || d > r.last) && b.length >= 6);
      if (!days.length) {
        // tidak ada data baru (mis. saham disuspensi): tandai agar tidak dicoba terus hari ini
        await env.DB.prepare('INSERT OR IGNORE INTO intraday_archive (symbol, day, bars, n) VALUES (?,?,?,0)').bind(r.symbol, marketStatus(r.market, nowTs).lastSession, '0|').run();
        continue;
      }
      await env.DB.batch(days.map(([d, b]) => env.DB.prepare('INSERT OR REPLACE INTO intraday_archive (symbol, day, bars, n) VALUES (?,?,?,?)').bind(r.symbol, d, packBars(b), b.length)));
      stored += days.length;
    } catch (e) {
      error = 'arsip: ' + String(e).slice(0, 150);
    }
  }
  if (due.length) {
    const cut = new Date((nowTs - KEEP_DAYS * 86400) * 1000).toISOString().slice(0, 10);
    await env.DB.prepare('DELETE FROM intraday_archive WHERE day < ?').bind(cut).run();
  }
  return { fetches, stored, error };
}

export async function loadArchive(env: Env, symbol: string, days: number): Promise<Bar[]> {
  const r = await env.DB.prepare('SELECT bars FROM intraday_archive WHERE symbol = ? AND n > 0 ORDER BY day DESC LIMIT ?').bind(symbol, days).all<{ bars: string }>();
  return r.results.reverse().flatMap((x) => unpackBars(x.bars));
}

export async function archiveStats(env: Env) {
  return env.DB.prepare('SELECT COUNT(*) AS rows, COUNT(DISTINCT symbol) AS symbols, MIN(day) AS first, MAX(day) AS last, SUM(LENGTH(bars)) AS bytes FROM intraday_archive WHERE n > 0').first<any>();
}
