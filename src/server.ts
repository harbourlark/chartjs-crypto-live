#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import {
  WebsocketClient,
  type DefaultLogger,
  type WebsocketMessageEvent,
} from '@siebly/hyperliquid-api';
import { buildDepthSnapshot } from './depth.js';
import {
  fetchAllExchangeDepths,
  fetchExchangeOrderBook,
  fetchHyperliquidFundingSnapshots,
  fetchOrderBooksForExchanges,
  isExchangeId,
  tryNormaliseBaseAsset,
} from './exchanges.js';
import {
  buildChartJsFundingDataset,
  buildChartJsImbalanceDataset,
  buildChartJsSpreadDataset,
  computeOrderBookImbalance,
  rankHyperliquidFundingExtremes,
  summariseCrossExchangeSpread,
} from './analytics.js';
import { ALL_EXCHANGES, type ExchangeId } from './types.js';

export interface ServerOptions {
  port: number;
  host: string;
  testnet: boolean;
}

export interface RunningServer {
  server: http.Server;
  port: number;
  host: string;
  close: () => Promise<void>;
}

const silentLogger: DefaultLogger = {
  trace: () => {},
  info: () => {},
  error: (...params: unknown[]) => {
    console.error(...params);
  },
};

function readPackageVersion(): string {
  try {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const pkgRaw = readFileSync(path.resolve(__dirname, '../package.json'), 'utf8');
    const parsed = JSON.parse(pkgRaw) as { version?: string };
    return parsed.version ?? '0.2.0';
  } catch {
    return '0.2.0';
  }
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'error' in err) {
    const inner = (err as { error?: unknown }).error;
    if (inner instanceof Error) return inner.message;
  }
  return String(err);
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function parsePortValue(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${label}: "${raw}" (expected an integer between 0 and 65535)`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid ${label}: "${raw}" (expected an integer between 0 and 65535)`);
  }
  return parsed;
}

function parseSymbolParam(raw: string | null): { ok: true; symbol: string } | { ok: false; error: string } {
  if (raw === null) return { ok: true, symbol: 'BTC' };
  const cleaned = tryNormaliseBaseAsset(raw);
  if (!cleaned) {
    return { ok: false, error: `Invalid symbol parameter: "${raw}"` };
  }
  return { ok: true, symbol: cleaned };
}

function parseDepthParam(raw: string | null): { ok: true; depth: number } | { ok: false; error: string } {
  if (raw === null) return { ok: true, depth: 50 };
  if (!/^\d+$/.test(raw.trim())) {
    return { ok: false, error: `Invalid depth parameter: "${raw}" (expected an integer between 1 and 500)` };
  }
  const depth = Number.parseInt(raw.trim(), 10);
  if (depth < 1 || depth > 500) {
    return { ok: false, error: `Invalid depth parameter: "${raw}" (expected an integer between 1 and 500)` };
  }
  return { ok: true, depth };
}

function parseBoundedIntParam(
  raw: string | null,
  name: string,
  fallback: number,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null) return { ok: true, value: fallback };
  const message = `Invalid ${name} parameter: "${raw}" (expected an integer between ${min} and ${max})`;
  if (!/^\d+$/.test(raw.trim())) return { ok: false, error: message };
  const value = Number.parseInt(raw.trim(), 10);
  if (value < min || value > max) return { ok: false, error: message };
  return { ok: true, value };
}

function parsePositiveNumberParam(
  raw: string | null,
  name: string,
  max: number,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === null) return { ok: true, value: undefined };
  const message = `Invalid ${name} parameter: "${raw}" (expected a number greater than 0 and at most ${max})`;
  const value = Number(raw.trim());
  if (raw.trim() === '' || !Number.isFinite(value) || value <= 0 || value > max) {
    return { ok: false, error: message };
  }
  return { ok: true, value };
}

function parseExchangeListParam(
  raw: string | null,
): { ok: true; exchanges: ExchangeId[] } | { ok: false; error: string } {
  if (raw === null || raw.trim().toLowerCase() === 'all') {
    return { ok: true, exchanges: [...ALL_EXCHANGES] };
  }
  const tokens = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  if (tokens.length === 0) {
    return {
      ok: false,
      error: `exchanges parameter cannot be empty. Supported: ${ALL_EXCHANGES.join(', ')}`,
    };
  }
  const unknown = tokens.filter((t) => !isExchangeId(t));
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `Unknown exchange(s): ${unknown.join(', ')}. Supported: ${ALL_EXCHANGES.join(', ')}`,
    };
  }
  return { ok: true, exchanges: Array.from(new Set(tokens as ExchangeId[])) };
}

function parseCliArgs(argv: string[]): ServerOptions {
  let port = process.env.PORT ? parsePortValue(process.env.PORT, 'PORT') : 3085;
  let host = process.env.HOST ?? '127.0.0.1';
  let testnet = process.env.HYPERLIQUID_TESTNET === 'true';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --port');
      port = parsePortValue(next, '--port');
    } else if (arg.startsWith('--port=')) {
      port = parsePortValue(arg.slice('--port='.length), '--port');
    } else if (arg === '--host') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --host');
      host = next;
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
      if (!host) throw new Error('Missing value for --host');
    } else if (arg === '--testnet') {
      testnet = true;
    } else if (arg === '--version' || arg === '-v') {
      console.log(readPackageVersion());
      process.exit(0);
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: chartjs-crypto-live [options]

Start a local real-time Chart.js v4 crypto order book depth, mid-price stream,
and 10-exchange spread comparison dashboard. No API keys required.

Options:
  -p, --port <n>    HTTP port to listen on (default: 3085, or PORT env)
  --host <ip>       Bind host (default: 127.0.0.1, or HOST env)
  --testnet         Connect Hyperliquid streams and REST calls to testnet
  -v, --version     Show package version
  -h, --help        Show this help message
`);
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
    }
  }

  return { port, host, testnet };
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const publicHtmlPath = path.resolve(__dirname, '../public/index.html');
  const htmlContent = await fs.readFile(publicHtmlPath, 'utf8');

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(
          res,
          405,
          { error: `Method ${req.method ?? 'UNKNOWN'} not allowed. Use GET.` },
          { Allow: 'GET, HEAD' },
        );
        return;
      }

      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (req.method === 'HEAD') {
          res.end();
        } else {
          res.end(htmlContent);
        }
        return;
      }

      if (reqUrl.pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          version: readPackageVersion(),
          testnet: options.testnet,
          exchanges: ALL_EXCHANGES,
        });
        return;
      }

      if (reqUrl.pathname === '/api/depth') {
        const rawExchange = reqUrl.searchParams.get('exchange');
        let exchange: ExchangeId = 'hyperliquid';
        if (rawExchange !== null) {
          const lowered = rawExchange.trim().toLowerCase();
          if (!isExchangeId(lowered)) {
            sendJson(res, 400, {
              error: `Unknown exchange "${rawExchange}". Supported: ${ALL_EXCHANGES.join(', ')}`,
            });
            return;
          }
          exchange = lowered;
        }

        const symResult = parseSymbolParam(reqUrl.searchParams.get('symbol'));
        if (!symResult.ok) {
          sendJson(res, 400, { error: symResult.error });
          return;
        }

        const depthResult = parseDepthParam(reqUrl.searchParams.get('depth'));
        if (!depthResult.ok) {
          sendJson(res, 400, { error: depthResult.error });
          return;
        }

        const book = await fetchExchangeOrderBook(
          exchange,
          symResult.symbol,
          depthResult.depth,
          options.testnet,
        );
        const snapshot = buildDepthSnapshot(book, 25);
        sendJson(res, 200, snapshot);
        return;
      }

      if (reqUrl.pathname === '/api/compare') {
        const symResult = parseSymbolParam(reqUrl.searchParams.get('symbol'));
        if (!symResult.ok) {
          sendJson(res, 400, { error: symResult.error });
          return;
        }

        const depthResult = parseDepthParam(reqUrl.searchParams.get('depth'));
        if (!depthResult.ok) {
          sendJson(res, 400, { error: depthResult.error });
          return;
        }

        const rawExchanges = reqUrl.searchParams.get('exchanges');
        let exchanges: ExchangeId[] = [...ALL_EXCHANGES];

        if (rawExchanges !== null && rawExchanges.trim().toLowerCase() !== 'all') {
          const tokens = rawExchanges
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter((s) => s.length > 0);
          if (tokens.length === 0) {
            sendJson(res, 400, {
              error: `exchanges parameter cannot be empty. Supported: ${ALL_EXCHANGES.join(', ')}`,
            });
            return;
          }
          const unknown = tokens.filter((t) => !isExchangeId(t));
          if (unknown.length > 0) {
            sendJson(res, 400, {
              error: `Unknown exchange(s): ${unknown.join(', ')}. Supported: ${ALL_EXCHANGES.join(', ')}`,
            });
            return;
          }
          exchanges = Array.from(new Set(tokens as ExchangeId[]));
        }

        const comparison = await fetchAllExchangeDepths(
          symResult.symbol,
          exchanges,
          depthResult.depth,
          options.testnet,
        );
        sendJson(res, 200, comparison);
        return;
      }

      if (reqUrl.pathname === '/api/stream') {
        const symResult = parseSymbolParam(reqUrl.searchParams.get('symbol'));
        if (!symResult.ok) {
          sendJson(res, 400, { error: symResult.error });
          return;
        }
        const symbol = symResult.symbol;

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        const writeEvent = (eventName: string, data: unknown) => {
          if (res.writableEnded) return;
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        writeEvent('ready', { symbol, testnet: options.testnet });

        const wsClient = new WebsocketClient(
          {
            testnet: options.testnet,
            connectionTimeout: 10_000,
            pongTimeout: 5_000,
          },
          silentLogger,
        );

        wsClient.on('message', (event: WebsocketMessageEvent) => {
          if (event.channel === 'l2Book') {
            const [rawBids, rawAsks] = event.data.levels;
            const snapshot = buildDepthSnapshot(
              {
                exchange: 'hyperliquid',
                market: `${event.data.coin}-PERP`,
                symbol: event.data.coin,
                bids: rawBids.map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
                asks: rawAsks.map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
                latencyMs: 0,
                timestampMs: event.data.time,
              },
              20,
            );
            writeEvent('depth', snapshot);
          } else if (event.channel === 'activeAssetCtx') {
            const { ctx } = event.data;
            writeEvent('ctx', {
              coin: event.data.coin,
              markPx: Number(ctx.markPx),
              midPx: ctx.midPx ? Number(ctx.midPx) : null,
              funding: Number(ctx.funding),
              openInterest: Number(ctx.openInterest),
              dayNtlVlm: Number(ctx.dayNtlVlm),
              timestampMs: Date.now(),
            });
          }
        });

        wsClient.on('exception', (err: unknown) => {
          writeEvent('error', { message: formatErrorMessage(err) });
        });

        const keepAlive = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 20_000);

        let cleanedUp = false;
        const cleanup = () => {
          if (cleanedUp) return;
          cleanedUp = true;
          clearInterval(keepAlive);
          wsClient.closeAll();
        };

        req.on('close', cleanup);
        res.on('close', cleanup);

        try {
          await wsClient.subscribe([
            { type: 'l2Book', coin: symbol, fast: true },
            { type: 'activeAssetCtx', coin: symbol },
          ]);
        } catch (err) {
          writeEvent('error', { message: formatErrorMessage(err) });
          cleanup();
          if (!res.writableEnded) res.end();
        }
        return;
      }

      if (reqUrl.pathname === '/api/analytics/imbalance') {
        const rawExchange = reqUrl.searchParams.get('exchange');
        let exchange: ExchangeId = 'hyperliquid';
        if (rawExchange !== null) {
          const lowered = rawExchange.trim().toLowerCase();
          if (!isExchangeId(lowered)) {
            sendJson(res, 400, {
              error: `Unknown exchange "${rawExchange}". Supported: ${ALL_EXCHANGES.join(', ')}`,
            });
            return;
          }
          exchange = lowered;
        }

        const symResult = parseSymbolParam(reqUrl.searchParams.get('symbol'));
        if (!symResult.ok) {
          sendJson(res, 400, { error: symResult.error });
          return;
        }

        const levelsResult = parseBoundedIntParam(reqUrl.searchParams.get('levels'), 'levels', 10, 1, 500);
        if (!levelsResult.ok) {
          sendJson(res, 400, { error: levelsResult.error });
          return;
        }

        const bandResult = parsePositiveNumberParam(reqUrl.searchParams.get('bpsBand'), 'bpsBand', 1000);
        if (!bandResult.ok) {
          sendJson(res, 400, { error: bandResult.error });
          return;
        }

        const book = await fetchExchangeOrderBook(
          exchange,
          symResult.symbol,
          Math.max(levelsResult.value, 50),
          options.testnet,
        );
        const imbalance = computeOrderBookImbalance(book, {
          levels: levelsResult.value,
          bpsBand: bandResult.value,
        });
        if (imbalance.status === 'empty') {
          sendJson(res, 502, { error: `Empty order book returned for ${symResult.symbol} on ${exchange}` });
          return;
        }
        sendJson(res, 200, {
          ...imbalance,
          chartData: buildChartJsImbalanceDataset(imbalance),
        });
        return;
      }

      if (reqUrl.pathname === '/api/analytics/spread') {
        const symResult = parseSymbolParam(reqUrl.searchParams.get('symbol'));
        if (!symResult.ok) {
          sendJson(res, 400, { error: symResult.error });
          return;
        }

        const exchangesResult = parseExchangeListParam(reqUrl.searchParams.get('exchanges'));
        if (!exchangesResult.ok) {
          sendJson(res, 400, { error: exchangesResult.error });
          return;
        }

        const results = await fetchOrderBooksForExchanges(
          symResult.symbol,
          exchangesResult.exchanges,
          50,
          options.testnet,
        );
        const books = results.flatMap((r) => (r.book ? [r.book] : []));
        const errors = results
          .filter((r) => !r.book)
          .map((r) => ({ exchange: r.exchange, error: r.error ?? 'Unknown error' }));
        const summary = summariseCrossExchangeSpread(books);
        sendJson(res, 200, {
          ...summary,
          errors,
          chartData: buildChartJsSpreadDataset(summary),
        });
        return;
      }

      if (reqUrl.pathname === '/api/analytics/hyperliquid/funding-extremes') {
        const limitResult = parseBoundedIntParam(reqUrl.searchParams.get('limit'), 'limit', 10, 1, 50);
        if (!limitResult.ok) {
          sendJson(res, 400, { error: limitResult.error });
          return;
        }

        const snapshots = await fetchHyperliquidFundingSnapshots(options.testnet);
        const funding = rankHyperliquidFundingExtremes(snapshots, limitResult.value);
        sendJson(res, 200, {
          testnet: options.testnet,
          timestampMs: Date.now(),
          ...funding,
          chartData: buildChartJsFundingDataset(funding),
        });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });

    } catch (err) {
      sendJson(res, 502, { error: formatErrorMessage(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;

  return {
    server,
    port: addr.port,
    host: addr.address,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  let options: ServerOptions;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(formatErrorMessage(err));
    process.exit(2);
  }

  startServer(options)
    .then((running) => {
      const network = options.testnet ? 'testnet' : 'mainnet';
      console.log(
        `chartjs-crypto-live (${network}) listening on http://${running.host}:${running.port}`,
      );
      const shutdown = () => {
        running.close().finally(() => process.exit(0));
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start server:', formatErrorMessage(err));
      process.exit(1);
    });
}
