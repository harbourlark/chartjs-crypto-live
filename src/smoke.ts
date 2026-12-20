import { startServer } from './server.js';
import type { ComparisonSummary, DepthSnapshot } from './types.js';

async function getJson<T>(url: string): Promise<{ status: number; data: T }> {
  const res = await fetch(url);
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function waitForSseEvents(
  url: string,
  requiredEvents: string[],
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const collected: Record<string, unknown> = {};

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok || !res.body) {
      throw new Error(`SSE ${url} returned HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        let eventName = 'message';
        let dataLine = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (dataLine) {
          try {
            collected[eventName] = JSON.parse(dataLine);
          } catch {
            collected[eventName] = dataLine;
          }
        }
      }

      if (requiredEvents.every((name) => name in collected)) {
        controller.abort();
        return collected;
      }
    }

    throw new Error(
      `SSE stream ended before receiving [${requiredEvents.join(', ')}]; got [${Object.keys(collected).join(', ')}]`,
    );
  } catch (err) {
    if (requiredEvents.every((name) => name in collected)) {
      return collected;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const running = await startServer({ port: 0, host: '127.0.0.1', testnet: false });
  const baseUrl = `http://${running.host}:${running.port}`;

  try {
    // 1. Health endpoint
    const healthRes = await getJson<{ ok: boolean; version: string; exchanges: string[] }>(
      `${baseUrl}/api/health`,
    );
    if (healthRes.status !== 200 || !healthRes.data.ok || healthRes.data.exchanges.length !== 10) {
      throw new Error(`Unexpected /api/health response: ${JSON.stringify(healthRes)}`);
    }
    console.log(
      `[PASS 1/8] /api/health -> ok=true, version=${healthRes.data.version}, exchanges=${healthRes.data.exchanges.length}`,
    );

    // 2. Single-venue Hyperliquid L2 depth
    const hlRes = await getJson<DepthSnapshot>(`${baseUrl}/api/depth?exchange=hyperliquid&symbol=BTC`);
    if (
      hlRes.status !== 200 ||
      hlRes.data.status !== 'ok' ||
      hlRes.data.bidCurve.length === 0 ||
      hlRes.data.askCurve.length === 0
    ) {
      throw new Error(`Hyperliquid depth failed: ${JSON.stringify(hlRes)}`);
    }
    console.log(
      `[PASS 2/8] /api/depth (hyperliquid BTC) -> mid=${hlRes.data.midPrice?.toFixed(2)}, spread=${hlRes.data.spreadBps?.toFixed(2)} bps, levels=${hlRes.data.bidCurve.length}/${hlRes.data.askCurve.length}`,
    );

    // 3. 10-exchange concurrent spread & liquidity comparison
    const compareRes = await getJson<ComparisonSummary>(`${baseUrl}/api/compare?symbol=BTC`);
    const okCount = compareRes.data.exchanges.filter((e) => e.status === 'ok').length;
    console.log(`[PASS 3/8] /api/compare (BTC) -> ${okCount}/${compareRes.data.exchanges.length} exchanges ok`);
    for (const row of compareRes.data.exchanges) {
      if (row.status === 'ok') {
        console.log(
          `  - ${row.exchange.padEnd(12)} ${row.market.padEnd(10)} mid=${row.midPrice?.toFixed(2).padStart(10)} spread=${row.spreadBps?.toFixed(2).padStart(6)} bps  +-10bp=$${Math.round((row.depth10BpsUsd?.bids ?? 0) + (row.depth10BpsUsd?.asks ?? 0)).toLocaleString('en-US')}`,
        );
      } else {
        console.log(`  - ${row.exchange.padEnd(12)} ERROR: ${row.error}`);
      }
    }
    if (compareRes.status !== 200 || okCount < 8) {
      throw new Error(`Expected at least 8/10 exchanges to succeed, got ${okCount}`);
    }

    // 4. Live Hyperliquid WebSocket -> SSE bridge
    const sse = await waitForSseEvents(`${baseUrl}/api/stream?symbol=BTC`, ['depth', 'ctx']);
    const liveDepth = sse.depth as DepthSnapshot;
    const liveCtx = sse.ctx as { markPx: number; funding: number };
    console.log(
      `[PASS 4/8] /api/stream (Hyperliquid WS SSE) -> depth mid=${liveDepth.midPrice?.toFixed(2)}, markPx=${liveCtx.markPx}, funding=${(liveCtx.funding * 100).toFixed(4)}%`,
    );

    // 5. Validation: unknown exchange -> 400
    const badExchange = await getJson<{ error: string }>(`${baseUrl}/api/depth?exchange=unknown&symbol=BTC`);
    if (badExchange.status !== 400 || !badExchange.data.error) {
      throw new Error(`Expected 400 for unknown exchange, got ${badExchange.status}`);
    }
    console.log(`[PASS 5/8] /api/depth unknown exchange -> HTTP 400`);

    // 6. Validation: invalid symbol -> 400
    const badSymbol = await getJson<{ error: string }>(`${baseUrl}/api/depth?exchange=hyperliquid&symbol=!!!`);
    if (badSymbol.status !== 400 || !badSymbol.data.error) {
      throw new Error(`Expected 400 for invalid symbol, got ${badSymbol.status}`);
    }
    console.log(`[PASS 6/8] /api/depth invalid symbol -> HTTP 400`);

    // 7. Validation: unknown exchange in /api/compare -> 400
    const badCompare = await getJson<{ error: string }>(
      `${baseUrl}/api/compare?symbol=BTC&exchanges=hyperliquid,bogus`,
    );
    if (badCompare.status !== 400 || !badCompare.data.error) {
      throw new Error(`Expected 400 for unknown compare exchange, got ${badCompare.status}`);
    }
    console.log(`[PASS 7/8] /api/compare unknown exchange -> HTTP 400`);

    // 8. Validation: method not allowed (405) & not found (404)
    const postRes = await fetch(`${baseUrl}/api/health`, { method: 'POST' });
    const notFoundRes = await fetch(`${baseUrl}/api/nope`);
    if (postRes.status !== 405 || notFoundRes.status !== 404) {
      throw new Error(`Expected 405 and 404, got ${postRes.status} and ${notFoundRes.status}`);
    }
    console.log(`[PASS 8/8] POST /api/health -> HTTP 405, /api/nope -> HTTP 404`);
  } finally {
    await running.close();
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
