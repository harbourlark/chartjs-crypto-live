# Security Policy

## Scope

`chartjs-crypto-live` only queries public market data endpoints across the 10 supported exchanges and does not require, store, or transmit API keys or private keys.

## Authenticated extensions

If you fork or extend this project to add authenticated endpoints or order execution:

1. Always configure strict IP whitelists on exchange API keys.
2. Grant only the minimum permissions needed for your use case (for example read-only for balances and positions).
3. On Hyperliquid, use a dedicated API/agent wallet with scoped permissions rather than your main wallet key.
4. Keep credentials in environment variables or a secrets manager, never committed to source control.

## Reporting a vulnerability

Please open a private security advisory on GitHub or report the issue at https://github.com/harbourlark/chartjs-crypto-live/security/advisories/new rather than posting exploit details in a public issue.
