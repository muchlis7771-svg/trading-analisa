// Pelatihan harian mesin belajar JTRADING, dijalankan GitHub Actions (gratis untuk repo publik)
// karena Worker Cloudflare gratis dibatasi CPU 10 ms. Hasilnya (bobot faktor per saham + hasil uji
// walk-forward) ditulis ke JSON; Worker JTRADING mengambilnya dan langsung memakainya.
// Pemakaian: node --experimental-strip-types scripts/learn-ci.ts <file-output>
import { writeFileSync } from 'node:fs';
import type { Bar } from '../src/analysis/indicators.ts';
import { learnWeights } from '../src/analysis/learn.ts';
import { PROFILES } from '../src/analysis/signal.ts';

const SERVER = process.env.JTRADING_SERVER_URL ?? 'https://trading-analisa.muchlis7771.workers.dev';
const out = process.argv[2] ?? 'latest.json';

async function chart(symbol: string, interval: string, range: string): Promise<Bar[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; jtrading-learn/1.0)' } });
  if (!res.ok) throw new Error(`${symbol} ${interval}: HTTP ${res.status}`);
  const r = (await res.json() as any).chart.result[0];
  const q = r.indicators.quote[0];
  return (r.timestamp ?? [])
    .map((ts: number, i: number) => ({ ts, open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume[i] ?? 0 }))
    .filter((b: Bar) => b.open != null && b.close != null && b.high != null && b.low != null);
}

const symbols: { symbol: string; market: 'IDX' | 'US' }[] = await (await fetch(SERVER + '/api/public/symbols')).json() as any;
const results: Record<string, unknown> = {};
let failed = 0;
for (const s of symbols) {
  try {
    const [intraday, daily] = await Promise.all([chart(s.symbol, '15m', '60d'), chart(s.symbol, '1d', '2y')]);
    const r = learnWeights(intraday, daily, s.market, PROFILES.day);
    if (r) {
      results[s.symbol] = r;
      console.log(s.symbol, r.accepted ? 'DIPAKAI' : 'standar', JSON.stringify(r.test.base), '->', JSON.stringify(r.test.learned));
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
