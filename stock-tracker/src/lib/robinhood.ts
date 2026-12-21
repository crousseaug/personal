import type { Holding, ImportSummary } from "./types";

const BUY_CODES = new Set(["BUY", "BTO", "BTC"]);
const SELL_CODES = new Set(["SELL", "STC", "STO"]);
const TRANSFER_IN_CODES = new Set(["REC", "ACATI", "ITRF"]);
const SPLIT_CODES = new Set(["SPL", "SPR"]);
const CRYPTO = new Set([
  "BTC",
  "ETH",
  "DOGE",
  "SOL",
  "ADA",
  "XRP",
  "AVAX",
  "LINK",
  "SHIB",
  "LTC",
  "BCH",
  "DOT",
  "MATIC",
  "UNI",
  "AAVE",
]);

type Position = { shares: number; cost: number; name: string };

export function yahooSymbol(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  return CRYPTO.has(upper) ? `${upper}-USD` : upper;
}

export function isTicker(symbol: string): boolean {
  return /^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol);
}

export function parseRobinhoodCsv(text: string): ImportSummary {
  const rows = parseCsv(text);
  if (rows.length === 0) {
    return emptySummary("The file is empty.");
  }

  const headerIndex = rows.findIndex((row) => looksLikeActivityHeader(row) || looksLikeHoldingsHeader(row));
  if (headerIndex === -1) {
    return emptySummary(
      "Could not find a Robinhood header. Use an account activity CSV, or a holdings sheet with Symbol, Shares, and Average cost.",
    );
  }

  const header = rows[headerIndex].map(normalizeHeader);
  if (looksLikeHoldingsHeader(rows[headerIndex])) {
    return parseHoldingsSheet(rows.slice(headerIndex + 1), header);
  }
  return parseActivity(rows.slice(headerIndex + 1), header);
}

function parseActivity(rows: string[][], header: string[]): ImportSummary {
  const dateIdx = indexOfHeader(header, ["activity date", "date"]);
  const symbolIdx = indexOfHeader(header, ["instrument", "symbol", "ticker"]);
  const codeIdx = indexOfHeader(header, ["trans code", "transaction code", "type"]);
  const qtyIdx = indexOfHeader(header, ["quantity", "shares"]);
  const priceIdx = indexOfHeader(header, ["price"]);
  const descIdx = indexOfHeader(header, ["description", "name"]);

  if (symbolIdx === -1 || codeIdx === -1 || qtyIdx === -1) {
    return emptySummary("The activity report is missing Instrument, Trans Code, or Quantity.");
  }

  const dated = rows
    .map((row, index) => ({ row, index, date: parseDate(cell(row, dateIdx)) }))
    .filter((item) => item.row.some((value) => value.trim() !== ""));

  const firstDate = dated[0]?.date ?? null;
  const lastDate = dated[dated.length - 1]?.date ?? null;
  const newestFirst = firstDate !== null && lastDate !== null && firstDate > lastDate;

  const ordered = [...dated].sort((a, b) => {
    const aTime = a.date ?? 0;
    const bTime = b.date ?? 0;
    if (aTime !== bTime) return aTime - bTime;
    return newestFirst ? b.index - a.index : a.index - b.index;
  });

  const positions = new Map<string, Position>();
  const skippedReasons = new Set<string>();
  let tradesUsed = 0;
  let rowsSkipped = 0;

  for (const item of ordered) {
    const symbol = normalizeSymbol(cell(item.row, symbolIdx));
    const code = cell(item.row, codeIdx).trim().toUpperCase();
    const quantity = Math.abs(parseNumber(cell(item.row, qtyIdx)));
    const price = Math.abs(parseNumber(cell(item.row, priceIdx)));
    const description = cell(item.row, descIdx);

    if (!symbol || !code) {
      rowsSkipped += 1;
      continue;
    }
    if (isOption(symbol, description)) {
      rowsSkipped += 1;
      skippedReasons.add("Options were skipped.");
      continue;
    }
    if (!isTicker(symbol)) {
      rowsSkipped += 1;
      skippedReasons.add("Some rows did not have a stock ticker.");
      continue;
    }

    const position = positions.get(symbol) ?? { shares: 0, cost: 0, name: description || symbol };

    if (BUY_CODES.has(code) || (TRANSFER_IN_CODES.has(code) && quantity > 0)) {
      if (quantity <= 0) {
        rowsSkipped += 1;
        continue;
      }
      position.shares += quantity;
      position.cost += quantity * (price || 0);
      if (description) position.name = cleanName(description, symbol);
      positions.set(symbol, position);
      tradesUsed += 1;
      continue;
    }

    if (SELL_CODES.has(code)) {
      if (quantity <= 0 || position.shares <= 0) {
        rowsSkipped += 1;
        continue;
      }
      const sold = Math.min(quantity, position.shares);
      const avg = position.shares > 0 ? position.cost / position.shares : 0;
      position.shares -= sold;
      position.cost -= avg * sold;
      if (position.shares < 1e-8) {
        position.shares = 0;
        position.cost = 0;
      }
      positions.set(symbol, position);
      tradesUsed += 1;
      continue;
    }

    if (SPLIT_CODES.has(code) && quantity > 0) {
      position.shares += quantity;
      positions.set(symbol, position);
      tradesUsed += 1;
      continue;
    }

    rowsSkipped += 1;
  }

  const holdings = [...positions.entries()]
    .filter(([, position]) => position.shares > 1e-6)
    .map(([symbol, position]) => ({
      symbol,
      name: position.name || symbol,
      shares: roundShares(position.shares),
      avgCost: position.shares > 0 ? roundMoney(position.cost / position.shares) : 0,
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));

  if (holdings.length === 0) {
    skippedReasons.add("No open stock positions were found. Export the full history, starting from your first purchase.");
  }

  return {
    holdings,
    tradesUsed,
    rowsSkipped,
    skippedReasons: [...skippedReasons],
  };
}

function parseHoldingsSheet(rows: string[][], header: string[]): ImportSummary {
  const symbolIdx = indexOfHeader(header, ["symbol", "ticker", "instrument"]);
  const sharesIdx = indexOfHeader(header, ["shares", "quantity", "qty"]);
  const costIdx = indexOfHeader(header, ["average cost", "avg cost", "average buy price", "cost", "price"]);
  const nameIdx = indexOfHeader(header, ["name", "description"]);

  if (symbolIdx === -1 || sharesIdx === -1) {
    return emptySummary("The holdings sheet needs Symbol and Shares columns.");
  }

  const holdings: Holding[] = [];
  let rowsSkipped = 0;
  for (const row of rows) {
    const symbol = normalizeSymbol(cell(row, symbolIdx));
    const shares = parseNumber(cell(row, sharesIdx));
    if (!symbol || shares <= 0 || !isTicker(symbol)) {
      if (row.some((value) => value.trim() !== "")) rowsSkipped += 1;
      continue;
    }
    holdings.push({
      symbol,
      name: cell(row, nameIdx) || symbol,
      shares: roundShares(shares),
      avgCost: roundMoney(Math.abs(parseNumber(cell(row, costIdx)))),
    });
  }

  return {
    holdings: holdings.sort((a, b) => a.symbol.localeCompare(b.symbol)),
    tradesUsed: holdings.length,
    rowsSkipped,
    skippedReasons: holdings.length === 0 ? ["No holdings rows were found."] : [],
  };
}

function looksLikeActivityHeader(row: string[]): boolean {
  const header = row.map(normalizeHeader);
  return (
    header.some((value) => value.includes("trans code") || value === "type") &&
    header.some((value) => value === "instrument" || value === "symbol" || value === "ticker")
  );
}

function looksLikeHoldingsHeader(row: string[]): boolean {
  const header = row.map(normalizeHeader);
  const hasSymbol = header.some((value) => value === "symbol" || value === "ticker");
  const hasShares = header.some((value) => value === "shares" || value === "quantity" || value === "qty");
  const hasActivity = header.some((value) => value.includes("trans code") || value === "activity date");
  return hasSymbol && hasShares && !hasActivity;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function indexOfHeader(header: string[], names: string[]): number {
  return header.findIndex((value) => names.includes(value));
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function cell(row: string[], index: number): string {
  if (index < 0) return "";
  return (row[index] ?? "").trim();
}

function normalizeSymbol(value: string): string {
  return value.trim().toUpperCase().replace(/^\$/, "");
}

function isOption(symbol: string, description: string): boolean {
  const text = `${symbol} ${description}`;
  return /\b(call|put)\b/i.test(text) || /\d{1,2}\/\d{1,2}\/\d{2,4}/.test(symbol);
}

function cleanName(description: string, symbol: string): string {
  const cleaned = description.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.toUpperCase() === symbol) return symbol;
  return cleaned.length > 48 ? symbol : cleaned;
}

export function parseNumber(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const negative = /^\(.*\)$/.test(trimmed) || trimmed.startsWith("-");
  const numeric = Number(trimmed.replace(/[$,()\s]/g, "").replace(/,/g, ""));
  if (!Number.isFinite(numeric)) return 0;
  return negative ? -Math.abs(numeric) : numeric;
}

function parseDate(value: string): number | null {
  if (!value) return null;
  const iso = Date.parse(value);
  if (Number.isFinite(iso)) return iso;
  const match = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!match) return null;
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  return Date.UTC(year, Number(match[1]) - 1, Number(match[2]));
}

function roundShares(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function roundMoney(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function emptySummary(reason: string): ImportSummary {
  return { holdings: [], tradesUsed: 0, rowsSkipped: 0, skippedReasons: [reason] };
}
