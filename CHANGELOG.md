# Changelog

## 0.1.1 (2026-12-20)

- Reuse lazy per-exchange Siebly REST clients instead of instantiating new clients per request.
- Return HTTP 400 with descriptive JSON errors for invalid `exchange`, `exchanges`, `symbol`, or `depth` query parameters, and HTTP 405 for unsupported HTTP methods.
- Deduplicate `exchanges` lists in `fetchAllExchangeDepths()` and `/api/compare`.
- Harden CLI argument parsing (`--port=`, `--host=`, `--version`, exit code 2 on unknown flags), add `realpathSync` entrypoint detection, and handle `SIGINT`/`SIGTERM` gracefully.
- Expand `npm run smoke` to 8 live mainnet and HTTP validation checks.
- Add `exports`, `prepublishOnly`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and expanded API and troubleshooting documentation.

## 0.1.0 (2026-12-20)

- Initial release: Chart.js v4 cumulative L2 depth curve, live Hyperliquid mid-price SSE stream, and 10-exchange spread comparison dashboard.
