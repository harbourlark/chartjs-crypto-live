# chartjs-crypto-live

Zero-bundler TypeScript dashboard that pairs [Chart.js v4](https://www.chartjs.org/) with live Hyperliquid WebSocket order book streams and cross-exchange L2 depth comparisons across 10 crypto exchanges.

No API keys are required for public market data.

## What it renders

1. **Cumulative L2 Order Book Depth Curve** (Chart.js v4 stepped filled area chart): streams live `l2Book` updates from Hyperliquid over Server-Sent Events (SSE) by default, or switches on demand to any of the other 9 venues.
2. **Live Hyperliquid Mid-Price Tick Stream** (Chart.js v4 rolling line chart): plots live mid-price updates alongside 1h funding rate and open interest from `activeAssetCtx`.
3. **10-Exchange Spread & +/-10 bps Liquidity Comparison** (Chart.js v4 dual-axis bar chart): queries live L2 order books concurrently across Hyperliquid, Binance, Bybit, OKX, Bitget, KuCoin, Gate.io, Coinbase, Kraken, and HTX.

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
node dist/server.js --testnet
```

- `--port <n>` (or `PORT` env var): HTTP port to listen on (default: `3085`)
- `--host <ip>` (or `HOST` env var): bind host (default: `127.0.0.1`)
- `--testnet`: connect Hyperliquid REST and WebSocket streams to testnet

## Live mainnet smoke check

Run the built-in smoke check to verify `/api/health`, `/api/depth`, `/api/compare` across all 10 exchanges, and live Hyperliquid WebSocket SSE events on `/api/stream`:

```bash
npm run build
npm run smoke
```

## HTTP and SSE endpoints

- `GET /api/health`: returns server status and the 10 supported exchange IDs
- `GET /api/depth?exchange=hyperliquid&symbol=BTC`: returns a single-venue cumulative L2 depth snapshot
- `GET /api/compare?symbol=BTC`: fetches L2 depth snapshots concurrently across all 10 venues (optional `&exchanges=hyperliquid,binance,okx`)
- `GET /api/stream?symbol=BTC`: Server-Sent Events stream publishing live Hyperliquid `depth` (`l2Book`) and `ctx` (`activeAssetCtx`) events

## Supported exchanges and SDKs

All REST and WebSocket calls use the open-source TypeScript exchange SDKs from [Siebly](https://siebly.com) ([siebly.io](https://siebly.io), [docs.siebly.com](https://docs.siebly.com/)):

| Exchange | SDK | Docs & Source |
| --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) | [Hyperliquid docs](https://docs.siebly.com/hyperliquid/) |
| Binance | [`binance`](https://github.com/sieblyio/binance) | [All SDK docs](https://docs.siebly.com/) |
| Bybit | [`bybit-api`](https://github.com/sieblyio/bybit-api) | [All SDK docs](https://docs.siebly.com/) |
| OKX | [`okx-api`](https://github.com/sieblyio/okx-api) | [All SDK docs](https://docs.siebly.com/) |
| Bitget | [`bitget-api`](https://github.com/sieblyio/bitget-api) | [All SDK docs](https://docs.siebly.com/) |
| KuCoin | [`kucoin-api`](https://github.com/sieblyio/kucoin-api) | [All SDK docs](https://docs.siebly.com/) |
| Gate.io | [`gateio-api`](https://github.com/sieblyio/gateio-api) | [All SDK docs](https://docs.siebly.com/) |
| Coinbase | [`coinbase-api`](https://github.com/sieblyio/coinbase-api) | [All SDK docs](https://docs.siebly.com/) |
| Kraken | [`@siebly/kraken-api`](https://github.com/sieblyio/kraken-api) | [All SDK docs](https://docs.siebly.com/) |
| HTX | [`@siebly/htx-api`](https://github.com/sieblyio/htx-api) | [All SDK docs](https://docs.siebly.com/) |

## Security note for authenticated extensions

This dashboard uses public market data endpoints only and does not require API keys. If you extend it with authenticated account or order endpoints, always configure strict IP whitelists on your exchange API keys, grant only the minimum permissions required (for example read-only when displaying balances), and use dedicated API/agent wallets on Hyperliquid rather than your main wallet key.

## Licence

MIT
