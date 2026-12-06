// Skor sentimen sederhana berbasis kata kunci (Indonesia + Inggris).
// Gratis dan cepat; bukan model AI, jadi hasilnya kasar dan sebaiknya
// dibaca bersama judul beritanya.

const POS = [
  'naik', 'melonjak', 'menguat', 'laba', 'untung', 'rekor', 'tumbuh', 'pertumbuhan', 'dividen', 'buyback',
  'akuisisi', 'ekspansi', 'kontrak baru', 'positif', 'rebound', 'bullish', 'borong', 'net buy', 'upgrade',
  'outperform', 'melesat', 'menghijau', 'surplus', 'target harga naik',
  'surge', 'soar', 'rally', 'beat', 'beats', 'record', 'growth', 'profit', 'upgrade', 'gain', 'gains',
  'strong', 'jump', 'jumps', 'raises', 'buy rating', 'expands', 'partnership', 'approval', 'dividend',
];
const NEG = [
  'turun', 'anjlok', 'melemah', 'rugi', 'kerugian', 'merosot', 'ambles', 'negatif', 'gagal bayar', 'default',
  'suspensi', 'suspend', 'gugatan', 'korupsi', 'penyelidikan', 'denda', 'pkpu', 'pailit', 'bearish', 'net sell',
  'downgrade', 'underperform', 'memerah', 'defisit', 'phk', 'arb', 'auto reject bawah', 'delisting',
  'plunge', 'fall', 'falls', 'drop', 'drops', 'miss', 'misses', 'loss', 'losses', 'lawsuit', 'probe',
  'downgrade', 'weak', 'cut', 'cuts', 'recall', 'fraud', 'investigation', 'layoffs', 'slump', 'tumble',
];

export function sentimentScore(text: string): number {
  const t = ` ${text.toLowerCase()} `;
  let pos = 0;
  let neg = 0;
  for (const w of POS) if (t.includes(` ${w} `) || t.includes(` ${w},`) || t.includes(` ${w}.`)) pos++;
  for (const w of NEG) if (t.includes(` ${w} `) || t.includes(` ${w},`) || t.includes(` ${w}.`)) neg++;
  if (pos + neg === 0) return 0;
  return Math.round(((pos - neg) / (pos + neg)) * 100) / 100;
}
