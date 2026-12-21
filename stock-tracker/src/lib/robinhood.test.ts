import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseRobinhoodCsv } from "./robinhood.ts";

test("rebuilds open positions from a newest-first Robinhood activity report", () => {
  const csv = readFileSync(new URL("../../public/sample-robinhood-activity.csv", import.meta.url), "utf8");
  const result = parseRobinhoodCsv(csv);
  const bySymbol = Object.fromEntries(result.holdings.map((holding) => [holding.symbol, holding]));

  assert.equal(result.holdings.length, 12);
  assert.deepEqual(
    result.holdings.map((holding) => holding.symbol),
    ["AAPL", "AMD", "AMZN", "AVGO", "COST", "GOOGL", "META", "MSFT", "NVDA", "QQQ", "SPY", "TSLA"],
  );
  assert.equal(bySymbol.AAPL.shares, 10);
  assert.equal(bySymbol.MSFT.shares, 3);
  assert.equal(bySymbol.NVDA.shares, 6);
  assert.equal(bySymbol.SPY.shares, 6);
  assert.equal(bySymbol.COST.shares, 1);
  assert.ok(bySymbol.AAPL.avgCost > 200 && bySymbol.AAPL.avgCost < 210);
  assert.equal(bySymbol.NVDA.avgCost, 132.2);
});

test("reads a simple holdings sheet", () => {
  const result = parseRobinhoodCsv("Symbol,Shares,Average cost\nAAPL,2.5,190.25\n");
  assert.deepEqual(result.holdings, [
    { symbol: "AAPL", name: "AAPL", shares: 2.5, avgCost: 190.25 },
  ]);
});
