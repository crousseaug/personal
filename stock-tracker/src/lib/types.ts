export type Holding = {
  symbol: string;
  name: string;
  shares: number;
  avgCost: number;
};

export type Quote = {
  symbol: string;
  name: string;
  price: number;
  previousClose: number;
  currency: string;
  asOf: number;
};

export type PortfolioState = {
  holdings: Holding[];
  source: "empty" | "sample" | "import" | "manual";
  importedAt: string | null;
  fileName: string | null;
};

export type ImportSummary = {
  holdings: Holding[];
  tradesUsed: number;
  rowsSkipped: number;
  skippedReasons: string[];
};
