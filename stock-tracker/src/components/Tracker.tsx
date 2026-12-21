"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { money, shares as formatShares, signedMoney, signedPercent } from "@/lib/format";
import { parseRobinhoodCsv } from "@/lib/robinhood";
import type { Holding, PortfolioState, Quote } from "@/lib/types";

const STORAGE_KEY = "stock-tracker:v1";
const STORE_EVENT = "stock-tracker:change";

const EMPTY: PortfolioState = {
  holdings: [],
  source: "empty",
  importedAt: null,
  fileName: null,
};

let cachedRaw: string | null = null;
let cachedPortfolio: PortfolioState = EMPTY;

function readPortfolio(): PortfolioState {
  if (typeof window === "undefined") return EMPTY;
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === cachedRaw) return cachedPortfolio;
  cachedRaw = saved;
  if (!saved) {
    cachedPortfolio = EMPTY;
    return cachedPortfolio;
  }
  try {
    cachedPortfolio = JSON.parse(saved) as PortfolioState;
  } catch {
    cachedPortfolio = EMPTY;
  }
  return cachedPortfolio;
}

function writePortfolio(next: PortfolioState) {
  const raw = JSON.stringify(next);
  window.localStorage.setItem(STORAGE_KEY, raw);
  cachedRaw = raw;
  cachedPortfolio = next;
  window.dispatchEvent(new Event(STORE_EVENT));
}

function subscribePortfolio(onStoreChange: () => void) {
  window.addEventListener(STORE_EVENT, onStoreChange);
  window.addEventListener("storage", onStoreChange);
  return () => {
    window.removeEventListener(STORE_EVENT, onStoreChange);
    window.removeEventListener("storage", onStoreChange);
  };
}

export function Tracker() {
  const portfolio = useSyncExternalStore(subscribePortfolio, readPortfolio, () => EMPTY);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [quoteErrors, setQuoteErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("Import a Robinhood activity report to sync your holdings.");
  const [busy, setBusy] = useState(false);
  const [pricedAt, setPricedAt] = useState<string | null>(null);
  const [symbol, setSymbol] = useState("");
  const [shareCount, setShareCount] = useState("");
  const [avgCost, setAvgCost] = useState("");
  const symbolKey = portfolio.holdings.map((holding) => holding.symbol).join(",");

  useEffect(() => {
    if (!symbolKey) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setBusy(true);
      setStatus("Updating prices…");
      try {
        const payload = await fetchQuotes(symbolKey.split(","));
        if (cancelled) return;
        setQuotes(payload.quotes);
        setQuoteErrors(payload.errors);
        const failed = Object.keys(payload.errors).length;
        const count = symbolKey.split(",").length;
        setStatus(
          failed > 0
            ? `Prices updated. ${failed} symbol${failed === 1 ? "" : "s"} could not be priced.`
            : `Prices updated for all ${count} stocks.`,
        );
        setPricedAt(new Date().toLocaleTimeString());
        const current = readPortfolio();
        writePortfolio({
          ...current,
          holdings: current.holdings.map((holding) => ({
            ...holding,
            name: payload.quotes[holding.symbol]?.name || holding.name,
          })),
        });
      } catch (error) {
        if (!cancelled) setStatus(error instanceof Error ? error.message : "Could not update prices.");
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbolKey]);

  const rows = useMemo(() => {
    return [...portfolio.holdings]
      .map((holding) => {
        const quote = quotes[holding.symbol];
        const price = quote?.price ?? null;
        const marketValue = price === null ? null : price * holding.shares;
        const cost = holding.avgCost * holding.shares;
        const gain = marketValue === null ? null : marketValue - cost;
        const dayChange =
          quote === undefined ? null : (quote.price - quote.previousClose) * holding.shares;
        return { holding, quote, price, marketValue, cost, gain, dayChange };
      })
      .sort((a, b) => (b.marketValue ?? b.cost) - (a.marketValue ?? a.cost));
  }, [portfolio.holdings, quotes]);

  const totals = useMemo(() => {
    const marketValue = rows.reduce((sum, row) => sum + (row.marketValue ?? 0), 0);
    const cost = rows.reduce((sum, row) => sum + row.cost, 0);
    const dayChange = rows.reduce((sum, row) => sum + (row.dayChange ?? 0), 0);
    const priced = rows.every((row) => row.marketValue !== null) && rows.length > 0;
    return {
      marketValue,
      cost,
      gain: marketValue - cost,
      gainPercent: cost > 0 ? ((marketValue - cost) / cost) * 100 : 0,
      dayChange,
      priced,
    };
  }, [rows]);

  async function refreshQuotes(holdings: Holding[]) {
    if (holdings.length === 0) return;
    setBusy(true);
    setStatus("Updating prices for every stock…");
    try {
      const payload = await fetchQuotes(holdings.map((holding) => holding.symbol));
      setQuotes(payload.quotes);
      setQuoteErrors(payload.errors);
      const failed = Object.keys(payload.errors).length;
      setStatus(
        failed > 0
          ? `Prices updated. ${failed} symbol${failed === 1 ? "" : "s"} could not be priced.`
          : `Prices updated for all ${holdings.length} stocks.`,
      );
      setPricedAt(new Date().toLocaleTimeString());
      const current = readPortfolio();
      writePortfolio({
        ...current,
        holdings: current.holdings.map((holding) => ({
          ...holding,
          name: payload.quotes[holding.symbol]?.name || holding.name,
        })),
      });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not update prices.");
    } finally {
      setBusy(false);
    }
  }

  async function importText(text: string, fileName: string, source: PortfolioState["source"]) {
    const result = parseRobinhoodCsv(text);
    if (result.holdings.length === 0) {
      setStatus(result.skippedReasons[0] || "No holdings found in that file.");
      return;
    }
    writePortfolio({
      holdings: result.holdings,
      source,
      importedAt: new Date().toISOString(),
      fileName,
    });
    const skipped = result.skippedReasons.length > 0 ? ` ${result.skippedReasons.join(" ")}` : "";
    setStatus(`Synced all ${result.holdings.length} stocks from ${fileName}.${skipped}`);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    const text = await file.text();
    await importText(text, file.name, "import");
  }

  async function loadSample() {
    const response = await fetch("/sample-robinhood-activity.csv");
    const text = await response.text();
    await importText(text, "sample-robinhood-activity.csv", "sample");
  }

  function addHolding(event: React.FormEvent) {
    event.preventDefault();
    const nextSymbol = symbol.trim().toUpperCase();
    const nextShares = Number(shareCount);
    const nextCost = Number(avgCost);
    if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(nextSymbol) || !(nextShares > 0) || !(nextCost >= 0)) {
      setStatus("Enter a ticker, a share count above zero, and an average cost.");
      return;
    }
    const current = readPortfolio();
    const existing = current.holdings.find((holding) => holding.symbol === nextSymbol);
    const holdings = existing
      ? current.holdings.map((holding) =>
          holding.symbol === nextSymbol
            ? { ...holding, shares: nextShares, avgCost: nextCost }
            : holding,
        )
      : [...current.holdings, { symbol: nextSymbol, name: nextSymbol, shares: nextShares, avgCost: nextCost }];
    writePortfolio({
      ...current,
      holdings: holdings.sort((a, b) => a.symbol.localeCompare(b.symbol)),
      source: current.source === "empty" ? "manual" : current.source,
    });
    setSymbol("");
    setShareCount("");
    setAvgCost("");
    setStatus(`Saved ${nextSymbol}.`);
  }

  function removeHolding(target: string) {
    const current = readPortfolio();
    const holdings = current.holdings.filter((holding) => holding.symbol !== target);
    writePortfolio({
      ...current,
      holdings,
      source: holdings.length === 0 ? "empty" : current.source,
    });
  }

  function clearPortfolio() {
    writePortfolio(EMPTY);
    setQuotes({});
    setQuoteErrors({});
    setStatus("Portfolio cleared.");
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Every holding, priced together</p>
          <h1>Portfolio tracker</h1>
        </div>
        <div className="top-actions">
          <button type="button" onClick={() => refreshQuotes(portfolio.holdings)} disabled={busy || portfolio.holdings.length === 0}>
            {busy ? "Updating…" : "Refresh prices"}
          </button>
          <button type="button" className="ghost" onClick={clearPortfolio} disabled={portfolio.holdings.length === 0}>
            Clear
          </button>
        </div>
      </header>

      <section className="hero">
        <div>
          <p className="label">Market value</p>
          <p className="hero-value">{totals.priced ? money(totals.marketValue) : portfolio.holdings.length ? "Pricing…" : money(0)}</p>
          <p className={tone(totals.dayChange)}>
            Today {totals.priced ? signedMoney(totals.dayChange) : "—"}
          </p>
        </div>
        <dl className="stats">
          <div>
            <dt>Cost basis</dt>
            <dd>{money(totals.cost)}</dd>
          </div>
          <div>
            <dt>Total gain</dt>
            <dd className={tone(totals.gain)}>
              {totals.priced ? `${signedMoney(totals.gain)} · ${signedPercent(totals.gainPercent)}` : "—"}
            </dd>
          </div>
          <div>
            <dt>Stocks</dt>
            <dd>{portfolio.holdings.length}</dd>
          </div>
        </dl>
      </section>

      <p className="status" role="status">
        {status}
        {pricedAt ? ` Last priced at ${pricedAt}.` : ""}
      </p>
      {portfolio.source === "sample" ? (
        <p className="banner">Sample data. Import your own Robinhood report to replace it.</p>
      ) : null}

      <section className="panel sync">
        <div>
          <h2>Sync from Robinhood</h2>
          <p>
            Import one Robinhood activity report and this portfolio keeps every stock you still hold, not a short watchlist. Robinhood does not offer a public stock-holdings API for personal apps, so the sync uses the CSV you can download.
          </p>
          <ol>
            <li>In Robinhood, open Account, then Reports and statements, then Reports.</li>
            <li>Generate a report from your first purchase through today.</li>
            <li>Download the CSV and drop it here. Every open stock is rebuilt from the full buy and sell history.</li>
          </ol>
        </div>
        <label className="drop">
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => {
              void onFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <span>Drop a Robinhood CSV, or choose a file</span>
        </label>
        <button type="button" className="ghost" onClick={() => void loadSample()}>
          Load sample report
        </button>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>All stocks</h2>
          <p>
            {portfolio.holdings.length > 0
              ? `${portfolio.holdings.length} holdings${portfolio.fileName ? ` · ${portfolio.fileName}` : ""}`
              : "No Robinhood file imported yet"}
          </p>
        </div>
        {portfolio.holdings.length === 0 ? (
          <p className="empty">No positions yet. Import a report, load the sample, or add a ticker below.</p>
        ) : (
          <>
          <div className="holding-cards">
            {rows.map((row) => (
              <article key={row.holding.symbol} className="holding-card">
                <div className="holding-card-top">
                  <div>
                    <strong>{row.holding.symbol}</strong>
                    <span>{row.holding.name}</span>
                  </div>
                  <button type="button" className="text" onClick={() => removeHolding(row.holding.symbol)}>
                    Remove
                  </button>
                </div>
                <dl>
                  <div><dt>Shares</dt><dd>{formatShares(row.holding.shares)}</dd></div>
                  <div><dt>Price</dt><dd>{row.price === null ? "—" : money(row.price)}</dd></div>
                  <div><dt>Value</dt><dd>{row.marketValue === null ? "—" : money(row.marketValue)}</dd></div>
                  <div>
                    <dt>Weight</dt>
                    <dd>
                      {row.marketValue === null || totals.marketValue <= 0
                        ? "—"
                        : `${((row.marketValue / totals.marketValue) * 100).toFixed(1)}%`}
                    </dd>
                  </div>
                  <div>
                    <dt>Gain</dt>
                    <dd className={row.gain === null ? "" : tone(row.gain)}>
                      {row.gain === null ? "—" : signedMoney(row.gain)}
                    </dd>
                  </div>
                </dl>
              </article>
            ))}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Shares</th>
                  <th>Avg cost</th>
                  <th>Price</th>
                  <th>Value</th>
                  <th>Weight</th>
                  <th>Gain</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.holding.symbol}>
                    <td>
                      <strong>{row.holding.symbol}</strong>
                      <span>{row.holding.name}</span>
                    </td>
                    <td>{formatShares(row.holding.shares)}</td>
                    <td>{money(row.holding.avgCost)}</td>
                    <td>{row.price === null ? quoteErrors[row.holding.symbol] || "—" : money(row.price)}</td>
                    <td>{row.marketValue === null ? "—" : money(row.marketValue)}</td>
                    <td>
                      {row.marketValue === null || totals.marketValue <= 0
                        ? "—"
                        : `${((row.marketValue / totals.marketValue) * 100).toFixed(1)}%`}
                    </td>
                    <td className={row.gain === null ? "" : tone(row.gain)}>
                      {row.gain === null ? "—" : signedMoney(row.gain)}
                    </td>
                    <td>
                      <button type="button" className="text" onClick={() => removeHolding(row.holding.symbol)}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

      <section className="panel">
        <h2>Add a position</h2>
        <form className="add-form" onSubmit={addHolding}>
          <label>
            Ticker
            <input value={symbol} onChange={(event) => setSymbol(event.target.value)} placeholder="AAPL" />
          </label>
          <label>
            Shares
            <input value={shareCount} onChange={(event) => setShareCount(event.target.value)} inputMode="decimal" placeholder="10" />
          </label>
          <label>
            Average cost
            <input value={avgCost} onChange={(event) => setAvgCost(event.target.value)} inputMode="decimal" placeholder="190.00" />
          </label>
          <button type="submit">Save position</button>
        </form>
      </section>
    </div>
  );
}

function tone(value: number): string {
  if (value > 0) return "up";
  if (value < 0) return "down";
  return "";
}

async function fetchQuotes(symbols: string[]) {
  const quotes: Record<string, Quote> = {};
  const errors: Record<string, string> = {};
  for (let index = 0; index < symbols.length; index += 40) {
    const chunk = symbols.slice(index, index + 40);
    const response = await fetch(`/api/quotes?symbols=${encodeURIComponent(chunk.join(","))}`);
    const payload = (await response.json()) as {
      quotes?: Record<string, Quote>;
      errors?: Record<string, string>;
      error?: string;
    };
    if (!response.ok) throw new Error(payload.error || "Could not update prices.");
    Object.assign(quotes, payload.quotes ?? {});
    Object.assign(errors, payload.errors ?? {});
  }
  return { quotes, errors };
}
