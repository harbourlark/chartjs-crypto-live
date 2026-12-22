import { startServer } from './server.js';
import {
  buildChartJsImbalanceDataset,
  buildChartJsSpreadDataset,
  computeOrderBookImbalance,
  rankHyperliquidFundingExtremes,
  summariseCrossExchangeSpread,
} from './analytics.js';
import { fetchHyperliquidFundingSnapshots, fetchOrderBooksForExchanges } from './exchanges.js';
import type { ChartJsData } from './analytics.js';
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
      `[PASS 1/12] /api/health -> ok=true, version=${healthRes.data.version}, exchanges=${healthRes.data.exchanges.length}`,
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
      `[PASS 2/12] /api/depth (hyperliquid BTC) -> mid=${hlRes.data.midPrice?.toFixed(2)}, spread=${hlRes.data.spreadBps?.toFixed(2)} bps, levels=${hlRes.data.bidCurve.length}/${hlRes.data.askCurve.length}`,
    );

    // 3. 10-exchange concurrent spread & liquidity comparison
    const compareRes = await getJson<ComparisonSummary>(`${baseUrl}/api/compare?symbol=BTC`);
    const okCount = compareRes.data.exchanges.filter((e) => e.status === 'ok').length;
    console.log(`[PASS 3/12] /api/compare (BTC) -> ${okCount}/${compareRes.data.exchanges.length} exchanges ok`);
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
      `[PASS 4/12] /api/stream (Hyperliquid WS SSE) -> depth mid=${liveDepth.midPrice?.toFixed(2)}, markPx=${liveCtx.markPx}, funding=${(liveCtx.funding * 100).toFixed(4)}%`,
    );

    // 5. Validation: unknown exchange -> 400
    const badExchange = await getJson<{ error: string }>(`${baseUrl}/api/depth?exchange=unknown&symbol=BTC`);
    if (badExchange.status !== 400 || !badExchange.data.error) {
      throw new Error(`Expected 400 for unknown exchange, got ${badExchange.status}`);
    }
    console.log(`[PASS 5/12] /api/depth unknown exchange -> HTTP 400`);

    // 6. Validation: invalid symbol -> 400
    const badSymbol = await getJson<{ error: string }>(`${baseUrl}/api/depth?exchange=hyperliquid&symbol=!!!`);
    if (badSymbol.status !== 400 || !badSymbol.data.error) {
      throw new Error(`Expected 400 for invalid symbol, got ${badSymbol.status}`);
    }
    console.log(`[PASS 6/12] /api/depth invalid symbol -> HTTP 400`);

    // 7. Validation: unknown exchange in /api/compare -> 400
    const badCompare = await getJson<{ error: string }>(
      `${baseUrl}/api/compare?symbol=BTC&exchanges=hyperliquid,bogus`,
    );
    if (badCompare.status !== 400 || !badCompare.data.error) {
      throw new Error(`Expected 400 for unknown compare exchange, got ${badCompare.status}`);
    }
    console.log(`[PASS 7/12] /api/compare unknown exchange -> HTTP 400`);

    // 8. Validation: method not allowed (405) & not found (404)
    const postRes = await fetch(`${baseUrl}/api/health`, { method: 'POST' });
    const notFoundRes = await fetch(`${baseUrl}/api/nope`);
    if (postRes.status !== 405 || notFoundRes.status !== 404) {
      throw new Error(`Expected 405 and 404, got ${postRes.status} and ${notFoundRes.status}`);
    }
    console.log(`[PASS 8/12] POST /api/health -> HTTP 405, /api/nope -> HTTP 404`);

    // 9. Analytics: order book imbalance endpoint + Chart.js dataset
    const imbalanceRes = await getJson<{
      status: string;
      imbalance: number;
      spreadBps: number;
      weightedMid: number;
      chartData: ChartJsData;
    }>(`${baseUrl}/api/analytics/imbalance?exchange=hyperliquid&symbol=BTC&levels=10`);
    const imb = imbalanceRes.data;
    if (
      imbalanceRes.status !== 200 ||
      imb.status !== 'ok' ||
      !Number.isFinite(imb.imbalance) ||
      Math.abs(imb.imbalance) > 1 ||
      imb.chartData?.labels?.length !== 2 ||
      imb.chartData.datasets[0]?.data.length !== 2
    ) {
      throw new Error(`Imbalance analytics failed: ${JSON.stringify(imbalanceRes)}`);
    }
    console.log(
      `[PASS 9/12] /api/analytics/imbalance (hyperliquid BTC, 10 levels) -> imbalance=${imb.imbalance.toFixed(3)}, spread=${imb.spreadBps?.toFixed(2)} bps, weightedMid=${imb.weightedMid?.toFixed(2)}, chartData labels=${imb.chartData.labels.length}`,
    );

    // 10. Analytics: cross-exchange spread endpoint across all 10 exchanges
    const spreadRes = await getJson<{
      venueCount: number;
      venues: { exchange: string }[];
      tightestVenue: { exchange: string; spreadBps: number } | null;
      widestVenue: { exchange: string; spreadBps: number } | null;
      midDispersionBps: number | null;
      totalLiquidity10BpsUsd: { total: number };
      errors: { exchange: string; error: string }[];
      chartData: ChartJsData;
    }>(`${baseUrl}/api/analytics/spread?symbol=BTC`);
    const spread = spreadRes.data;
    if (
      spreadRes.status !== 200 ||
      spread.venueCount < 8 ||
      !spread.tightestVenue ||
      !spread.widestVenue ||
      spread.chartData?.labels?.length !== spread.venueCount
    ) {
      throw new Error(`Spread analytics failed: ${JSON.stringify(spreadRes)}`);
    }
    console.log(
      `[PASS 10/12] /api/analytics/spread (BTC) -> ${spread.venueCount}/10 venues, tightest=${spread.tightestVenue.exchange} (${spread.tightestVenue.spreadBps} bps), widest=${spread.widestVenue.exchange} (${spread.widestVenue.spreadBps} bps), mid dispersion=${spread.midDispersionBps} bps, +-10bp liquidity=${Math.round(spread.totalLiquidity10BpsUsd.total).toLocaleString('en-US')}`,
    );
    for (const e of spread.errors) console.log(`  - ${e.exchange.padEnd(12)} ERROR: ${e.error}`);

    // 11. Analytics: live Hyperliquid funding extremes on mainnet
    const fundingRes = await getJson<{
      testnet: boolean;
      marketCount: number;
      topPositive: { coin: string; annualisedPct: number }[];
      topNegative: { coin: string; annualisedPct: number }[];
      chartData: ChartJsData;
    }>(`${baseUrl}/api/analytics/hyperliquid/funding-extremes?limit=5`);
    const funding = fundingRes.data;
    if (
      fundingRes.status !== 200 ||
      funding.testnet !== false ||
      funding.marketCount < 50 ||
      funding.topPositive.length === 0 ||
      funding.topPositive.length > 5 ||
      funding.chartData?.labels?.length !== funding.topPositive.length + funding.topNegative.length
    ) {
      throw new Error(`Funding extremes failed: ${JSON.stringify(fundingRes)}`);
    }
    console.log(
      `[PASS 11/12] /api/analytics/hyperliquid/funding-extremes (mainnet, limit=5) -> ${funding.marketCount} markets, top positive: ${funding.topPositive.map((r) => `${r.coin} ${r.annualisedPct}%`).join(', ')}; top negative: ${funding.topNegative.map((r) => `${r.coin} ${r.annualisedPct}%`).join(', ') || 'none'}`,
    );

    // 12. Analytics validation (HTTP 400) and library-level pure helpers
    const badRequests = [
      '/api/analytics/imbalance?exchange=bogus&symbol=BTC',
      '/api/analytics/imbalance?exchange=okx&symbol=BTC&levels=0',
      '/api/analytics/imbalance?exchange=okx&symbol=BTC&bpsBand=-5',
      '/api/analytics/spread?symbol=BTC&exchanges=hyperliquid,nope',
      '/api/analytics/hyperliquid/funding-extremes?limit=abc',
      '/api/analytics/hyperliquid/funding-extremes?limit=500',
    ];
    for (const path of badRequests) {
      const bad = await getJson<{ error: string }>(`${baseUrl}${path}`);
      if (bad.status !== 400 || !bad.data.error) {
        throw new Error(`Expected 400 for ${path}, got ${bad.status}`);
      }
    }

    const bookResults = await fetchOrderBooksForExchanges('ETH', ['hyperliquid', 'binance', 'coinbase']);
    const books = bookResults.flatMap((r) => (r.book ? [r.book] : []));
    const libImbalance = computeOrderBookImbalance(books[0], { levels: 5, bpsBand: 25 });
    const libSpread = summariseCrossExchangeSpread(books);
    const libFunding = rankHyperliquidFundingExtremes(await fetchHyperliquidFundingSnapshots(false), 3);
    if (
      libImbalance.status !== 'ok' ||
      buildChartJsImbalanceDataset(libImbalance).datasets.length !== 1 ||
      libSpread.venueCount !== books.length ||
      buildChartJsSpreadDataset(books).labels.length !== books.length ||
      libFunding.topPositive.length === 0
    ) {
      throw new Error('Library-level analytics helpers failed');
    }
    console.log(
      `[PASS 12/12] analytics validation -> ${badRequests.length}/${badRequests.length} bad requests HTTP 400; library helpers ok (ETH ${libSpread.venueCount} venues, HL funding top ${libFunding.topPositive.map((r) => r.coin).join('/')})`,
    );
  } finally {
    await running.close();
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
