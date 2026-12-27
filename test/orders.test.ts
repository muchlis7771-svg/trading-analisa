import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, idxTick, PROFILES, ROUND_TRIP_FEE_PCT, roundPrice } from '../src/analysis/signal.ts';
import { positionSize } from '../src/analysis/strict.ts';
import { arbPrice, arbRisk, costShare, displaySymbol, gateBuy, isAvoid, MAX_COST_SHARE, MIN_BUY_SCORE, netRewardRisk, regimeSwitch, splitStats, swingLow } from '../src/analysis/orders.ts';
import { isUpCandidate } from '../src/scanner.ts';
import type { Bar } from '../src/analysis/indicators.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('fraksi harga BEI sejak 28 Sep 2026', () => {
  for (const [p, t] of [[50, 1], [199, 1], [200, 2], [498, 2], [500, 5], [1995, 5], [2000, 10], [4990, 10], [5000, 25], [10000, 25]]) assert.equal(idxTick(p), t, `harga ${p}`);
  assert.equal(roundPrice(1234, 'IDX', 'down') % 5, 0);
  assert.equal(roundPrice(6010, 'IDX', 'up'), 6025);
});

test('batas ARB: Rp1 untuk harga di bawah Rp15, 7% untuk lainnya, dibulatkan ke fraksi', () => {
  assert.equal(arbPrice(1, idxTick), 1);
  assert.equal(arbPrice(10, idxTick), 9);
  assert.equal(arbPrice(14, idxTick), 13);
  assert.equal(arbPrice(1000, idxTick), 930);
  assert.equal(arbPrice(10000, idxTick), 9300);
  assert.equal(arbRisk(10000, 9250, idxTick).level, 'terkunci');
  assert.equal(arbRisk(10000, 9400, idxTick).level, 'dekat');
  assert.equal(arbRisk(10000, 9800, idxTick).level, 'aman');
  assert.equal(arbRisk(10000, 9800, idxTick, '2027-07-01').expired, true);
});

function trendBars(n: number, step: number, base: number, drift: number, noise: number): Bar[] {
  const t0 = Math.floor(Date.UTC(2026, 9, 1, 2) / 1000), out: Bar[] = [];
  let p = base;
  for (let i = 0; i < n; i++) {
    const o = p;
    p = p * (1 + drift) + Math.sin(i * 1.7) * noise;
    out.push({ ts: t0 + i * step, open: o, high: Math.max(o, p) + noise, low: Math.min(o, p) - noise, close: p, volume: 1e6 * (1 + (i % 5) / 5) });
  }
  return out;
}

test('sinyal BELI: stop minimal 2×ATR atau swing low, target ≥ 2× risiko bersih, biaya ≤ 20% target, harga pada fraksi', () => {
  let seen = 0;
  for (const drift of [0.0004, 0.0008, 0.0012, 0.002]) for (const noise of [6, 12, 20]) {
    const bars = trendBars(400, 900, 4000, drift, noise), daily = trendBars(200, 86400, 3000, 0.002, 30);
    for (let end = 200; end <= 400; end += 10) {
      const s = analyze(bars.slice(0, end), daily, 'IDX', 0, PROFILES.swing);
      if (!s || s.action !== 'BUY' || !s.entry || !s.stopLoss || !s.target) continue;
      seen++;
      for (const v of [s.entry, s.stopLoss, s.target]) assert.equal(v % idxTick(v), 0, `harga ${v} bukan kelipatan fraksi`);
      assert.ok(netRewardRisk(s.entry, s.stopLoss, s.target, ROUND_TRIP_FEE_PCT.IDX) >= 1.98);
      assert.ok(costShare(s.entry, s.target, ROUND_TRIP_FEE_PCT.IDX) <= MAX_COST_SHARE + 1e-9);
      assert.ok(s.entry - s.stopLoss >= PROFILES.swing.riskAtr * s.indicators.atr! - idxTick(s.entry), 'stop lebih sempit dari 2×ATR');
    }
  }
  assert.ok(seen > 0, 'tidak ada sinyal BELI yang diuji');
});

test('swing low memakai titik rendah terdekat, bukan titik terendah sepanjang riwayat', () => {
  const lows = [90, 95, 96, 97, 94, 97, 98, 99, 100, 101];
  const bars = lows.map((l, i) => ({ ts: i, open: l + 1, high: l + 2, low: l, close: l + 1, volume: 1 }));
  assert.equal(swingLow(bars, 9, 102), 94);
});

test('gerbang BELI: skor, uji pasar, rezim, dan biaya menahan', () => {
  const ok = { market: 'US' as const, score: 70, entry: 100, stop: 98, target: 105, feePct: 0.05, marketTest: null, regime: null };
  assert.equal(gateBuy(ok).length, 0);
  assert.deepEqual(gateBuy({ ...ok, score: MIN_BUY_SCORE - 1 }).map((b) => b.code), ['skor']);
  assert.deepEqual(gateBuy({ ...ok, marketTest: { trades: 300, winRate: 40, exp: -0.1 } }).map((b) => b.code), ['uji-pasar']);
  assert.equal(gateBuy({ ...ok, marketTest: { trades: 50, winRate: 40, exp: -0.1 } }).length, 0);
  assert.deepEqual(gateBuy({ ...ok, market: 'IDX', target: 101.5, feePct: 0.4 }).map((b) => b.code), ['biaya']);
  assert.deepEqual(gateBuy({ ...ok, regime: regimeSwitch('US', null, 35) }).map((b) => b.code), ['rezim']);
  const down = { close: 90, ema20: 95, ema50: 100, state: 'turun' as const };
  assert.equal(regimeSwitch('IDX', down, 15).mode, 'WAIT');
  assert.equal(regimeSwitch('IDX', { ...down, state: 'campuran' }, 15).mode, 'NORMAL');
});

test('JUAL IDX & kripto = filter hindari: tidak masuk win rate dan PnL', () => {
  const st = splitStats([
    { action: 'SELL', market: 'IDX', entry: 100, exit_price: 99 },
    { action: 'SELL', market: 'IDX', entry: 100, exit_price: 102 },
    { action: 'BUY', market: 'IDX', entry: 100, exit_price: 101 },
  ], ROUND_TRIP_FEE_PCT);
  assert.equal(st.trade.n, 1);
  near(st.trade.pnl, 0.6, 1e-9);
  assert.deepEqual([st.avoid.n, st.avoid.ok, st.avoid.rate], [2, 1, 50]);
  assert.equal(isAvoid('CRYPTO', 'SELL'), true);
  assert.equal(isAvoid('US', 'SELL'), false);
});

test('ukuran posisi: rugi maksimal termasuk biaya tidak melewati batas risiko, per mata uang pasar', () => {
  const idx = positionSize(10_000_000, 4000, 3900, 'IDX', 1)!;
  assert.equal(idx.shares % 100, 0);
  assert.ok(idx.maxLoss <= 100_000 && idx.cost <= 10_000_000);
  const us = positionSize(1000, 200, 196, 'US', 1)!;
  assert.ok(us.shares >= 1 && us.maxLoss <= 10);
  assert.ok(positionSize(1000, 95000, 92000, 'CRYPTO', 1)!.shares > 0);
});

test('kode koin tampilan & kandidat pemindai', () => {
  assert.equal(displaySymbol('UNI7083-USD'), 'UNI-USD');
  assert.equal(displaySymbol('BTC-USD'), 'BTC-USD');
  assert.equal(displaySymbol('BBCA.JK'), 'BBCA.JK');
  assert.equal(isUpCandidate({ mom30: -0.01, reasons: [] } as any), false);
  assert.equal(isUpCandidate({ mom30: 0.4, reasons: [] } as any), false);
});
