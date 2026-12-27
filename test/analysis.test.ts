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

// ---------- Aliran asing, pemindai, perkiraan besok, pola jam ----------
import { foreignStats } from '../src/analysis/foreign.ts';
import { scoreSeries } from '../src/scanner.ts';
import { intradayProfile, projectNextDay } from '../src/analysis/forecast.ts';

test('foreignStats: net beli asing beruntun -> akumulasi + faktor positif', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    date: `2026-11-${String(20 + i).padStart(2, '0')}`, close: 1000 + i * 10, prev: 1000 + (i - 1) * 10,
    volume: 1_000_000, value: 1e9, freq: 1000, fbuy: 300_000, fsell: 100_000,
  }));
  const f = foreignStats(rows, new Date('2026-11-30T12:00:00Z'))!;
  assert.equal(f.status, 'Asing akumulasi kuat');
  assert.ok(f.streak >= 3);
  assert.ok(f.factors.some((x) => x.pts > 0));
});

test('scanner: momentum naik di dekat harga tertinggi -> skor positif', () => {
  const close = Array.from({ length: 40 }, (_, i) => 1000 + i * 3 + (i % 2 ? 2 : 0));
  const r = scoreSeries({ symbol: 'X.JK', ts: close.map((_, i) => i * 300), close, previousClose: 990 }, { foreignPct5: 5, signal: null })!;
  assert.ok(r.score > 0.5, 'skor ' + r.score);
  assert.ok(r.upTo > r.price && r.downTo < r.price);
});

test('projectNextDay & intradayProfile menghasilkan angka yang konsisten', () => {
  let p = 1000;
  const daily = Array.from({ length: 400 }, (_, i) => {
    const o = p; p = p * (1 + Math.sin(i * 1.7) * 0.01);
    return { ts: 1.6e9 + i * 86400, open: o, high: Math.max(o, p) * 1.005, low: Math.min(o, p) * 0.995, close: p, volume: 1e6 };
  });
  const f = projectNextDay(daily, 'IDX')!;
  assert.ok(f.low68 <= f.medianPrice && f.medianPrice <= f.high68);
  assert.ok(f.expLowWeak <= f.expLow && f.expHigh <= f.expHighStrong);
  const bars = [];
  for (let d = 0; d < 20; d++) for (let k = 0; k < 60; k++) {
    const ts = Date.UTC(2026, 10, 2 + d, 2, 0) / 1000 + k * 300; // 09:00 WIB
    const c = 1000 + k;
    bars.push({ ts, open: c - 0.5, high: c + 1, low: c - 1, close: c, volume: 1 });
  }
  const prof = intradayProfile(bars, 'IDX')!;
  assert.ok(prof.buckets.length >= 4);
  assert.equal(prof.usualLow!.label, '09:00–09:30');
});

import { dateLabel, isTradingDay, marketStatus, nextTradingDay } from '../src/analysis/calendar.ts';
test('kalender bursa: akhir pekan & libur resmi', () => {
  // Minggu 6 Des 2026 20:48 WITA (12:48 UTC)
  const st = marketStatus('IDX', Date.UTC(2026, 11, 6, 12, 48) / 1000);
  assert.equal(st.open, false);
  assert.equal(st.phase, 'akhir pekan');
  assert.equal(st.lastSession, '2026-12-04');
  assert.equal(st.nextSession, '2026-12-07');
  assert.equal(dateLabel(st.lastSession), 'Jumat, 4 Des 2026');
  assert.equal(isTradingDay('IDX', '2026-12-25'), false);
  assert.equal(nextTradingDay('IDX', '2026-12-23'), '2026-12-28');
  assert.equal(nextTradingDay('IDX', '2026-12-30'), '2027-01-04');
  // Senin 7 Des 2026 10:00 WIB -> buka
  assert.equal(marketStatus('IDX', Date.UTC(2026, 11, 7, 3, 0) / 1000).phase, 'buka');
  // Jumat 11:45 WIB -> istirahat (Jumat istirahat 11:30-14:00)
  assert.equal(marketStatus('IDX', Date.UTC(2026, 11, 11, 4, 45) / 1000).phase, 'istirahat');
  // AS: Kamis Thanksgiving 26 Nov 2026 libur
  assert.equal(marketStatus('US', Date.UTC(2026, 10, 26, 16, 0) / 1000).phase, 'libur bursa');
  // AS saat musim panas: 9:45 EDT = 13:45 UTC -> buka
  assert.equal(marketStatus('US', Date.UTC(2026, 6, 7, 13, 45) / 1000).phase, 'buka');
});

import { learnWeights } from '../src/analysis/learn.ts';
import { buildSeries, evaluateAt } from '../src/analysis/signal.ts';
test('mesin belajar: bobot 0..2, uji walk-forward, bobot memengaruhi skor', () => {
  const bars: Bar[] = [];
  let p = 1000;
  for (let i = 0; i < 900; i++) {
    const o = p; p = p * (1 + Math.sin(i / 9) * 0.004 + (i % 7 === 0 ? 0.002 : -0.0003));
    bars.push({ ts: 1.7e9 + Math.floor(i / 24) * 86400 + (i % 24) * 900, open: o, high: Math.max(o, p) * 1.002, low: Math.min(o, p) * 0.998, close: p, volume: 1000 + (i % 13) * 50 });
  }
  const daily: Bar[] = [];
  for (let d = 0; d < 300; d++) { const c = 900 + d; daily.push({ ts: 1.7e9 - (300 - d) * 86400, open: c - 2, high: c + 5, low: c - 5, close: c, volume: 1e6 }); }
  const r = learnWeights(bars, daily, 'IDX')!;
  assert.ok(r && r.samples > 100);
  for (const v of Object.values(r.weights)) assert.ok(v >= 0 && v <= 2);
  assert.ok(r.test.fromTs > bars[0].ts);
  const s = buildSeries(bars, daily, 'IDX');
  const a = evaluateAt(s, 600, 0)!, b = evaluateAt(s, 600, 0, undefined, undefined, { ema_intraday: 0, macd: 0, vwap: 0 })!;
  assert.notEqual(a.score, b.score);
  assert.ok(Object.keys(a.factorPts).length > 3);
  // Juara vs penantang: hasil uji dengan juara tidak pernah lebih buruk dari tanpa juara.
  const champs = [{ ema_intraday: 0.5, macd: 1.5 }, { vwap: 2, rsi: 0 }, r.weights];
  const without = r.accepted ? r.test.learned.totalPnlPct : r.test.base.totalPnlPct;
  for (const c of champs) {
    const k: any = learnWeights(bars, daily, 'IDX', undefined, c)!;
    const got = k.accepted ? k.test.learned.totalPnlPct : k.test.base.totalPnlPct;
    assert.ok(got >= without - 1e-9, `juara membuat hasil turun: ${got} < ${without}`);
    if (k.test.kept) assert.deepEqual(k.weights, c);
  }
});

test('regime & event risk: krisis, pemilu, deteksi berita', async () => {
  const { regimeOf, eventsOn, detectEventRisk } = await import('../src/analysis/regime.ts');
  assert.equal(regimeOf('IDX', '2020-03-20', 60, true, 2), 'krisis');
  assert.equal(regimeOf('IDX', '2023-06-01', 14, false, 1), 'normal');
  assert.ok(eventsOn('IDX', '2024-02-14').some((e) => e.kind === 'pemilu_id'));
  const r = detectEventRisk(['Demo besar ricuh di depan DPR', 'Kerusuhan meluas, toko dijarah', 'Rupiah anjlok tajam', 'Perang memanas', 'Sanksi baru', 'Krisis politik', 'Laba bank naik']);
  assert.equal(r.level, 'tinggi');
  assert.equal(detectEventRisk(['Laba bank naik', 'IHSG ditutup menguat']).level, 'rendah');
});

test('learnDaily: riwayat panjang sintetis menghasilkan ringkasan kondisi pasar', async () => {
  const { learnDaily } = await import('../src/analysis/dailylearn.ts');
  const bars = [];
  let p = 1000;
  const t0 = Date.UTC(2005, 0, 3) / 1000;
  for (let i = 0; i < 4000; i++) {
    p *= 1 + Math.sin(i / 7) * 0.01 + (i % 13 === 0 ? -0.02 : 0.002);
    bars.push({ ts: t0 + i * 86400 * 1.4, open: p, high: p * 1.01, low: p * 0.99, close: p, volume: 1e6 + (i % 5) * 1e5 });
  }
  const vix = bars.map((b, i) => ({ ...b, close: 15 + (i % 200 === 0 ? 20 : 0) }));
  const d = learnDaily(bars as any, bars as any, vix as any, 'IDX');
  assert.ok(d && d.years > 10 && d.regimes.length >= 1 && d.events.length > 0);
});

test('arsip 5 menit: padat-buka bolak-balik & hanya hari yang sesinya selesai', async () => {
  const { packBars, unpackBars, splitDays } = await import('../src/archive.ts');
  // Jumat 4 Des 2026, 09:00 WIB = 02:00 UTC
  const t0 = Date.UTC(2026, 11, 4, 2, 0) / 1000;
  const bars = Array.from({ length: 20 }, (_, i) => ({ ts: t0 + i * 300, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 1000 * i }));
  assert.deepEqual(unpackBars(packBars(bars)), bars);
  assert.equal(splitDays('IDX', bars, Date.UTC(2026, 11, 6, 3) / 1000).get('2026-12-04')?.length, 20); // Minggu: sudah selesai
  assert.equal(splitDays('IDX', bars, t0 + 3600).size, 0); // sesi masih berjalan
});

test('Mode Ketat: syarat & ukuran posisi', async () => {
  const { strictChecks, strictPass, positionSize } = await import('../src/analysis/strict.ts');
  const sig: any = { action: 'BUY', score: 70, agreement: 85, conflicts: [], entry: 1000, target: 1050, stopLoss: 975, indicators: { rsi: 60 }, factorPts: { trend_daily: 10, flow: 4 } };
  assert.ok(strictPass(strictChecks(sig, 'IDX', 1e10, { eventRisk: 'rendah', backtestPnlPct: 2, backtestTrades: 4 })));
  assert.ok(!strictPass(strictChecks(sig, 'IDX', 1e10, { eventRisk: 'tinggi' })));
  assert.ok(!strictPass(strictChecks({ ...sig, factorPts: { trend_daily: -5 } }, 'IDX', 1e10)));
  assert.ok(!strictPass(strictChecks(sig, 'IDX', 1e8))); // tidak likuid
  const p = positionSize(10_000_000, 1000, 975, 'IDX', 1)!;
  assert.equal(p.lots, 34); // risiko Rp100rb / (Rp25 + biaya 0,4% = Rp4) per lembar = 3448 lembar
  assert.ok(p.maxLoss <= 100_000);
});

test('backtest dengan data tertunda: antrian beli tidak mengejar harga', async () => {
  const { backtest, PROFILES, cancelAbove } = await import('../src/analysis/signal.ts');
  assert.equal(cancelAbove({ action: 'BUY', entry: 1000, target: 1040 }), 1010);
  const bars = [];
  let p = 1000;
  const t0 = Date.UTC(2026, 9, 1, 2, 0) / 1000;
  for (let i = 0; i < 1200; i++) { p *= 1 + Math.sin(i / 9) * 0.004; bars.push({ ts: t0 + i * 900, open: p, high: p * 1.003, low: p * 0.997, close: p, volume: 1e6 }); }
  const daily = bars.filter((_, i) => i % 24 === 23).map((b, i) => ({ ...b, ts: b.ts - 86400 * 400 + i * 86400 }));
  const a = backtest(bars as any, daily as any, 'IDX', PROFILES.day);
  const d = backtest(bars as any, daily as any, 'IDX', PROFILES.day, undefined, { delayBars: 1, fillBars: 2 });
  assert.ok(d.trades <= a.trades + 1);
});

test('belajar langsung: faktor yang benar naik, yang salah turun', async () => {
  const { applyOutcome, emptyOnline, combineWeights } = await import('../src/analysis/online.ts');
  let st = emptyOnline();
  st = applyOutcome(st, 'BUY', { vwap: 10, rsi: -8 }, 1.2, 'menang'); // VWAP mendukung & menang, RSI menentang
  assert.ok(st.adj.vwap! > 1 && st.adj.rsi! < 1);
  st = applyOutcome(st, 'BUY', { macd: 10 }, -1, 'kalah');
  assert.ok(st.adj.macd! < 1);
  assert.equal(st.n, 2); assert.equal(st.wins, 1);
  assert.equal(combineWeights(null, st, null), null); // < 3 hasil belum dipakai
  for (let i = 0; i < 200; i++) st = applyOutcome(st, 'BUY', { vwap: 10 }, 1, 'x');
  assert.ok(st.adj.vwap! <= 1.5);
  const w = combineWeights({ vwap: 1.6 }, st, null)!;
  assert.ok(w.vwap! <= 2);
});

test('Mode Ketat memblokir saham dengan rekam jejak live buruk', async () => {
  const { strictChecks, strictPass } = await import('../src/analysis/strict.ts');
  const sig: any = { action: 'BUY', score: 70, agreement: 85, conflicts: [], entry: 1000, target: 1050, stopLoss: 975, indicators: { rsi: 60 }, factorPts: { trend_daily: 10 } };
  assert.ok(!strictPass(strictChecks(sig, 'IDX', 1e10, { liveRecord: { n: 8, wins: 2, pnl: -4 } })));
  assert.ok(strictPass(strictChecks(sig, 'IDX', 1e10, { liveRecord: { n: 8, wins: 5, pnl: 3 } })));
  assert.ok(strictPass(strictChecks(sig, 'IDX', 1e10, { liveRecord: { n: 3, wins: 0, pnl: -3 } }))); // belum cukup data
});

import { judgeToday, exchangeSlot, patternBias } from '../src/analysis/today.ts';
const baseToday = {
  action: 'BUY', score: 62, confidence: 'tinggi', agreement: 85, dailyPatterns: ['Bullish engulfing'], flow: 'akumulasi', foreign: null,
  rsi: 58, dailyUptrend: true, regime: 'normal', eventRisk: 'rendah', macro: 0.1, marketChangePct: 0.3,
  live: null, backtest: { trades: 6, winRate: 60, pnl: 3.2 }, slot: null, dataAgeMin: 12,
};
test('layak hari ini: semua parameter mendukung = LAYAK', () => {
  const r = judgeToday(baseToday);
  assert.equal(r.verdict, 'LAYAK');
  assert.equal(patternBias('Shooting star (potensi pembalikan turun)'), -1);
  assert.equal(patternBias('Hammer (potensi pembalikan naik)'), 1);
});
test('layak hari ini: candle bearish, krisis atau rekam jejak buruk menurunkan', () => {
  assert.equal(judgeToday({ ...baseToday, dailyPatterns: ['Bearish engulfing'] }).verdict, 'PANTAU');
  assert.equal(judgeToday({ ...baseToday, regime: 'krisis' }).verdict, 'HINDARI');
  assert.equal(judgeToday({ ...baseToday, eventRisk: 'tinggi' }).verdict, 'HINDARI');
  assert.equal(judgeToday({ ...baseToday, live: { n: 6, winRate: 20, pnl: -5 } }).verdict, 'HINDARI');
  assert.equal(judgeToday({ ...baseToday, action: 'SELL' }).verdict, 'HINDARI');
  assert.equal(judgeToday({ ...baseToday, action: 'HOLD' }).verdict, 'PANTAU');
});
test('jam bursa: IDX WIB dan AS dengan DST', () => {
  assert.equal(exchangeSlot(Date.UTC(2026, 11, 7, 3, 0) / 1000, 'IDX').hour, 10); // 10.00 WIB
  assert.equal(exchangeSlot(Date.UTC(2026, 11, 7, 15, 0) / 1000, 'US').hour, 10); // 10.00 EST
  assert.equal(exchangeSlot(Date.UTC(2026, 6, 7, 14, 0) / 1000, 'US').hour, 10); // 10.00 EDT
  assert.equal(exchangeSlot(Date.UTC(2026, 11, 7, 3, 0) / 1000, 'IDX').weekday, 1); // Senin
});

import { filterChecks, filterCtxAt, indexUpAt } from '../src/analysis/filters.ts';
test('filter masuk: jam sesi, harga buka, tren indeks tanpa melihat hari ini', () => {
  const t0 = Date.UTC(2026, 11, 7, 2, 0) / 1000; // 09.00 WIB Senin
  const bars = [0, 1, 2, 3].map((k) => ({ ts: t0 + k * 900, open: 100, high: 101, low: 99, close: k === 3 ? 99.5 : 100.5, volume: 1 }));
  const c1 = filterCtxAt(bars, 1, 'IDX', null);
  assert.equal(c1.minFromOpen, 15);
  assert.deepEqual(filterChecks({ skipOpenMin: 30 }, c1).length, 1);
  assert.equal(filterCtxAt(bars, 3, 'IDX', null).aboveDayOpen, false);
  // indeks: 30 hari naik, lalu hari ini anjlok -> tetap dianggap naik (hari ini belum selesai)
  const day = 86400, start = Date.UTC(2026, 10, 1, 17, 0) / 1000;
  const idx = Array.from({ length: 30 }, (_, k) => ({ ts: start + k * day, open: 100 + k, high: 101 + k, low: 99 + k, close: 100 + k, volume: 1 }));
  idx.push({ ts: Date.UTC(2026, 11, 6, 17, 0) / 1000, open: 50, high: 50, low: 40, close: 40, volume: 1 });
  assert.equal(indexUpAt(idx, 'IDX', t0), true);
});
test('pasar yang strateginya rugi di uji terbaru menurunkan nilai', () => {
  const r = judgeToday({ ...baseToday, marketTest: { trades: 600, winRate: 44, exp: -0.23 } });
  assert.notEqual(r.verdict, 'LAYAK');
});


import { marketOf, roundPrice as rp2 } from '../src/analysis/signal.ts';
import { positionSize } from '../src/analysis/strict.ts';
test('kripto: buka 24 jam termasuk akhir pekan, harga kecil, ukuran pecahan', () => {
  assert.equal(marketStatus('CRYPTO', Date.UTC(2026, 11, 6, 3, 0) / 1000).open, true); // Minggu
  assert.equal(marketOf('BTC-USD'), 'CRYPTO');
  assert.equal(marketOf('BBCA.JK'), 'IDX');
  assert.equal(marketOf('AAPL'), 'US');
  assert.ok(rp2(0.123456, 'CRYPTO', 'down') > 0.123 && rp2(0.123456, 'CRYPTO', 'down') <= 0.123456);
  const p = positionSize(1000, 47000, 46500, 'CRYPTO', 1)!;
  assert.ok(p.shares > 0 && p.shares < 1);
});

test('telegram crypto alert text has entry/stop/target and disclaimer', async () => {
  const { cryptoAlertText } = await import('../src/telegram.ts');
  const t = cryptoAlertText({ symbol: 'BTC-USD', price: 90000, entry: 89800, target: 91600, stop: 88600, score: 62, agreement: 80, rsi: 58, patterns: ['Hammer'], reasons: ['Tren <naik>'], usdidr: 16500, marketTest: { trades: 320, winRate: 38, exp: -0.43 }, live: null }, 'https://x');
  assert.ok(t.includes('$89,800') && t.includes('$88,600') && t.includes('$91,600'));
  assert.ok(t.includes('tidak menjamin') && t.includes('Masih rugi') && !t.includes('<naik>'));
});

test('calibrated chance uses the lower of train/test and needs enough samples', async () => {
  const { calibrate, probFor } = await import('../src/analysis/calibrate.ts');
  const mk = (score: number, win: boolean) => ({ score, agree: 80, pnl: win ? 1 : -1, target: win });
  const train = [...Array(30)].map((_, i) => mk(65, i < 18)); // 60%
  const test = [...Array(25)].map((_, i) => mk(66, i < 13)); // 52%
  const cal = calibrate(train, test);
  const p = probFor(cal, 64)!;
  assert.equal(p.p, 52);
  assert.equal(probFor(cal, 45), null);
});

test('extra methods: rule tester applies fee and one position at a time', async () => {
  const { testRule, stat, testMethod } = await import('../src/analysis/methods.ts');
  const bars = [...Array(300)].map((_, i) => { const p = 100 + Math.sin(i / 7) * 3 + i * 0.01; return { ts: i * 900, open: p, high: p + 0.6, low: p - 0.6, close: p + 0.1, volume: 1000 + (i % 5) * 100 }; });
  const t = testRule(bars, 'US', (i) => i % 50 === 0);
  assert.ok(t.length > 0 && t.length <= 6);
  const st = stat(t);
  assert.equal(st.trades, t.length);
  assert.ok(Array.isArray(testMethod('rsi_bounce', bars, 'CRYPTO')));
});

test('target chances: +2% hit before -1% stop, break-even includes fee', async () => {
  const { targetStats, chanceNow, breakEven } = await import('../src/analysis/targets.ts');
  // naik pelan terus: target +2% hampir selalu kena dalam 1 hari (96 bar kripto)
  const bars = [...Array(800)].map((_, i) => { const p = 100 * Math.pow(1.0003, i); return { ts: i * 900, open: p, high: p * 1.002, low: p * 0.999, close: p, volume: 1 }; });
  const t = targetStats(bars, 'CRYPTO')!;
  assert.ok(t.rows['2'].all.p > 90);
  assert.ok(t.rows['5'].all.p < t.rows['2'].all.p);
  assert.equal(breakEven(2, 'IDX'), 46.7);
  assert.ok(chanceNow(t, null, 2)!.p > 90);
});

import { marketChanges, symbolChange, weightDiff } from '../src/evolution.ts';
test('evolusi: catat bobot & parameter yang berubah', () => {
  assert.deepEqual(weightDiff({ rsi: 1 }, { rsi: 1.02 }), []);
  assert.equal(weightDiff({ rsi: 1 }, { rsi: 1.2, macd: 0.8 }).length, 2);
  const c = symbolChange('BBCA.JK', { weights: {}, accepted: 0 }, { weights: { rsi: 1.3 }, accepted: 1, test: { base: { trades: 10, winRate: 40, totalPnlPct: -2 }, learned: { trades: 9, winRate: 55, totalPnlPct: 3 } } });
  assert.ok(c && c.title.includes('lolos uji') && c.after!.includes('▲') && c.result!.includes('55%'));
  assert.equal(symbolChange('X', { weights: { rsi: 1.3 }, accepted: 1 }, { weights: { rsi: 1.31 }, accepted: 1 }), null);
  const r = { accepted: true, dailyAtrFrac: 0.4, rewardRisk: 1.5, exitMode: 'fixed', test: {} };
  assert.equal(marketChanges({ risk: r }, { risk: { ...r, test: { x: 1 } } }).length, 0);
  const m = marketChanges({ risk: r }, { risk: { ...r, rewardRisk: 1.2 } });
  assert.equal(m.length, 1); assert.ok(m[0].before!.includes('target (×risiko): 1.5') && m[0].after!.includes('1.2'));
});

import { bayes, smoothSeries, smoothTrend } from '../src/analysis/smooth.ts';
test('kecerdasan dihaluskan: 1–2 sinyal tidak membuat lonjakan tajam, tetap jujur', () => {
  assert.equal(bayes(1, 1), 52.4); // 1 benar dari 1: bukan 100%
  assert.equal(bayes(0, 2), 45.5);
  assert.equal(bayes(80, 100), 75); // data banyak -> dekat angka nyata 80%
  const t = smoothTrend([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.ok(Math.abs(t.delta!) < 5);
  const bad = smoothTrend([1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
  assert.ok(bad.delta! < 0); // turun tetap ditampilkan turun
  const s = smoothSeries([{ iq: 20, runs: 3 }, { iq: 45, runs: 100 }, { iq: 44, runs: 100 }]);
  assert.ok(s[0]! > 40 && s[0]! < 45); // periode dengan 3 aset tidak membuat anjlok 25 poin
});

import { causeStats, diagnoseDrop, measureDrop, shares } from '../src/analysis/drop.ts';
test('pelacak penurunan: deteksi, urutkan penyebab, belajar dari sesudahnya', () => {
  const t0 = 1_760_000_000;
  const daily = Array.from({ length: 30 }, (_, i) => ({ ts: t0 - (30 - i) * 86400, open: 100, high: 101, low: 99, close: 100 + (i > 24 ? i - 24 : 0), volume: 1000 }));
  const intra = Array.from({ length: 40 }, (_, i) => ({ ts: t0 + i * 900, open: 100 - i * 0.1, high: 100 - i * 0.1 + 0.05, low: 100 - i * 0.1 - 0.2, close: 100 - i * 0.1 - 0.1, volume: i > 35 ? 5000 : 1000 }));
  const dr = measureDrop(intra as any, daily as any, 'IDX');
  assert.ok(dr.isDrop && dr.dayPct < -1.5);
  const sig: any = { price: intra[39].close, indicators: { dailyEma20: 101, dailyEma50: 100.5, vwap: 98, dailyRsi: 72 }, patterns: { daily: ['Bearish engulfing'], intraday: [] }, flow: { status: 'Distribusi kuat', cmf: -0.2, notes: [] }, factorPts: { macd: -6 } };
  const ctx: any = { ihsg: { changePct: -1.2, intradayTrendPct: -0.8 }, ihsgUp: false, usdidr: { changePct: 0.6 }, macroId: -0.4, macroGlobal: 0, eventRisk: { level: 'tinggi', topics: ['demo'], headlines: ['Demo besar'] } };
  const c = diagnoseDrop({ symbol: 'BBCA.JK', market: 'IDX', intraday: intra as any, daily: daily as any, sig, ctx, news: -0.5, foreign: { status: 'Asing distribusi kuat' }, drop: dr, breadth: { down: 8, total: 10 }, peers: { sector: 'Bank', down: 3, total: 3 } });
  const keys = c.map((x) => x.key);
  for (const k of ['pasar', 'luas', 'sektor', 'rupiah', 'makro', 'peristiwa', 'berita', 'distribusi', 'asing', 'volume', 'candle', 'ambil_untung']) assert.ok(keys.includes(k), k);
  assert.ok(c[0].weight >= c[c.length - 1].weight);
  assert.equal(shares(c).reduce((a, b) => a + b.share, 0) >= 97, true);
  const st = causeStats([{ market: 'IDX', causes: JSON.stringify([{ key: 'pasar', label: 'P' }]), after_pct: -1 }, { market: 'IDX', causes: JSON.stringify([{ key: 'pasar', label: 'P' }]), after_pct: 2 }]);
  assert.deepEqual([st.IDX[0].n, st.IDX[0].cont, st.IDX[0].avgAfter], [2, 50, 0.5]);
  const calm = measureDrop(intra.map((b) => ({ ...b, close: 105, open: 105 })) as any, daily as any, 'IDX');
  assert.equal(calm.isDrop, false);
});

import { character, searchSymbol } from '../src/analysis/persymbol.ts';
test('algoritma per saham: sifat aset & pilih dari data latih, uji sekali di data baru', async () => {
  let p = 100; const bars: any[] = [];
  for (let i = 0; i < 1500; i++) { const o = p; p = p * (1 + (i % 2 ? 0.012 : -0.011)); bars.push({ ts: 1_700_000_000 + i * 900, open: o, high: Math.max(o, p) * 1.002, low: Math.min(o, p) * 0.998, close: p, volume: 1000 }); }
  const daily = Array.from({ length: 120 }, (_, i) => ({ ts: 1_690_000_000 + i * 86400, open: 100, high: 104, low: 96, close: i % 2 ? 103 : 97, volume: 1 }));
  const ch = character(bars, daily);
  assert.ok(ch.autocorr < -0.5 && ch.label.includes('memantul'));
  const r = searchSymbol(bars, daily, 'CRYPTO');
  assert.ok(r.tried === (await import('../src/analysis/methods.ts')).METHOD_IDS.length * 4 && typeof r.accepted === 'boolean' && r.why.length > 0);
  assert.equal(searchSymbol(bars.slice(0, 100), daily, 'CRYPTO').why, 'data 15 menit belum cukup');
});

import { buildDataset, lstmForward, predictAll, trainLstm, trainMarket, featuresAt } from '../src/analysis/ml.ts';
import { series as mseries } from '../src/analysis/methods.ts';
test('ML: fitur tanpa bocor masa depan, LSTM belajar, uji sekali di data baru', () => {
  const r = (() => { let a = 7; return () => ((a = (a * 1103515245 + 12345) % 2147483648) / 2147483648); })();
  const mk = (n: number, drift: number) => { let p = 100; return Array.from({ length: n }, (_, i) => { const o = p; p = p * (1 + (r() - 0.5) * 0.01 + drift); return { ts: 1_700_000_000 + i * 900, open: o, high: Math.max(o, p) * 1.001, low: Math.min(o, p) * 0.999, close: p, volume: 1000 + r() * 500 }; }); };
  const bars = mk(900, 0.0002);
  const s = mseries(bars);
  const f1 = featuresAt(bars, s, 500)!;
  const cut = bars.slice(0, 501); const f2 = featuresAt(cut, mseries(cut), 500)!;
  assert.deepEqual(f1.map((v) => v.toFixed(6)), f2.map((v) => v.toFixed(6))); // tidak memakai data sesudah bar 500
  const ds = buildDataset([bars, mk(900, -0.0002)], 'CRYPTO');
  assert.ok(ds.train.length > 100 && ds.test.length > 50);
  assert.ok(Math.max(...ds.train.map((d) => d.ts)) < Math.max(...ds.test.map((d) => d.ts)));
  // LSTM bisa mempelajari pola sederhana (y = urutan terakhir positif)
  const toy = Array.from({ length: 600 }, () => { const seq = Array.from({ length: 16 }, () => Array.from({ length: 5 }, () => r() - 0.5)); return { x: [], seq, y: seq[15][0] > 0 ? 1 : 0, pnl: 0, ts: 0, item: 0, i: 0, end: 0 } as any; });
  const m = trainLstm(toy, 8, 15, 3, 600);
  const accu = toy.filter((d: any) => (lstmForward(m, d.seq).out > 0.5 ? 1 : 0) === d.y).length / toy.length;
  assert.ok(accu > 0.8, 'akurasi LSTM ' + accu);
  const res = trainMarket([mk(1500, 0), mk(1500, 0), mk(1500, 0)], 'CRYPTO');
  if (res) { assert.ok(res.results.forest && res.results.lstm); const p = predictAll(res.models, ds.test[0].x, ds.test[0].seq, res.members); assert.ok(typeof p === 'object'); }
});

test('tren turun: belajar seberapa jauh & berapa lama, diuji di data baru', async () => {
  const { trainDownside, forecastDown } = await import('../src/analysis/downside.ts');
  let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const mk = (n: number, step: number) => {
    const out: Bar[] = []; let p = 100;
    for (let i = 0; i < n; i++) {
      const o = p;
      // Penurunan tajam kadang terjadi lalu berlanjut sedikit: pola yang bisa dipelajari.
      const shock = rnd() < 0.01 ? -0.03 : 0;
      p = p * (1 + (rnd() - 0.5) * 0.01 + shock);
      out.push({ ts: 1.7e9 + i * step, open: o, high: Math.max(o, p) * 1.002, low: Math.min(o, p) * 0.998, close: p, volume: 1000 });
    }
    return out;
  };
  const intra = [mk(3000, 900), mk(3000, 900)], daily = [mk(1500, 86400), mk(1500, 86400)];
  const m = trainDownside(intra, daily, 'US');
  assert.ok(m.intraday && m.intraday.trained >= 60 && m.intraday.test!.n > 0);
  assert.ok(m.intraday.base.q25 <= m.intraday.base.q50 && m.intraday.base.q50 <= m.intraday.base.q75);
  // Perkiraan live hanya muncul bila harga sedang turun.
  const up = mk(400, 900).map((b, i) => ({ ...b, close: 100 + i * 0.1, open: 100 + i * 0.1, high: 100.2 + i * 0.1, low: 99.8 + i * 0.1 }));
  assert.equal(forecastDown(up, up, 'US', m), null);
  const down = up.map((b, i) => i < 398 ? b : { ...b, close: b.close * 0.9, low: b.low * 0.9 });
  const f = forecastDown(down, up, 'US', m);
  assert.ok(f && f.scope === 'intraday' && f.priceLow <= f.priceHigh);
});

test('tren pendek: naik & turun dinilai sama, keadaan teruji hanya bila lolos latih & uji', async () => {
  const { trainShortTrend, shortTrendNow } = await import('../src/analysis/shorttrend.ts');
  let seed = 3; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const mk = () => { const out: Bar[] = []; let p = 100, d = 0.001; for (let i = 0; i < 4000; i++) { if (i % 60 === 0) d = -d; const o = p; p = p * (1 + d + (rnd() - 0.5) * 0.004); out.push({ ts: 1.7e9 + i * 900, open: o, high: Math.max(o, p), low: Math.min(o, p), close: p, volume: 1 }); } return out; };
  const m = trainShortTrend([mk(), mk()])!;
  assert.ok(m && m.compare['4'].naik.n > 0 && m.compare['4'].turun.n > 0);
  // Tren yang bertahan lama (60 bar) harus terbaca berlanjut >50%.
  assert.ok(m.compare['4'].naik.cont > 50 && m.compare['4'].turun.cont > 50);
  const now = shortTrendNow(mk().slice(0, 50), m);
  assert.ok(now && ['naik', 'turun', 'datar'].includes(now.dir));
});

test('swing harian/mingguan/bulanan: dilatih & diuji, live hanya sebut arah bila teruji', async () => {
  const { trainSwing, swingNow } = await import('../src/analysis/swing.ts');
  let seed = 11; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const mk = () => { const out: Bar[] = []; let p = 100; for (let i = 0; i < 2000; i++) { const o = p; p = p * (1 + 0.0008 + (rnd() - 0.5) * 0.03); out.push({ ts: 1.5e9 + i * 86400, open: o, high: Math.max(o, p) * 1.01, low: Math.min(o, p) * 0.99, close: p, volume: 1 }); } return out; };
  const a = mk(), m = trainSwing([a, mk(), mk()], 'US')!;
  assert.ok(m && m.h.harian && m.h.mingguan && m.h.bulanan);
  for (const h of Object.values(m.h)) for (const k of Object.values(h.keys)) if (k.trusted) assert.ok(k.call !== 'netral' && k.testAcc > 52);
  const now = swingNow(a.slice(-300), a[a.length - 1].close, m)!;
  for (const h of ['harian', 'mingguan', 'bulanan'] as const) if (now[h] && !now[h]!.trusted) assert.equal(now[h]!.dir, 'netral');
});

test('strategi luar: semua metode terdaftar bisa dihitung tanpa error', async () => {
  const { METHOD_IDS, testMethod } = await import('../src/analysis/methods.ts');
  const bars: Bar[] = []; let p = 100;
  for (let i = 0; i < 800; i++) { const o = p; p = p * (1 + Math.sin(i / 15) * 0.006); bars.push({ ts: 1.7e9 + i * 900, open: o, high: Math.max(o, p) * 1.003, low: Math.min(o, p) * 0.997, close: p, volume: 1000 + (i % 9) * 300 }); }
  assert.ok(METHOD_IDS.length >= 14);
  let fired = 0;
  for (const id of METHOD_IDS) { const t = testMethod(id, bars, 'US'); for (const x of t) assert.ok(Number.isFinite(x.pnl)); fired += t.length ? 1 : 0; }
  assert.ok(fired >= 6, `hanya ${fired} metode menyala`);
});
