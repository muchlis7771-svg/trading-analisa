// Ringkasan perdagangan harian per saham dari situs resmi BEI (idx.co.id), gratis & publik:
// berisi beli/jual investor asing (lembar), volume, nilai, frekuensi untuk semua saham.
// Data tersedia setelah bursa tutup (±17:00 WIB). Situs BEI bisa memblokir akses otomatis;
// jika gagal, fitur aliran asing hanya menampilkan "data belum tersedia".

export interface IdxSummaryRow {
  code: string;
  close: number;
  prev: number;
  volume: number;
  value: number;
  freq: number;
  fbuy: number;
  fsell: number;
}

export async function fetchIdxSummary(yyyymmdd: string): Promise<IdxSummaryRow[]> {
  const url = `https://www.idx.co.id/primary/TradingSummary/GetStockSummary?length=9999&start=0&date=${yyyymmdd}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://www.idx.co.id/id/data-pasar/ringkasan-perdagangan/ringkasan-saham/',
    },
  });
  if (!res.ok) throw new Error(`BEI HTTP ${res.status}`);
  const j: any = await res.json();
  const rows: any[] = j?.data ?? [];
  return rows
    .filter((r) => r && r.StockCode && Number(r.Volume) > 0)
    .map((r) => ({
      code: String(r.StockCode),
      close: Number(r.Close) || 0,
      prev: Number(r.Previous) || 0,
      volume: Number(r.Volume) || 0,
      value: Number(r.Value) || 0,
      freq: Number(r.Frequency) || 0,
      fbuy: Number(r.ForeignBuy) || 0,
      fsell: Number(r.ForeignSell) || 0,
    }));
}
