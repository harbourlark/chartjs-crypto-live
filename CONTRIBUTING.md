# Contributing

Contributions and bug reports are welcome.

## Development setup

Requires Node.js 20 or newer.

```bash
npm install
npm run typecheck
npm run build
npm run smoke
```

## Guidelines

- Keep all exchange REST and WebSocket traffic routed through the typed Siebly exchange SDKs rather than raw `fetch` calls or hardcoded exchange URLs.
- Keep the frontend zero-bundler so `npm run build && npm start` works out of the box.
- Ensure `npm run typecheck`, `npm run build`, and `npm run smoke` pass cleanly before opening a pull request.
