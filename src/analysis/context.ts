// Konteks pasar: IHSG, S&P 500, kurs USD/IDR, VIX, dan sentimen berita makro.
import type { ExtraScore, Market } from './signal.ts';
import type { EventRisk } from './regime.ts';

export interface MarketContext {
  updatedAt: number;
  ihsg: { price: number; changePct: number; intradayTrendPct: number } | null;
  spx: { price: number; lastDayPct: number } | null;
  usdidr: { price: number; changePct: number } | null;
  vix: { price: number } | null;
  macroId: number; // sentimen berita makro Indonesia -1..1
  macroGlobal: number; // sentimen berita makro global -1..1
  eventRisk?: EventRisk; // risiko peristiwa dari berita 24 jam (krisis, demo, perang, pemilu...)
  ihsgUp?: boolean | null; // IHSG di atas EMA20 harian
  spxUp?: boolean | null; // S&P 500 di atas EMA20 harian
  btc?: { price: number; changePct: number; up: boolean | null } | null; // Bitcoin harian
  trend?: Partial<Record<Market, { close: number; ema20: number; ema50: number; state: 'naik' | 'turun' | 'campuran' }>> | null; // indeks acuan vs EMA20/EMA50
  macroCrypto?: number; // sentimen berita kripto -1..1
}

const f = (v: number) => (v > 0 ? '+' : '') + v.toFixed(2) + '%';

export function contextScore(market: Market, c: MarketContext | null): ExtraScore {
  const out: ExtraScore = { factors: [] };
  if (!c) return out;
  const add = (pts: number, why: string) => {
    out.factors.push({ text: why, pts });
  };
  if (market === 'IDX') {
    if (c.ihsg) {
      if (c.ihsg.changePct > 0.5) add(5, `IHSG menguat ${f(c.ihsg.changePct)} di sesi terakhir`);
      else if (c.ihsg.changePct < -0.5) add(-5, `IHSG melemah ${f(c.ihsg.changePct)} di sesi terakhir`);
      if (c.ihsg.intradayTrendPct > 0.3) add(3, 'IHSG bergerak naik 1 jam terakhir');
      else if (c.ihsg.intradayTrendPct < -0.3) add(-3, 'IHSG bergerak turun 1 jam terakhir');
    }
    if (c.spx) {
      if (c.spx.lastDayPct > 1) add(3, `Wall Street (S&P 500) naik ${f(c.spx.lastDayPct)} sesi terakhir`);
      else if (c.spx.lastDayPct < -1) add(-3, `Wall Street (S&P 500) turun ${f(c.spx.lastDayPct)} sesi terakhir`);
    }
    if (c.usdidr) {
      if (c.usdidr.changePct > 0.3) add(-3, `Rupiah melemah (USD/IDR ${f(c.usdidr.changePct)})`);
      else if (c.usdidr.changePct < -0.3) add(3, `Rupiah menguat (USD/IDR ${f(c.usdidr.changePct)})`);
    }
    if (Math.abs(c.macroId) > 0.15) add(Math.round(c.macroId * 5), `Berita ekonomi dalam negeri cenderung ${c.macroId > 0 ? 'positif' : 'negatif'}`);
    if (Math.abs(c.macroGlobal) > 0.15) add(Math.round(c.macroGlobal * 3), `Berita ekonomi global cenderung ${c.macroGlobal > 0 ? 'positif' : 'negatif'}`);
  } else if (market === 'CRYPTO') {
    if (c.btc) {
      if (c.btc.changePct > 2) add(4, `Bitcoin naik ${f(c.btc.changePct)} dalam 24 jam: pasar kripto sedang kuat`);
      else if (c.btc.changePct < -2) add(-4, `Bitcoin turun ${f(c.btc.changePct)} dalam 24 jam: pasar kripto sedang lemah`);
      if (c.btc.up === false) add(-3, 'Bitcoin di bawah rata-rata 20 hari (tren turun)');
      else if (c.btc.up === true) add(2, 'Bitcoin di atas rata-rata 20 hari (tren naik)');
    }
    if (c.spx && Math.abs(c.spx.lastDayPct) > 1) add(c.spx.lastDayPct > 0 ? 2 : -2, `Saham AS ${c.spx.lastDayPct > 0 ? 'naik' : 'turun'} ${f(c.spx.lastDayPct)} (selera risiko global)`);
    if (c.vix && c.vix.price > 25) add(-3, `VIX tinggi (${c.vix.price.toFixed(1)}): investor global sedang takut`);
    if (c.macroCrypto !== undefined && Math.abs(c.macroCrypto) > 0.15) add(Math.round(c.macroCrypto * 5), `Berita kripto cenderung ${c.macroCrypto > 0 ? 'positif' : 'negatif'}`);
    if (Math.abs(c.macroGlobal) > 0.15) add(Math.round(c.macroGlobal * 3), `Berita ekonomi global cenderung ${c.macroGlobal > 0 ? 'positif' : 'negatif'}`);
  } else {
    if (c.spx) {
      if (c.spx.lastDayPct > 0.7) add(4, `S&P 500 naik ${f(c.spx.lastDayPct)}`);
      else if (c.spx.lastDayPct < -0.7) add(-4, `S&P 500 turun ${f(c.spx.lastDayPct)}`);
    }
    if (c.vix && c.vix.price > 25) add(-4, `VIX tinggi (${c.vix.price.toFixed(1)}): pasar sedang takut`);
    if (Math.abs(c.macroGlobal) > 0.15) add(Math.round(c.macroGlobal * 5), `Berita ekonomi global cenderung ${c.macroGlobal > 0 ? 'positif' : 'negatif'}`);
  }
  const er = c.eventRisk;
  if (er && er.level !== 'rendah') {
    const t = er.topics.slice(0, 3).join(', ');
    add(er.level === 'tinggi' ? -6 : -3, `Risiko peristiwa ${er.level} di berita 24 jam (${t}): pasar bisa bergejolak, perkecil posisi`);
  }
  return out;
}
