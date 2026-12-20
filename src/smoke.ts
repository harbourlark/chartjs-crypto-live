import http from 'node:http';
import { startServer } from './server.js';
import type { ComparisonSummary, DepthSnapshot } from './types.js';

function getJson<T>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if ((res.statusCode ?? 500) >= 400) {
            reject(new Error(`HTTP ${res.statusCode}: ${body}`));
            return;
          }
          try {
            resolve(JSON.parse(body) as T);
          } catch (err) {
            reject(err);
          }
        });
      })
      .on('error', reject);
  });
}

function waitForSseEvents(
  url: string,
  requiredEvents: readonly string[],
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const received: Record<string, unknown> = {};
    const timer = setTimeout(() => {
      req.destroy();
      reject(
        new Error(
          `Timed out waiting for SSE events. Received: ${Object.keys(received).join(', ') || 'none'}`,
        ),
      );
    }, timeoutMs);

    const req = http
      .get(url, (res) => {
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';

          for (const block of blocks) {
            let eventName = '';
            let dataLine = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event: ')) eventName = line.slice(7).trim();
              if (line.startsWith('data: ')) dataLine = line.slice(6).trim();
            }
            if (eventName && dataLine && requiredEvents.includes(eventName)) {
              received[eventName] = JSON.parse(dataLine);
              if (requiredEvents.every((name) => name in received)) {
                clearTimeout(timer);
                req.destroy();
                resolve(received);
              }
            }
          }
        });
        res.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      })
      .on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function main(): Promise<void> {
  const running = await startServer({ port: 0, host: '127.0.0.1', testnet: false });
  const baseUrl = `http://127.0.0.1:${running.port}`;

  try {
    const health = await getJson<{ ok: boolean; exchanges: string[] }>(`${baseUrl}/api/health`);
    if (!health.ok || health.exchanges.length !== 10) {
      throw new Error(`Unexpected health response: ${JSON.stringify(health)}`);
    }
    console.log(`[PASS] /api/health -> ${health.exchanges.length} exchanges configured`);

    const hlDepth = await getJson<DepthSnapshot>(`${baseUrl}/api/depth?exchange=hyperliquid&symbol=BTC`);
    if (hlDepth.status !== 'ok' || hlDepth.bidCurve.length === 0 || hlDepth.askCurve.length === 0) {
      throw new Error(`Hyperliquid depth failed: ${JSON.stringify(hlDepth)}`);
    }
    console.log(
      `[PASS] /api/depth (hyperliquid BTC) -> mid=${hlDepth.midPrice?.toFixed(2)}, spread=${hlDepth.spreadBps?.toFixed(2)} bps, levels=${hlDepth.bidCurve.length}/${hlDepth.askCurve.length}`,
    );

    const compare = await getJson<ComparisonSummary>(`${baseUrl}/api/compare?symbol=BTC`);
    const okCount = compare.exchanges.filter((e) => e.status === 'ok').length;
    console.log(`[PASS] /api/compare (BTC) -> ${okCount}/${compare.exchanges.length} exchanges ok`);
    for (const row of compare.exchanges) {
      if (row.status === 'ok') {
        console.log(
          `  - ${row.exchange.padEnd(12)} ${row.market.padEnd(10)} mid=${row.midPrice?.toFixed(2).padStart(10)} spread=${row.spreadBps?.toFixed(2).padStart(6)} bps  +-10bp=$${Math.round((row.depth10BpsUsd?.bids ?? 0) + (row.depth10BpsUsd?.asks ?? 0)).toLocaleString('en-US')}`,
        );
      } else {
        console.log(`  - ${row.exchange.padEnd(12)} ERROR: ${row.error}`);
      }
    }
    if (okCount < 8) {
      throw new Error(`Expected at least 8/10 exchanges to succeed, got ${okCount}`);
    }

    const sse = await waitForSseEvents(`${baseUrl}/api/stream?symbol=BTC`, ['depth', 'ctx']);
    const liveDepth = sse.depth as DepthSnapshot;
    const liveCtx = sse.ctx as { markPx: number; funding: number };
    console.log(
      `[PASS] /api/stream (Hyperliquid WS SSE) -> depth mid=${liveDepth.midPrice?.toFixed(2)}, markPx=${liveCtx.markPx}, funding=${(liveCtx.funding * 100).toFixed(4)}%`,
    );
  } finally {
    await running.close();
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
