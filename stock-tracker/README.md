# Portfolio tracker

A portfolio tracker for every stock you hold. It rebuilds the full open portfolio from a Robinhood account activity CSV and prices each holding with a live market quote.

Robinhood does not publish a stock portfolio API for personal apps. Sync works from the report you can download yourself:

1. In Robinhood, open Account → Reports and statements → Reports.
2. Generate an account activity report from your first purchase through today.
3. Download the CSV and import it in the app.

## Run

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

```bash
npm test
npm run build
```

Holdings stay in this browser. The sample report is labeled sample data until you import your own file.
