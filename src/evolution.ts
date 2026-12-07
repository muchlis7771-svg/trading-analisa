// Pencatat perkembangan algoritma: membandingkan parameter lama vs baru dan menyimpan setiap perubahan.
import { FACTOR_CATS } from './analysis/signal.ts';
import type { Env } from './lib/http.ts';

export type Change = { scope: string; kind: string; title: string; before?: string; after?: string; result?: string };

export function changeStmt(env: Env, c: Change) {
  return env.DB.prepare('INSERT INTO algo_changes (scope, kind, title, before, after, result) VALUES (?,?,?,?,?,?)')
    .bind(c.scope.slice(0, 40), c.kind.slice(0, 20), c.title.slice(0, 200), (c.before ?? '').slice(0, 600), (c.after ?? '').slice(0, 600), (c.result ?? '').slice(0, 400));
}

const lbl = (k: string) => (FACTOR_CATS as any)[k] ?? k;
const f2 = (v: number) => (Math.round(v * 1000) / 1000).toString();

/** Bobot faktor yang berubah >= 0,05 (ditambah = naik, dikurangi = turun, faktor baru/hilang). */
export function weightDiff(oldW: Record<string, number>, newW: Record<string, number>, minDelta = 0.05) {
  const keys = new Set([...Object.keys(oldW), ...Object.keys(newW)]);
  const out: { k: string; from: number; to: number }[] = [];
  for (const k of keys) {
    const a = oldW[k] ?? 1, b = newW[k] ?? 1;
    if (Math.abs(a - b) >= minDelta - 1e-9) out.push({ k, from: a, to: b });
  }
  return out.sort((x, y) => Math.abs(y.to - y.from) - Math.abs(x.to - x.from));
}

export function describeDiff(d: ReturnType<typeof weightDiff>, max = 6) {
  const before = d.slice(0, max).map((x) => `${lbl(x.k)} ×${f2(x.from)}`).join(', ');
  const after = d.slice(0, max).map((x) => `${lbl(x.k)} ×${f2(x.to)} ${x.to > x.from ? '▲' : '▼'}`).join(', ');
  return { before, after };
}

/** Perubahan bobot per saham/koin dari pelatihan CI. */
export function symbolChange(sym: string, prev: { weights: Record<string, number>; accepted: number } | undefined, next: { weights: Record<string, number>; accepted: number; test?: any }): Change | null {
  const pw = prev?.accepted ? prev.weights : {}, nw = next.accepted ? next.weights : {};
  const d = weightDiff(pw, nw);
  const t = next.test ?? {};
  const res = t.base && t.learned ? `uji: standar ${t.base.trades}x menang ${t.base.winRate}% (${t.base.totalPnlPct}%) → belajar ${t.learned.trades}x menang ${t.learned.winRate}% (${t.learned.totalPnlPct}%)` : '';
  if (!prev && next.accepted) return { scope: sym, kind: 'bobot', title: `${sym}: bobot hasil belajar mulai dipakai`, ...describeDiff(d), result: res };
  if (prev?.accepted && !next.accepted) return { scope: sym, kind: 'bobot', title: `${sym}: kembali ke bobot standar (hasil belajar tidak lebih baik di uji terbaru)`, ...describeDiff(d), result: res };
  if (!prev?.accepted && next.accepted) return { scope: sym, kind: 'bobot', title: `${sym}: bobot hasil belajar dipakai (lolos uji)`, ...describeDiff(d), result: res };
  if (d.length) return { scope: sym, kind: 'bobot', title: `${sym}: ${d.length} bobot faktor disesuaikan`, ...describeDiff(d), result: res };
  return null;
}

/** Perubahan objek parameter (stop/target, filter, Mode Ketat) per pasar. */
const NAMES: Record<string, string> = { dipakai: 'dipakai', stopATR: 'stop (×ATR harian)', targetR: 'target (×risiko)', keluar: 'cara keluar', filter: 'filter', aturan: 'aturan', indexTrend: 'indeks di atas EMA20', skipOpenMin: 'lewati menit awal', skipCloseMin: 'lewati menit akhir', aboveDayOpen: 'harga di atas pembukaan', minScore: 'skor min', minAgreement: 'kesepakatan min %', maxConflicts: 'konflik maks', needDailyUptrend: 'wajib tren harian naik', noDistribution: 'tanpa distribusi', maxRsi: 'RSI maks', minRewardFee: 'untung min ×biaya' };
/** Ubah objek parameter jadi teks biasa: "stop (×ATR harian) 0.4, target (×risiko) 1.5". */
export function plain(x: any): string {
  if (x === null || x === undefined) return '–';
  if (typeof x === 'boolean') return x ? 'ya' : 'tidak';
  if (typeof x !== 'object') return String(x);
  return Object.entries(x).filter(([k]) => k !== 'minDailyValue').map(([k, v]) => `${NAMES[k] ?? k}: ${v && typeof v === 'object' ? '(' + plain(v) + ')' : plain(v)}`).join(', ');
}
export function paramChange(scope: string, kind: string, name: string, prev: any, next: any, result = ''): Change | null {
  const a = JSON.stringify(prev ?? null), b = JSON.stringify(next ?? null);
  if (a === b) return null;
  return { scope, kind, title: prev == null ? `${name} mulai dicatat` : next == null ? `${name} dihapus` : `${name} diubah`, before: prev == null ? '(belum ada)' : plain(prev), after: next == null ? '(dihapus)' : plain(next), result };
}

/** Ringkas objek parameter pasar agar hanya bagian aturan (bukan angka uji) yang dibandingkan. */
export const pickRisk = (r: any) => (r ? { dipakai: !!r.accepted, stopATR: r.dailyAtrFrac, targetR: r.rewardRisk, keluar: r.exitMode ?? 'fixed' } : null);
export const pickFilter = (f: any) => (f ? { dipakai: !!f.accepted, filter: f.filters ?? null } : null);
export const pickStrict = (x: any) => (x ? { dipakai: !!x.accepted, aturan: x.rules ?? null } : null);
const tst = (t: any) => (t && typeof t === 'object' ? Object.entries(t).filter(([, v]: any) => v && typeof v === 'object' && 'trades' in v).slice(0, 3).map(([k, v]: any) => `${k}: ${v.trades}x menang ${v.winRate}%${v.expPct != null ? `, ${v.expPct}%/trade` : v.totalPnlPct != null ? `, total ${v.totalPnlPct}%` : ''}`).join(' · ') : '');

/** Semua perubahan parameter pasar antara sinkron lama dan baru. */
export function marketChanges(prev: { risk?: any; filters?: any; strict?: any }, next: { risk?: any; filters?: any; strict?: any }): Change[] {
  const out: Change[] = [];
  const push = (c: Change | null) => { if (c) out.push(c); };
  if (next.risk) {
    push(paramChange('IDX+US', 'stop/target', 'Stop & target saham', pickRisk(prev.risk), pickRisk(next.risk), tst(next.risk.test)));
    if (next.risk.CRYPTO) push(paramChange('CRYPTO', 'stop/target', 'Stop & target kripto', pickRisk(prev.risk?.CRYPTO), pickRisk(next.risk.CRYPTO), tst(next.risk.CRYPTO.test)));
  }
  if (next.filters) for (const m of ['IDX', 'US', 'CRYPTO'])
    if (next.filters[m]) push(paramChange(m, 'filter', `Filter masuk ${m}`, pickFilter(prev.filters?.[m]), pickFilter(next.filters[m]), tst(next.filters[m].test)));
  if (next.strict) for (const h of ['day', 'hour']) for (const m of ['IDX', 'US', 'CRYPTO'])
    if (next.strict[h]?.[m]) push(paramChange(m, 'mode ketat', `Aturan Mode Ketat ${m} ${h === 'day' ? '1 hari' : '±1 jam'}`, pickStrict(prev.strict?.[h]?.[m]), pickStrict(next.strict[h][m]), tst({ uji: next.strict[h][m].test })));
  return out;
}
