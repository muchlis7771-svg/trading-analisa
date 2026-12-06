// Pengambil data harga dari endpoint chart Yahoo Finance (gratis, tidak resmi).
// Data IDX biasanya tertunda ~10-15 menit. Endpoint ini bisa berubah atau
// membatasi request; karena itu semua akses data lewat modul ini saja,
// supaya mudah diganti ke penyedia berbayar nanti.

import type { Bar } from '../analysis/indicators.ts';

const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];

export interface Quote {
  bars: Bar[];
  currency: string;
  regularMarketPrice: number | null;
  regularMarketTime: number | null;
  previousClose: number | null;
}

export async function fetchChart(symbol: string, interval: '1m' | '5m' | '15m' | '1d', range: string): Promise<Quote> {
  let lastErr = '';
  for (const host of HOSTS) {
    const url = `${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}&includePrePost=false`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; trading-analisa/0.1)', Accept: 'application/json' },
    });
    if (!res.ok) {
      lastErr = `HTTP ${res.status}`;
      continue;
    }
    const json: any = await res.json();
    const r = json?.chart?.result?.[0];
    if (!r) {
      lastErr = json?.chart?.error?.description ?? 'data kosong';
      continue;
    }
    const ts: number[] = r.timestamp ?? [];
    const q = r.indicators?.quote?.[0] ?? {};
    const bars: Bar[] = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
      if (o == null || h == null || l == null || c == null) continue;
      bars.push({ ts: ts[i], open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 });
    }
    return {
      bars,
      currency: r.meta?.currency ?? '',
      regularMarketPrice: r.meta?.regularMarketPrice ?? null,
      regularMarketTime: r.meta?.regularMarketTime ?? null,
      previousClose: r.meta?.chartPreviousClose ?? r.meta?.previousClose ?? null,
    };
  }
  throw new Error(`Gagal ambil ${symbol} ${interval}: ${lastErr}`);
}

// Cache singkat di memori Worker supaya banyak user yang membuka saham yang sama
// tidak membuat request berulang ke sumber data (Cache API tidak aktif di workers.dev).
const memo = new Map<string, { at: number; data: Quote }>();

export async function fetchChartCached(symbol: string, interval: '1m' | '5m' | '15m' | '1d', range: string, ttlSec = 55): Promise<Quote> {
  const key = `${symbol}|${interval}|${range}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttlSec * 1000) return hit.data;
  const data = await fetchChart(symbol, interval, range);
  memo.set(key, { at: Date.now(), data });
  if (memo.size > 200) memo.delete(memo.keys().next().value!);
  return data;
}
