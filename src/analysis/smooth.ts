// Penghalus skor kecerdasan: 1–2 sinyal tidak boleh membuat angka melonjak/anjlok tajam, tapi tetap jujur (tidak dipaksa naik).
// Rata-rata Bayes: hasil nyata digabung dengan "anggapan awal" 50% seberat PRIOR sinyal. Makin banyak data, makin dekat ke angka nyata.
export const PRIOR = 20;

export function bayes(right: number, n: number, prior = PRIOR, p0 = 50): number | null {
  if (n <= 0) return null;
  return Math.round(((right + (p0 / 100) * prior) / (n + prior)) * 1000) / 10;
}

/** Skor halus sekarang vs sebelum `k` sinyal terakhir (oks = 1 benar / 0 salah, urut lama → baru). */
export function smoothTrend(oks: number[], k = 10, prior = PRIOR) {
  const n = oks.length, right = oks.reduce((a, b) => a + b, 0);
  const now = bayes(right, n, prior);
  const m = Math.max(0, n - Math.min(k, Math.floor(n / 2)));
  const prev = m > 0 && m < n ? bayes(oks.slice(0, m).reduce((a, b) => a + b, 0), m, prior) : null;
  return { n, raw: n ? Math.round((right / n) * 1000) / 10 : null, now, prev, delta: now != null && prev != null ? Math.round((now - prev) * 10) / 10 : null, window: n - m };
}

/** Haluskan deret kecerdasan uji per periode (urut baru → lama): tarik ke rata-rata bila datanya sedikit, lalu rata-rata bergerak. */
export function smoothSeries(rows: { iq: number | null; runs: number }[], prior = 20, alpha = 0.3): (number | null)[] {
  const have = rows.filter((r) => r.iq != null && r.runs > 0);
  const tot = have.reduce((a, r) => a + r.runs, 0);
  if (!tot) return rows.map(() => null);
  const mean = have.reduce((a, r) => a + (r.iq as number) * r.runs, 0) / tot;
  const out: (number | null)[] = rows.map(() => null);
  let ema: number | null = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.iq == null || !r.runs) continue;
    const shrunk = ((r.iq as number) * r.runs + mean * prior) / (r.runs + prior);
    ema = ema == null ? shrunk : ema + alpha * (shrunk - ema);
    out[i] = Math.round(ema * 10) / 10;
  }
  return out;
}
