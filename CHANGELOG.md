# Changelog

## 0.2.0 (2026-12-22)

- Add `src/analytics.ts` with pure, zero-network helpers: `computeOrderBookImbalance()`, `summariseCrossExchangeSpread()`, `rankHyperliquidFundingExtremes()`, `buildChartJsSpreadDataset()`, `buildChartJsImbalanceDataset()`, and `buildChartJsFundingDataset()`, which return Chart.js v4-ready `{ labels, datasets }` objects.
- Export the analytics helpers from the package root and add the `chartjs-crypto-live/analytics` subpath export.
- Add `fetchHyperliquidFundingSnapshots()` (Hyperliquid `metaAndAssetCtxs` via the lazy Siebly `@siebly/hyperliquid-api` REST client) and `fetchOrderBooksForExchanges()` with per-venue error isolation.
- Add typed analytics routes `GET /api/analytics/imbalance`, `GET /api/analytics/spread`, and `GET /api/analytics/hyperliquid/funding-extremes`, each returning the summary plus Chart.js `chartData`, with HTTP 400 validation for `exchange`, `exchanges`, `symbol`, `levels`, `bpsBand`, and `limit`.
- Add a zero-network `node:test` unit test suite (`npm test`) and run it in CI on Node 20 and 22 and in `prepublishOnly`.
- Expand `npm run smoke` to 12 checks, adding the analytics endpoints, live Hyperliquid mainnet funding extremes, and analytics validation.

## 0.1.1 (2026-12-20)

- Reuse lazy per-exchange Siebly REST clients instead of instantiating new clients per request.
- Return HTTP 400 with descriptive JSON errors for invalid `exchange`, `exchanges`, `symbol`, or `depth` query parameters, and HTTP 405 for unsupported HTTP methods.
- Deduplicate `exchanges` lists in `fetchAllExchangeDepths()` and `/api/compare`.
- Harden CLI argument parsing (`--port=`, `--host=`, `--version`, exit code 2 on unknown flags), add `realpathSync` entrypoint detection, and handle `SIGINT`/`SIGTERM` gracefully.
- Expand `npm run smoke` to 8 live mainnet and HTTP validation checks.
- Add `exports`, `prepublishOnly`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and expanded API and troubleshooting documentation.

## 0.1.0 (2026-12-20)

- Initial release: Chart.js v4 cumulative L2 depth curve, live Hyperliquid mid-price SSE stream, and 10-exchange spread comparison dashboard.
