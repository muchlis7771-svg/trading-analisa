// Pelatihan harian mesin belajar JTRADING, dijalankan GitHub Actions (gratis untuk repo publik)
// karena Worker Cloudflare gratis dibatasi CPU 10 ms. Hasilnya (bobot faktor per saham + hasil uji
// walk-forward) ditulis ke JSON; Worker JTRADING mengambilnya dan langsung memakainya.
// Pemakaian: node --experimental-strip-types scripts/learn-ci.ts <file-output>
import { writeFileSync } from 'node:fs';
import type { Bar } from '../src/analysis/indicators.ts';
import { learnWeights } from '../src/analysis/learn.ts';
import { PROFILES } from '../src/analysis/signal.ts';
import { learnDaily } from '../src/analysis/dailylearn.ts';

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

const symbols: { symbol: string; market: 'IDX' | 'US' }[] = await (await fetch(SERVER + '/api/public/symbols')).json() as any;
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
let failed = 0;
// Indeks & VIX riwayat penuh untuk menandai kondisi pasar (krisis, bergejolak, tren turun, normal).
const [jkse, gspc, vix] = await Promise.all([chart('^JKSE', '1d', 'max'), chart('^GSPC', '1d', 'max'), chart('^VIX', '1d', 'max')]);
console.log(`indeks: JKSE ${jkse.length} hari, S&P ${gspc.length} hari, VIX ${vix.length} hari`);
for (const s of symbols) {
  try {
    const [yahoo15, full, arch] = await Promise.all([chart(s.symbol, '15m', '60d'), chart(s.symbol, '1d', 'max'), archive15m(s.symbol)]);
    const intraday = merge(arch, yahoo15);
    const daily = full.slice(-520);
    const r: any = learnWeights(intraday, daily, s.market, PROFILES.day);
    const d = learnDaily(full, s.market === 'IDX' ? jkse : gspc, vix, s.market);
    if (r) {
      if (d) r.daily = d;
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
writeFileSync(out, JSON.stringify({ trainedAt: new Date().toISOString(), results }));
console.log(`selesai: ${Object.keys(results).length} saham, gagal ${failed}`);
if (!Object.keys(results).length) process.exit(1);
