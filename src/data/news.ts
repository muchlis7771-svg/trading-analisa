// Berita per saham dari Google News RSS (gratis).
import { sentimentScore } from '../analysis/sentiment.ts';

export interface NewsItem {
  title: string;
  url: string;
  source: string;
  publishedAt: number;
  sentiment: number;
}

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : '';
}

export function parseRss(xml: string, limit = 15): NewsItem[] {
  const items: NewsItem[] = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) && items.length < limit) {
    const b = m[1];
    const title = tag(b, 'title');
    let url = tag(b, 'link');
    // Tautan Bing berupa redirect; ambil URL artikel aslinya.
    const real = url.match(/[?&]url=([^&]+)/);
    if (real) url = decodeURIComponent(real[1]);
    if (!title || !url) continue;
    const pub = Date.parse(tag(b, 'pubDate'));
    items.push({
      title,
      url,
      source: tag(b, 'source') || tag(b, 'News:Source'),
      publishedAt: Number.isFinite(pub) ? Math.floor(pub / 1000) : Math.floor(Date.now() / 1000),
      sentiment: sentimentScore(`${title}. ${tag(b, 'description')}`),
    });
  }
  return items;
}

export function newsQuery(symbol: string, name: string, market: 'IDX' | 'US' | 'CRYPTO'): string {
  const code = symbol.replace('.JK', '').replace('-USD', '');
  if (market === 'CRYPTO') return `https://news.google.com/rss/search?q=${encodeURIComponent(`${name} crypto when:3d`)}&hl=en-US&gl=US&ceid=US:en`;
  return market === 'IDX'
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(`saham ${code} when:3d`)}&hl=id&gl=ID&ceid=ID:id`
    : `https://news.google.com/rss/search?q=${encodeURIComponent(`${code} ${name} stock when:3d`)}&hl=en-US&gl=US&ceid=US:en`;
}

export function bingQuery(symbol: string, name: string, market: 'IDX' | 'US' | 'CRYPTO'): string {
  const code = symbol.replace('.JK', '').replace('-USD', '');
  const q = market === 'IDX' ? `saham ${code}` : market === 'CRYPTO' ? `${name} ${code} crypto` : `${code} ${name} stock`;
  return `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&setlang=${market === 'IDX' ? 'id' : 'en'}`;
}

/** Bing News RSS lebih dulu (Google News sering menolak IP server Cloudflare), Google sebagai cadangan. */
export async function fetchNews(symbol: string, name: string, market: 'IDX' | 'US' | 'CRYPTO'): Promise<NewsItem[]> {
  const errors: string[] = [];
  for (const url of [bingQuery(symbol, name, market), newsQuery(symbol, name, market)]) {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; trading-analisa/0.1)', Accept: 'application/rss+xml, text/xml' } });
    if (!res.ok) {
      errors.push(`HTTP ${res.status}`);
      continue;
    }
    const items = parseRss(await res.text()).filter((n) => Date.now() / 1000 - n.publishedAt < 7 * 86400);
    if (items.length) return items;
    errors.push('kosong');
  }
  throw new Error(`Gagal ambil berita ${symbol}: ${errors.join(', ')}`);
}

/** Berita makro: dalam negeri (IHSG, BI, rupiah) dan global (Wall Street, The Fed). */
export type MacroKey = 'MACRO_ID' | 'MACRO_GLOBAL' | 'MACRO_POLITIK' | 'MACRO_CRYPTO';
export const MACRO_QUERIES: Record<MacroKey, string> = {
  MACRO_ID: 'https://www.bing.com/news/search?q=' + encodeURIComponent('IHSG OR "Bank Indonesia" OR rupiah ekonomi') + '&format=rss&setlang=id',
  MACRO_GLOBAL: 'https://www.bing.com/news/search?q=' + encodeURIComponent('"Wall Street" OR "Federal Reserve" OR "global markets" stocks') + '&format=rss&setlang=en',
  // Politik & keamanan: demo, kerusuhan, pemilu, perang, sanksi, krisis (dipakai untuk deteksi risiko peristiwa).
  MACRO_CRYPTO: 'https://www.bing.com/news/search?q=' + encodeURIComponent('bitcoin OR crypto market OR ETF bitcoin OR SEC crypto') + '&format=rss&setlang=en',
  MACRO_POLITIK: 'https://www.bing.com/news/search?q=' + encodeURIComponent('demo OR kerusuhan OR pemilu OR krisis OR perang OR DPR OR presiden Indonesia') + '&format=rss&setlang=id',
};

export async function fetchMacroNews(key: MacroKey): Promise<NewsItem[]> {
  const res = await fetch(MACRO_QUERIES[key], { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; trading-analisa/0.1)' } });
  if (!res.ok) throw new Error(`Gagal ambil berita makro ${key}: HTTP ${res.status}`);
  return parseRss(await res.text(), 20).filter((n) => Date.now() / 1000 - n.publishedAt < 3 * 86400);
}
