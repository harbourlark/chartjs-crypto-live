#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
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
  isExchangeId,
  normaliseBaseAsset,
} from './exchanges.js';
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

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'error' in err) {
    const inner = (err as { error?: unknown }).error;
    if (inner instanceof Error) return inner.message;
  }
  return String(err);
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function parseCliArgs(argv: string[]): ServerOptions {
  let port = Number.parseInt(process.env.PORT ?? '3085', 10) || 3085;
  let host = process.env.HOST ?? '127.0.0.1';
  let testnet = process.env.HYPERLIQUID_TESTNET === 'true';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      port = Number.parseInt(argv[++i], 10) || port;
    } else if (arg === '--host' && argv[i + 1]) {
      host = argv[++i];
    } else if (arg === '--testnet') {
      testnet = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: chartjs-crypto-live [options]

Start a local real-time Chart.js v4 crypto order book depth, mid-price stream,
and 10-exchange spread comparison dashboard. No API keys required.

Options:
  --port <n>    HTTP port to listen on (default: 3085, or PORT env)
  --host <ip>   Bind host (default: 127.0.0.1, or HOST env)
  --testnet     Connect Hyperliquid streams and REST calls to testnet
  -h, --help    Show this help message
`);
      process.exit(0);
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
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlContent);
        return;
      }

      if (reqUrl.pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          testnet: options.testnet,
          exchanges: ALL_EXCHANGES,
        });
        return;
      }

      if (reqUrl.pathname === '/api/depth') {
        const rawExchange = (reqUrl.searchParams.get('exchange') ?? 'hyperliquid').toLowerCase();
        const exchange: ExchangeId = isExchangeId(rawExchange) ? rawExchange : 'hyperliquid';
        const symbol = normaliseBaseAsset(reqUrl.searchParams.get('symbol'));
        const book = await fetchExchangeOrderBook(exchange, symbol, 50, options.testnet);
        const snapshot = buildDepthSnapshot(book, 25);
        sendJson(res, 200, snapshot);
        return;
      }

      if (reqUrl.pathname === '/api/compare') {
        const symbol = normaliseBaseAsset(reqUrl.searchParams.get('symbol'));
        const rawExchanges = reqUrl.searchParams.get('exchanges');
        let exchanges: ExchangeId[] = [...ALL_EXCHANGES];

        if (rawExchanges && rawExchanges.trim().toLowerCase() !== 'all') {
          const picked = rawExchanges
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(isExchangeId);
          if (picked.length > 0) {
            exchanges = picked;
          }
        }

        const comparison = await fetchAllExchangeDepths(
          symbol,
          exchanges,
          50,
          options.testnet,
        );
        sendJson(res, 200, comparison);
        return;
      }

      if (reqUrl.pathname === '/api/stream') {
        const symbol = normaliseBaseAsset(reqUrl.searchParams.get('symbol'));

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

        const cleanup = () => {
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

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { error: formatErrorMessage(err) });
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

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const options = parseCliArgs(process.argv.slice(2));
  startServer(options)
    .then((running) => {
      const network = options.testnet ? 'testnet' : 'mainnet';
      console.log(
        `chartjs-crypto-live (${network}) listening on http://${running.host}:${running.port}`,
      );
    })
    .catch((err) => {
      console.error('Failed to start server:', formatErrorMessage(err));
      process.exit(1);
    });
}
