// Peluang terkalibrasi: dari uji (data yang tidak dipakai saat latihan), berapa % sinyal BELI
// dengan skor serupa berakhir untung setelah biaya. Ini angka "peluang" yang jujur, bukan skor mentah.
export type CalibLog = { score: number; agree: number; pnl: number; target: boolean };
export type CalibBucket = { min: number; max: number; n: number; winRate: number; targetRate: number; exp: number; trainN: number; trainWin: number };

export const SCORE_EDGES = [-1000, 30, 40, 50, 60, 70, 1000];

export function calibrate(train: CalibLog[], test: CalibLog[], edges = SCORE_EDGES): CalibBucket[] {
  const out: CalibBucket[] = [];
  for (let k = 0; k < edges.length - 1; k++) {
    const inB = (x: CalibLog) => x.score >= edges[k] && x.score < edges[k + 1];
    const te = test.filter(inB), tr = train.filter(inB);
    const r1 = (v: number) => Math.round(v * 10) / 10;
    out.push({
      min: edges[k], max: edges[k + 1], n: te.length,
      winRate: te.length ? r1((te.filter((x) => x.pnl > 0).length / te.length) * 100) : 0,
      targetRate: te.length ? r1((te.filter((x) => x.target).length / te.length) * 100) : 0,
      exp: te.length ? Math.round((te.reduce((a, x) => a + x.pnl, 0) / te.length) * 1000) / 1000 : 0,
      trainN: tr.length, trainWin: tr.length ? r1((tr.filter((x) => x.pnl > 0).length / tr.length) * 100) : 0,
    });
  }
  return out;
}

/** Peluang untuk skor saat ini. Butuh cukup data di uji & latih agar tidak sekadar kebetulan. */
export function probFor(buckets: CalibBucket[] | null | undefined, score: number, minN = 20) {
  const b = buckets?.find((x) => score >= x.min && score < x.max);
  if (!b || b.n < minN || b.trainN < minN) return null;
  // Pakai angka yang lebih kecil dari latih & uji: lebih konservatif.
  return { p: Math.min(b.winRate, b.trainWin), n: b.n + b.trainN, exp: b.exp, targetRate: b.targetRate, range: [b.min, b.max] as [number, number] };
}
