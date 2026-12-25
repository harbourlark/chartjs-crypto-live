# chartjs-crypto-live

[![npm version](https://img.shields.io/npm/v/chartjs-crypto-live.svg)](https://www.npmjs.com/package/chartjs-crypto-live)
[![CI](https://github.com/harbourlark/chartjs-crypto-live/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/chartjs-crypto-live/actions/workflows/ci.yml)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-blue.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Zero-bundler TypeScript dashboard and HTTP/SSE market-data server that pairs [Chart.js v4](https://www.chartjs.org/) with live Hyperliquid WebSocket order book streams and cross-exchange L2 depth comparisons across 10 crypto exchanges.

No API keys are required for public market data.

## Architecture

```text
Hyperliquid WebSocket (l2Book + activeAssetCtx)
  -> @siebly/hyperliquid-api WebsocketClient
    -> GET /api/stream (Server-Sent Events)
      -> Chart.js v4 cumulative depth curve + rolling mid-price line

10 Exchange REST Order Books (lazy per-exchange Siebly SDK clients)
  -> GET /api/depth & GET /api/compare
    -> Chart.js v4 dual-axis spread (bps) & +/-10 bps liquidity bar chart

Analytics (pure functions in src/analytics.ts, zero extra network logic)
  -> GET /api/analytics/imbalance, /api/analytics/spread,
     /api/analytics/hyperliquid/funding-extremes
    -> Chart.js v4-ready { labels, datasets } objects (chartData)
```

## What it renders

1. **Cumulative L2 Order Book Depth Curve** (Chart.js v4 stepped filled area chart): streams live `l2Book` updates from Hyperliquid over Server-Sent Events (SSE) by default, or switches on demand to any of the other 9 venues.
2. **Live Hyperliquid Mid-Price Tick Stream** (Chart.js v4 rolling line chart): plots live mid-price updates alongside 1h funding rate and open interest from `activeAssetCtx`.
3. **10-Exchange Spread & +/-10 bps Liquidity Comparison** (Chart.js v4 dual-axis bar chart): queries live L2 order books concurrently across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, and HTX.

4. **Analytics endpoints (v0.2.0)** return order book imbalance, cross-exchange spread summaries, and Hyperliquid funding extremes, each with a Chart.js v4-ready `chartData` object.

## Quick start

Requires Node.js 20 or newer.

```bash
git clone https://github.com/harbourlark/chartjs-crypto-live.git
cd chartjs-crypto-live
npm install
npm run build
npm start
```

Open `http://127.0.0.1:3085` in your browser.

### CLI options

```bash
node dist/server.js --port 3085 --host 127.0.0.1
node dist/server.js --port=4000 --testnet
node dist/server.js --version
```

| Option | Env var | Default | Description |
| --- | --- | --- | --- |
| `-p, --port <n>` | `PORT` | `3085` | HTTP port to listen on (`0` to `65535`) |
| `--host <ip>` | `HOST` | `127.0.0.1` | Bind host |
| `--testnet` | `HYPERLIQUID_TESTNET=true` | `false` | Connect Hyperliquid REST and WebSocket streams to testnet |
| `-v, --version` | | | Print package version and exit |
| `-h, --help` | | | Print usage help and exit |

## Programmatic usage

You can also import the depth helpers or embed the server directly in a TypeScript project:

```ts
import {
  fetchAllExchangeDepths,
  fetchExchangeOrderBook,
  buildDepthSnapshot,
  startServer,
} from 'chartjs-crypto-live';

const book = await fetchExchangeOrderBook('hyperliquid', 'BTC', 50);
const snapshot = buildDepthSnapshot(book, 25);
console.log(snapshot.midPrice, snapshot.spreadBps);

const summary = await fetchAllExchangeDepths('ETH', ['hyperliquid', 'binance', 'okx']);
console.log(summary.exchanges.map((row) => [row.exchange, row.spreadBps]));

const running = await startServer({ port: 3085, host: '127.0.0.1', testnet: false });
// Call running.close() on shutdown
```

## Analytics and Chart.js datasets

The `chartjs-crypto-live/analytics` entry point exports pure, zero-network functions that turn normalised order books and Hyperliquid asset contexts into summaries and Chart.js v4 `{ labels, datasets }` objects:

| Function | Purpose |
| --- | --- |
| `computeOrderBookImbalance(book, opts?)` | Top-N (`levels`) or bps-band (`bpsBand`) bid/ask notional, imbalance ratio from -1 to 1, size-weighted mid, and spread in bps |
| `summariseCrossExchangeSpread(books)` | Tightest and widest venue, best bid and ask across venues, cross-venue spread, mid-price dispersion in bps, and total +/-10 bps liquidity |
| `rankHyperliquidFundingExtremes(ctxs, limit?)` | Top positive and negative Hyperliquid funding markets with 1h and annualised rates in bps and percent |
| `buildChartJsSpreadDataset(summaryOrBooks)` | Chart.js v4 bar chart data for per-venue spread (bps) and +/-10 bps liquidity (USD) |
| `buildChartJsImbalanceDataset(imbalance)` | Chart.js v4 bar chart data for bid vs ask notional (USD) |
| `buildChartJsFundingDataset(summary)` | Chart.js v4 diverging bar chart data for funding extremes (annualised %) |

Drop the output straight into a Chart.js v4 chart:

```ts
import { fetchExchangeOrderBook } from 'chartjs-crypto-live';
import {
  computeOrderBookImbalance,
  buildChartJsImbalanceDataset,
} from 'chartjs-crypto-live/analytics';

const book = await fetchExchangeOrderBook('hyperliquid', 'BTC', 50);
const imbalance = computeOrderBookImbalance(book, { levels: 10 });
const data = buildChartJsImbalanceDataset(imbalance);

// In the browser, after loading Chart.js v4:
// new Chart(ctx, { type: 'bar', data });
console.log(imbalance.imbalance, data.labels);
```

`fetchHyperliquidFundingSnapshots()` loads per-market funding contexts for all Hyperliquid perpetuals through the Siebly [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) REST client ([Hyperliquid docs](https://docs.siebly.com/hyperliquid/)), ready for `rankHyperliquidFundingExtremes()`.

## Live mainnet smoke check

Run the built-in 12-check smoke suite to verify `/api/health`, `/api/depth`, `/api/compare` across all 10 exchanges, live Hyperliquid WebSocket SSE events on `/api/stream`, HTTP 400/404/405 validation, the analytics endpoints, and live Hyperliquid mainnet funding extremes:

```bash
npm run build
npm run smoke
```

## HTTP and SSE API reference

All API endpoints accept `GET` (and `HEAD`). Unsupported HTTP methods return `405 Method Not Allowed`.

| Endpoint | Query parameters | Success | Validation / Error |
| --- | --- | --- | --- |
| `GET /` | none | `200 text/html` dashboard | |
| `GET /api/health` | none | `200` `{ ok, version, testnet, exchanges }` | |
| `GET /api/depth` | `exchange` (default `hyperliquid`), `symbol` (default `BTC`), `depth` (`1..500`, default `50`) | `200` `DepthSnapshot` | `400` unknown exchange, invalid symbol, or invalid depth; `502` upstream exchange error |
| `GET /api/compare` | `symbol` (default `BTC`), `exchanges` (comma-separated list or `all`), `depth` (`1..500`, default `50`) | `200` `ComparisonSummary` | `400` unknown exchange, empty list, invalid symbol, or invalid depth |
| `GET /api/stream` | `symbol` (default `BTC`) | `200 text/event-stream` (`ready`, `depth`, `ctx`, `error` events) | `400` invalid symbol |
| `GET /api/analytics/imbalance` | `exchange` (default `hyperliquid`), `symbol` (default `BTC`), `levels` (`1..500`, default `10`), `bpsBand` (`> 0` and `<= 1000`, optional) | `200` imbalance summary + `chartData` | `400` unknown exchange, invalid symbol, levels, or bpsBand; `502` upstream error or empty book |
| `GET /api/analytics/spread` | `symbol` (default `BTC`), `exchanges` (comma-separated list or `all`) | `200` cross-exchange spread summary + per-venue `errors` + `chartData` | `400` unknown exchange, empty list, or invalid symbol |
| `GET /api/analytics/hyperliquid/funding-extremes` | `limit` (`1..50`, default `10`) | `200` `topPositive`, `topNegative`, `marketCount` + `chartData` | `400` invalid limit; `502` upstream error |

## Supported exchanges and SDKs

All REST and WebSocket calls use the open-source TypeScript exchange SDKs from [Siebly](https://siebly.io) ([siebly.com](https://siebly.com), [docs.siebly.com](https://docs.siebly.com/)):

| Exchange | SDK | Docs & Source |
| --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) | [Hyperliquid docs](https://docs.siebly.com/hyperliquid/) |
| Binance | [`binance`](https://github.com/sieblyio/binance) | [docs.siebly.com/binance/](https://docs.siebly.com/binance/) |
| Bybit | [`bybit-api`](https://github.com/sieblyio/bybit-api) | [docs.siebly.com/bybit/](https://docs.siebly.com/bybit/) |
| OKX | [`okx-api`](https://github.com/sieblyio/okx-api) | [docs.siebly.com/okx/](https://docs.siebly.com/okx/) |
| Bitget | [`bitget-api`](https://github.com/sieblyio/bitget-api) | [docs.siebly.com/bitget/](https://docs.siebly.com/bitget/) |
| KuCoin | [`kucoin-api`](https://github.com/sieblyio/kucoin-api) | [docs.siebly.com/kucoin/](https://docs.siebly.com/kucoin/) |
| Gate.io | [`gateio-api`](https://github.com/sieblyio/gateio-api) | [docs.siebly.com/gateio/](https://docs.siebly.com/gateio/) |
| Coinbase | [`coinbase-api`](https://github.com/sieblyio/coinbase-api) | [docs.siebly.com/coinbase/](https://docs.siebly.com/coinbase/) |
| Kraken | [`@siebly/kraken-api`](https://github.com/sieblyio/kraken-api) | [docs.siebly.com/kraken/](https://docs.siebly.com/kraken/) |
| HTX | [`@siebly/htx-api`](https://github.com/sieblyio/htx-api) | [docs.siebly.com/htx/](https://docs.siebly.com/htx/) |

## Tests

```bash
npm run build
npm test
```

The unit tests use Node's built-in `node:test` runner, make no network calls, and cover the analytics helpers, Chart.js dataset builders, empty-book edge cases, and package exports. CI runs typecheck, build, and tests on Node 20 and 22.

## Troubleshooting

- **One or two exchanges return an error in `/api/compare`**: Some venues geo-restrict specific cloud IP ranges (for example Binance or Bybit from US datacentres). `/api/compare` isolates per-exchange errors so the remaining venues still render, and you can filter with `?exchanges=hyperliquid,coinbase,kraken,okx`.
- **`/api/stream` receives `ready` but no `depth` events**: Check that your symbol exists as a Hyperliquid perpetual coin (for example `BTC`, `ETH`, `SOL`, `HYPE`) and that outbound WebSocket traffic is allowed.
- **Port already in use**: Start on another port with `node dist/server.js --port 3090`.

## Related repositories

- [`hyperliquid-live-chart`](https://github.com/harbourlark/hyperliquid-live-chart): Lightweight Charts v5 live Hyperliquid candlestick and order book app
- [`klinechart-crypto-live`](https://github.com/harbourlark/klinechart-crypto-live): KLineChart v9 live 10-exchange candlestick dashboard
- [`hyperliquid-api-mcp`](https://github.com/harbourlark/hyperliquid-api-mcp): Model Context Protocol server for Hyperliquid
- [`crypto-exchange-mcp-server`](https://github.com/harbourlark/crypto-exchange-mcp-server): Unified 10-exchange MCP server

## Security note for authenticated extensions

This dashboard uses public market data endpoints only and does not require API keys. If you extend it with authenticated account or order endpoints:

- Always configure strict IP whitelists on your exchange API keys.
- Grant only the minimum permissions required (for example read-only when displaying balances).
- On Hyperliquid, use a dedicated API/agent wallet rather than your main wallet key.
- See [`SECURITY.md`](./SECURITY.md) for reporting vulnerabilities.

## Contributing

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for local development, smoke testing, and pull request guidelines.

## Licence

MIT
