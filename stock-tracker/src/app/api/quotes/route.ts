import { yahooSymbol } from "@/lib/robinhood";
import type { Quote } from "@/lib/types";

const TICKER = /^[A-Z][A-Z0-9.-]{0,11}$/;
const MAX_SYMBOLS = 40;

type CacheEntry = { expires: number; quote: Quote };
const cache = new Map<string, CacheEntry>();

export async function GET(request: Request) {
  const url = new URL(request.url);
  const requested = (url.searchParams.get("symbols") ?? "")
    .split(",")
    .map((symbol) => symbol.trim().toUpperCase())
    .filter(Boolean);

  if (requested.length === 0) {
    return Response.json({ error: "Pass at least one symbol." }, { status: 400 });
  }
  if (requested.length > MAX_SYMBOLS) {
    return Response.json({ error: `Quote up to ${MAX_SYMBOLS} symbols per request.` }, { status: 400 });
  }
  if (requested.some((symbol) => !TICKER.test(symbol))) {
    return Response.json({ error: "Symbols must be tickers such as AAPL." }, { status: 400 });
  }

  const unique = [...new Set(requested)];
  const quotes: Record<string, Quote> = {};
  const errors: Record<string, string> = {};

  await mapPool(unique, 6, async (symbol) => {
    try {
      quotes[symbol] = await loadQuote(symbol);
    } catch (error) {
      errors[symbol] = error instanceof Error ? error.message : "Quote failed";
    }
  });

  return Response.json(
    { quotes, errors, fetchedAt: Date.now() },
    { headers: { "cache-control": "no-store" } },
  );
}

async function loadQuote(symbol: string): Promise<Quote> {
  const cached = cache.get(symbol);
  if (cached && cached.expires > Date.now()) return cached.quote;

  const marketSymbol = yahooSymbol(symbol);
  const response = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(marketSymbol)}?interval=1d&range=5d`,
    {
      headers: { "user-agent": "Mozilla/5.0", accept: "application/json" },
      cache: "no-store",
    },
  );
  if (!response.ok) {
    throw new Error(`Market data returned ${response.status}`);
  }

  const payload = (await response.json()) as {
    chart?: {
      result?: Array<{
        meta?: {
          symbol?: string;
          shortName?: string;
          longName?: string;
          currency?: string;
          regularMarketPrice?: number;
          chartPreviousClose?: number;
          previousClose?: number;
          regularMarketTime?: number;
        };
      }>;
      error?: { description?: string } | null;
    };
  };

  const meta = payload.chart?.result?.[0]?.meta;
  const price = meta?.regularMarketPrice;
  if (!meta || typeof price !== "number") {
    throw new Error(payload.chart?.error?.description || "No price returned");
  }

  const quote: Quote = {
    symbol,
    name: meta.longName || meta.shortName || symbol,
    price,
    previousClose: meta.chartPreviousClose ?? meta.previousClose ?? price,
    currency: meta.currency || "USD",
    asOf: (meta.regularMarketTime ?? Math.floor(Date.now() / 1000)) * 1000,
  };
  cache.set(symbol, { quote, expires: Date.now() + 60_000 });
  return quote;
}

async function mapPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let index = 0;
  async function run() {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
}
