// Aliran dana investor asing & indikasi pemain besar dari ringkasan harian BEI.
// Catatan jujur: BEI hanya mempublikasikan total beli/jual asing per saham per hari
// (bukan per broker/real-time). "Pemain besar" diperkirakan dari nilai rata-rata per
// transaksi (nilai / frekuensi) dibanding biasanya — ini indikasi, bukan bukti.
import type { ExtraScore } from './signal.ts';

export interface ForeignRow {
  date: string; // YYYY-MM-DD
  close: number;
  prev: number;
  volume: number;
  value: number;
  freq: number;
  fbuy: number;
  fsell: number;
}

export interface ForeignDay {
  date: string;
  close: number;
  changePct: number;
  net: number; // lembar (beli - jual asing)
  netValue: number; // perkiraan Rupiah = net x harga penutupan
  pctVol: number; // net / volume total (%)
  avgTrade: number; // Rupiah per transaksi
  bigRatio: number | null; // avgTrade / rata-rata 20 hari sebelumnya
}

export interface ForeignStats {
  latestDate: string;
  days: ForeignDay[]; // terbaru dulu, maks 20
  net1Value: number;
  net5Value: number;
  net20Value: number;
  pct5: number; // net 5 hari / volume 5 hari (%)
  streak: number; // +n = n hari berturut net beli, -n = net jual
  bigRatio: number | null;
  status: 'Asing akumulasi kuat' | 'Asing akumulasi' | 'Netral' | 'Asing distribusi' | 'Asing distribusi kuat';
  factors: ExtraScore['factors'];
}

const r1 = (v: number) => Math.round(v * 10) / 10;

export function rupiah(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e12 ? (a / 1e12).toFixed(2) + ' T' : a >= 1e9 ? (a / 1e9).toFixed(1) + ' M' : a >= 1e6 ? (a / 1e6).toFixed(0) + ' jt' : a.toFixed(0);
  return (v < 0 ? '-' : '') + 'Rp ' + s;
}

/** @param rows urut tanggal naik (lama -> baru) untuk satu saham */
export function foreignStats(rows: ForeignRow[], today = new Date()): ForeignStats | null {
  if (!rows.length) return null;
  const all: ForeignDay[] = rows.map((r, i) => {
    const net = r.fbuy - r.fsell;
    const avgTrade = r.freq > 0 ? r.value / r.freq : 0;
    const prevAvg = rows.slice(Math.max(0, i - 20), i).filter((x) => x.freq > 0).map((x) => x.value / x.freq);
    const base = prevAvg.length >= 5 ? prevAvg.reduce((a, b) => a + b, 0) / prevAvg.length : 0;
    return {
      date: r.date,
      close: r.close,
      changePct: r.prev ? r1(((r.close - r.prev) / r.prev) * 100) : 0,
      net,
      netValue: Math.round(net * r.close),
      pctVol: r.volume ? r1((net / r.volume) * 100) : 0,
      avgTrade: Math.round(avgTrade),
      bigRatio: base > 0 ? Math.round((avgTrade / base) * 100) / 100 : null,
    };
  });
  const days = all.slice(-20).reverse();
  const sum = (n: number, f: (d: ForeignDay) => number) => days.slice(0, n).reduce((a, d) => a + f(d), 0);
  const vol5 = rows.slice(-5).reduce((a, r) => a + r.volume, 0);
  const net5 = rows.slice(-5).reduce((a, r) => a + (r.fbuy - r.fsell), 0);
  const pct5 = vol5 ? r1((net5 / vol5) * 100) : 0;
  let streak = 0;
  for (const d of days) {
    const sg = Math.sign(d.net);
    if (sg === 0) break;
    if (streak === 0 || Math.sign(streak) === sg) streak += sg;
    else break;
  }
  const latest = days[0];
  const status: ForeignStats['status'] =
    pct5 >= 8 ? 'Asing akumulasi kuat' : pct5 >= 3 ? 'Asing akumulasi' : pct5 <= -8 ? 'Asing distribusi kuat' : pct5 <= -3 ? 'Asing distribusi' : 'Netral';

  const factors: ExtraScore['factors'] = [];
  const ageDays = (today.getTime() - Date.parse(latest.date + 'T10:00:00Z')) / 86400000;
  if (ageDays <= 5) {
    const n5 = rupiah(sum(5, (d) => d.netValue));
    if (pct5 >= 8) factors.push({ cat: 'foreign', pts: 6, text: `Asing net beli 5 hari ${n5} (${pct5}% volume)` });
    else if (pct5 >= 3) factors.push({ cat: 'foreign', pts: 3, text: `Asing cenderung net beli 5 hari ${n5} (${pct5}% volume)` });
    else if (pct5 <= -8) factors.push({ cat: 'foreign', pts: -6, text: `Asing net jual 5 hari ${n5} (${pct5}% volume)` });
    else if (pct5 <= -3) factors.push({ cat: 'foreign', pts: -3, text: `Asing cenderung net jual 5 hari ${n5} (${pct5}% volume)` });
    if (streak >= 3) factors.push({ cat: 'foreign', pts: 2, text: `Asing net beli ${streak} hari berturut-turut` });
    else if (streak <= -3) factors.push({ cat: 'foreign', pts: -2, text: `Asing net jual ${-streak} hari berturut-turut` });
    if (latest.bigRatio !== null && latest.bigRatio >= 1.8 && Math.abs(latest.changePct) >= 0.5) {
      const up = latest.changePct > 0;
      factors.push({
        pts: up ? 3 : -3,
        text: `Nilai per transaksi ${latest.bigRatio}x normal & harga ${up ? 'naik' : 'turun'} → indikasi pemain besar ${up ? 'akumulasi' : 'distribusi'}`,
      });
    }
  }
  return {
    latestDate: latest.date,
    days,
    net1Value: latest.netValue,
    net5Value: sum(5, (d) => d.netValue),
    net20Value: sum(20, (d) => d.netValue),
    pct5,
    streak,
    bigRatio: latest.bigRatio,
    status,
    factors,
  };
}
