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
    const url = tag(b, 'link');
    if (!title || !url) continue;
    const pub = Date.parse(tag(b, 'pubDate'));
    items.push({
      title,
      url,
      source: tag(b, 'source'),
      publishedAt: Number.isFinite(pub) ? Math.floor(pub / 1000) : Math.floor(Date.now() / 1000),
      sentiment: sentimentScore(title),
    });
  }
  return items;
}

export function newsQuery(symbol: string, name: string, market: 'IDX' | 'US'): string {
  const code = symbol.replace('.JK', '');
  return market === 'IDX'
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(`saham ${code} when:3d`)}&hl=id&gl=ID&ceid=ID:id`
    : `https://news.google.com/rss/search?q=${encodeURIComponent(`${code} ${name} stock when:3d`)}&hl=en-US&gl=US&ceid=US:en`;
}

export async function fetchNews(symbol: string, name: string, market: 'IDX' | 'US'): Promise<NewsItem[]> {
  const res = await fetch(newsQuery(symbol, name, market), { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; trading-analisa/0.1)' } });
  if (!res.ok) throw new Error(`Gagal ambil berita ${symbol}: HTTP ${res.status}`);
  return parseRss(await res.text());
}
