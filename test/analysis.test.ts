import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ema, rsi, sma } from '../src/analysis/indicators.ts';
import type { Bar } from '../src/analysis/indicators.ts';
import { analyze, backtest, idxTick, roundPrice } from '../src/analysis/signal.ts';
import { sentimentScore } from '../src/analysis/sentiment.ts';
import { parseRss } from '../src/data/news.ts';

function makeBars(n: number, start: number, drift: number, stepSec = 900, seed = 1): Bar[] {
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647) - 0.5;
  const bars: Bar[] = [];
  let p = start;
  // mulai Senin 2026-11-02 02:00 UTC (09:00 WIB)
  let ts = Date.UTC(2026, 10, 2, 2, 0) / 1000;
  for (let i = 0; i < n; i++) {
    const o = p;
    p = Math.max(1, p * (1 + drift + rnd() * 0.004));
    bars.push({ ts, open: o, high: Math.max(o, p) * 1.001, low: Math.min(o, p) * 0.999, close: p, volume: 1000 + Math.abs(rnd()) * 500 });
    ts += stepSec;
  }
  return bars;
}

test('sma/ema dasar', () => {
  assert.deepEqual(sma([1, 2, 3, 4], 2).slice(1), [1.5, 2.5, 3.5]);
  const e = ema([1, 2, 3, 4, 5], 3);
  assert.equal(e[2], 2);
  assert.ok(Math.abs(e[4] - 4) < 1e-9);
});

test('rsi naik terus = 100, turun terus = 0', () => {
  const up = Array.from({ length: 30 }, (_, i) => i + 1);
  assert.equal(rsi(up)[29], 100);
  const down = up.slice().reverse();
  assert.equal(rsi(down)[29], 0);
});

test('fraksi harga BEI', () => {
  assert.equal(idxTick(150), 1);
  assert.equal(idxTick(450), 2);
  assert.equal(idxTick(1500), 5);
  assert.equal(idxTick(4000), 10);
  assert.equal(idxTick(9000), 25);
  assert.equal(roundPrice(9013, 'IDX', 'down'), 9000);
  assert.equal(roundPrice(1501, 'IDX', 'up'), 1505);
});

test('tren naik kuat menghasilkan BUY dengan rencana valid', () => {
  const daily = makeBars(120, 1000, 0.004, 86400, 7);
  const intra = makeBars(200, daily[daily.length - 1].close, 0.0015, 900, 3);
  intra.forEach((b) => (b.ts += 200 * 86400));
  const s = analyze(intra, daily, 'IDX', 0.5)!;
  assert.equal(s.action, 'BUY');
  assert.ok(s.stopLoss! < s.entry! && s.entry! < s.target!);
  assert.equal(s.entry! % idxTick(s.entry!), 0);
});

test('tren turun kuat menghasilkan SELL', () => {
  const daily = makeBars(120, 5000, -0.002, 86400, 11);
  const intra = makeBars(200, daily[daily.length - 1].close, -0.0006, 900, 5);
  intra.forEach((b) => (b.ts += 200 * 86400));
  const s = analyze(intra, daily, 'US', -0.5)!;
  assert.equal(s.action, 'SELL');
  assert.ok(s.target! < s.entry! && s.entry! < s.stopLoss!);
});

test('backtest berjalan dan konsisten', () => {
  const daily = makeBars(200, 1000, 0.001, 86400, 9);
  const intra = makeBars(1200, 1000, 0.0002, 900, 13);
  intra.forEach((b) => (b.ts += 210 * 86400));
  const r = backtest(intra, daily, 'IDX');
  assert.equal(r.wins + r.losses, r.trades);
  assert.ok(r.winRate >= 0 && r.winRate <= 100);
});

test('sentimen kata kunci', () => {
  assert.ok(sentimentScore('Laba BBCA naik, saham menguat') > 0);
  assert.ok(sentimentScore('Saham GOTO anjlok setelah rugi membengkak') < 0);
  assert.equal(sentimentScore('Rapat umum pemegang saham digelar'), 0);
});

test('parse RSS Google News', () => {
  const xml = `<rss><channel><item><title><![CDATA[BBCA cetak laba rekor &amp; dividen]]></title><link>https://x.test/a</link><pubDate>Fri, 04 Dec 2026 03:00:00 GMT</pubDate><source url="https://k.test">Kontan</source></item></channel></rss>`;
  const [n] = parseRss(xml);
  assert.equal(n.title, 'BBCA cetak laba rekor & dividen');
  assert.equal(n.source, 'Kontan');
  assert.ok(n.sentiment > 0);
});

test('profil per jam: stop lebih rapat dan backtest berjalan', async () => {
  const { PROFILES } = await import('../src/analysis/signal.ts');
  const daily = makeBars(120, 1000, 0.004, 86400, 7);
  const intra = makeBars(300, daily[daily.length - 1].close, 0.0008, 300, 3);
  intra.forEach((b) => (b.ts += 200 * 86400));
  const d = analyze(intra, daily, 'IDX', 0.5, PROFILES.day)!;
  const h = analyze(intra, daily, 'IDX', 0.5, PROFILES.hour)!;
  if (d.entry && h.entry) assert.ok(h.entry - h.stopLoss! <= d.entry - d.stopLoss!);
  const r = backtest(intra, daily, 'IDX', PROFILES.hour);
  assert.equal(r.wins + r.losses, r.trades);
});

test('pola candlestick: bullish engulfing & hammer', async () => {
  const { detectPatterns } = await import('../src/analysis/patterns.ts');
  const mk = (o: number, h: number, l: number, c: number, i: number) => ({ ts: i, open: o, high: h, low: l, close: c, volume: 1 });
  const down = [mk(110, 111, 107, 108, 0), mk(108, 109, 105, 106, 1), mk(106, 107, 103, 104, 2), mk(104, 105, 101, 102, 3), mk(102, 103, 99, 100, 4), mk(100, 101, 97, 98, 5)];
  const eng = [...down, mk(98, 98.5, 96, 96.5, 6), mk(96, 100, 95.5, 99.5, 7)];
  assert.ok(detectPatterns(eng, 7).some((p) => p.name === 'Bullish engulfing' && p.bias === 1));
  const ham = [...down, mk(97, 98.6, 92, 98.5, 6)];
  assert.ok(detectPatterns(ham, 6).some((p) => p.name.startsWith('Hammer')));
});

test('aliran dana: volume besar di candle naik = akumulasi', async () => {
  const { buildFlow, flowAt } = await import('../src/analysis/flow.ts');
  const bars = Array.from({ length: 40 }, (_, i) => {
    const up = i % 2 === 0;
    const o = 100, c = up ? 101.8 : 99.8;
    return { ts: i * 86400, open: o, high: 102, low: 99.5, close: c, volume: up ? 5000 : 1000 };
  });
  const r = flowAt(bars, buildFlow(bars), 39)!;
  assert.ok(r.score > 0, JSON.stringify(r));
  assert.match(r.status, /Akumulasi/);
});

test('parse RSS Bing: URL asli & sumber', () => {
  const xml = `<rss><channel><item><title>Saham BBCA melonjak</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fx.test%2fberita&amp;c=1</link><description>Laba naik</description><pubDate>Fri, 04 Dec 2026 08:16:00 GMT</pubDate><News:Source>Katadata</News:Source></item></channel></rss>`;
  const [n] = parseRss(xml);
  assert.equal(n.url, 'https://x.test/berita');
  assert.equal(n.source, 'Katadata');
  assert.ok(n.sentiment > 0);
});

test('proyeksi 1-2-5 jam: rentang berurutan dan horizon lengkap', async () => {
  const { project } = await import('../src/analysis/projection.ts');
  const daily = makeBars(120, 1000, 0.001, 86400, 7);
  const intra = makeBars(900, daily[daily.length - 1].close, 0.0001, 300, 21);
  intra.forEach((b) => (b.ts += 200 * 86400));
  const p = project(intra, daily, 'IDX', 0, { factors: [{ text: 'uji', pts: 3 }] })!;
  assert.deepEqual(p.horizons.map((h) => h.hours), [1, 2, 5]);
  for (const h of p.horizons) assert.ok(h.low90 <= h.low68 && h.low68 <= h.medianPrice && h.medianPrice <= h.high68 && h.high68 <= h.high90);
  assert.ok(p.horizons[2].high68 - p.horizons[2].low68 >= p.horizons[0].high68 - p.horizons[0].low68);
  assert.ok(p.reasons.some((r: string) => r.endsWith('uji')));
});

test('faktor bertentangan menurunkan keyakinan dan ditandai', () => {
  const daily = makeBars(120, 1000, 0.004, 86400, 7);
  const intra = makeBars(200, daily[daily.length - 1].close, 0.0015, 900, 3);
  intra.forEach((b) => (b.ts += 200 * 86400));
  const clean = analyze(intra, daily, 'IDX', 0.5)!;
  const mixed = analyze(intra, daily, 'IDX', 0.5, undefined, { factors: [{ text: 'IHSG anjlok', pts: -10 }, { text: 'Rupiah melemah', pts: -8 }] })!;
  assert.ok(mixed.agreement < clean.agreement);
  assert.ok(mixed.conflicts.includes('IHSG anjlok'));
  assert.ok(mixed.reasons.some((r) => r.startsWith('⚠️') && r.includes('IHSG anjlok')));
  assert.ok(clean.reasons.some((r) => r.startsWith('✅')));
});
