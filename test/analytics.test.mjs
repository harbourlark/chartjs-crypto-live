import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOrderBookImbalance,
  summariseCrossExchangeSpread,
  rankHyperliquidFundingExtremes,
  buildChartJsSpreadDataset,
  buildChartJsImbalanceDataset,
  buildChartJsFundingDataset,
} from '../dist/analytics.js';
import * as root from '../dist/index.js';
import * as analyticsSubpath from '../dist/analytics.js';

function book(exchange, bids, asks, symbol = 'BTC') {
  return {
    exchange,
    market: exchange + '-' + symbol,
    symbol,
    bids: bids.map(([price, size]) => ({ price, size })),
    asks: asks.map(([price, size]) => ({ price, size })),
    latencyMs: 0,
    timestampMs: 1_700_000_000_000,
  };
}

const hlBook = book(
  'hyperliquid',
  [
    [99.9, 2],
    [99.8, 3],
    [99.0, 10],
  ],
  [
    [100.1, 1],
    [100.2, 1],
    [101.0, 10],
  ],
);

test('computeOrderBookImbalance computes notional, ratio, weighted mid, and spread', () => {
  const result = computeOrderBookImbalance(hlBook, { levels: 2 });
  assert.equal(result.status, 'ok');
  assert.equal(result.bestBid, 99.9);
  assert.equal(result.bestAsk, 100.1);
  assert.equal(result.midPrice, 100);
  assert.ok(Math.abs(result.spreadBps - 20) < 1e-6);
  // weighted mid = (99.9 * 1 + 100.1 * 2) / 3
  assert.ok(Math.abs(result.weightedMid - 100.03333333) < 1e-6);
  const bidNotional = 99.9 * 2 + 99.8 * 3;
  const askNotional = 100.1 * 1 + 100.2 * 1;
  assert.ok(Math.abs(result.bidNotionalUsd - bidNotional) < 0.01);
  assert.ok(Math.abs(result.askNotionalUsd - askNotional) < 0.01);
  const expected = (bidNotional - askNotional) / (bidNotional + askNotional);
  assert.ok(Math.abs(result.imbalance - expected) < 1e-6);
  assert.ok(result.imbalance > 0 && result.imbalance <= 1);
});

test('computeOrderBookImbalance respects top-N and bps band, and sorts unsorted levels', () => {
  const topOne = computeOrderBookImbalance(hlBook, { levels: 1 });
  assert.equal(topOne.bidNotionalUsd, Math.round(99.9 * 2 * 100) / 100);
  assert.equal(topOne.askNotionalUsd, Math.round(100.1 * 1 * 100) / 100);

  // 30 bps band around mid 100 keeps 99.8/99.9 and 100.1/100.2 but not 99.0/101.0
  const band = computeOrderBookImbalance(hlBook, { levels: 50, bpsBand: 30 });
  assert.equal(band.bpsBand, 30);
  assert.ok(Math.abs(band.bidNotionalUsd - (99.9 * 2 + 99.8 * 3)) < 0.01);
  assert.ok(Math.abs(band.askNotionalUsd - (100.1 + 100.2)) < 0.01);

  const unsorted = book('binance', [[99.0, 10], [99.9, 2], [99.8, 3]], [[101.0, 10], [100.2, 1], [100.1, 1]]);
  const sortedResult = computeOrderBookImbalance(unsorted, { levels: 2 });
  assert.equal(sortedResult.bestBid, 99.9);
  assert.equal(sortedResult.bestAsk, 100.1);
  assert.equal(sortedResult.imbalance, computeOrderBookImbalance(hlBook, { levels: 2 }).imbalance);
});

test('computeOrderBookImbalance handles empty and one-sided books without throwing', () => {
  const empty = computeOrderBookImbalance(book('okx', [], []));
  assert.equal(empty.status, 'empty');
  assert.equal(empty.imbalance, 0);
  assert.equal(empty.midPrice, null);
  assert.equal(empty.weightedMid, null);
  assert.equal(empty.spreadBps, null);

  const oneSided = computeOrderBookImbalance(book('okx', [[100, 1]], []));
  assert.equal(oneSided.status, 'empty');
  assert.equal(oneSided.bestBid, 100);
  assert.equal(oneSided.bestAsk, null);

  // Invalid levels (zero size, NaN price) are ignored
  const invalid = computeOrderBookImbalance(
    book('okx', [[100, 0], [Number.NaN, 1]], [[101, 1]]),
  );
  assert.equal(invalid.status, 'empty');
});

test('summariseCrossExchangeSpread finds tightest/widest venue, best bid/ask, dispersion, and liquidity', () => {
  const a = book('hyperliquid', [[99.99, 1]], [[100.01, 1]]); // spread 2 bps, mid 100
  const b = book('binance', [[100.04, 2]], [[100.08, 2]]); // mid 100.06
  const c = book('kraken', [[99.9, 1]], [[100.3, 1]]); // wide spread
  const summary = summariseCrossExchangeSpread([a, b, c]);

  assert.equal(summary.venueCount, 3);
  assert.equal(summary.tightestVenue.exchange, 'hyperliquid');
  assert.equal(summary.widestVenue.exchange, 'kraken');
  assert.deepEqual(summary.bestBid, { exchange: 'binance', price: 100.04 });
  assert.deepEqual(summary.bestAsk, { exchange: 'hyperliquid', price: 100.01 });
  assert.ok(summary.crossVenueSpreadBps < 0, 'crossed best bid/ask gives a negative cross-venue spread');

  const minMid = 100;
  const maxMid = 100.1;
  assert.ok(Math.abs(summary.midDispersionBps - ((maxMid - minMid) / minMid) * 10_000) < 1e-3);

  const hl = summary.venues.find((v) => v.exchange === 'hyperliquid');
  assert.equal(hl.midOffsetBps, 0);
  const bn = summary.venues.find((v) => v.exchange === 'binance');
  assert.ok(Math.abs(bn.midOffsetBps - 6) < 1e-3);

  // Liquidity: hyperliquid both sides within 10 bps; binance both; kraken bid 99.9 is ~20 bps away, ask 100.3 ~20 bps
  const expectedBids = 99.99 * 1 + 100.04 * 2;
  const expectedAsks = 100.01 * 1 + 100.08 * 2;
  assert.ok(Math.abs(summary.totalLiquidity10BpsUsd.bids - expectedBids) < 0.01);
  assert.ok(Math.abs(summary.totalLiquidity10BpsUsd.asks - expectedAsks) < 0.01);
  assert.ok(
    Math.abs(summary.totalLiquidity10BpsUsd.total - (expectedBids + expectedAsks)) < 0.02,
  );
});

test('summariseCrossExchangeSpread skips empty books and handles no usable venues', () => {
  const summary = summariseCrossExchangeSpread([
    book('htx', [], []),
    book('gate', [[1, 1]], []),
  ]);
  assert.equal(summary.venueCount, 0);
  assert.equal(summary.tightestVenue, null);
  assert.equal(summary.widestVenue, null);
  assert.equal(summary.bestBid, null);
  assert.equal(summary.midDispersionBps, null);
  assert.deepEqual(summary.totalLiquidity10BpsUsd, { bids: 0, asks: 0, total: 0 });

  const none = summariseCrossExchangeSpread([]);
  assert.equal(none.symbol, null);
  assert.equal(none.venueCount, 0);
});

test('rankHyperliquidFundingExtremes ranks positive and negative funding with annualised rates', () => {
  const ctxs = [
    { coin: 'BTC', funding: '0.0000125', markPx: '100000', openInterest: '10' },
    { coin: 'HIGH', funding: '0.0001', markPx: '2', openInterest: '1000' },
    { coin: 'MID', funding: 0.00005 },
    { coin: 'LOW', funding: '-0.0002', markPx: '5', openInterest: '20' },
    { coin: 'NEG', funding: '-0.00001' },
    { coin: 'ZERO', funding: '0' },
    { coin: 'DEAD', funding: '0.01', isDelisted: true },
    { coin: 'BAD', funding: 'n/a' },
    { coin: 'NULL', funding: null },
  ];
  const result = rankHyperliquidFundingExtremes(ctxs, 2);
  assert.equal(result.marketCount, 6);
  assert.equal(result.limit, 2);
  assert.deepEqual(result.topPositive.map((r) => r.coin), ['HIGH', 'MID']);
  assert.deepEqual(result.topNegative.map((r) => r.coin), ['LOW', 'NEG']);

  const high = result.topPositive[0];
  assert.ok(Math.abs(high.fundingBps1h - 1) < 1e-9);
  assert.ok(Math.abs(high.fundingPct1h - 0.01) < 1e-9);
  // 0.0001 per hour * 8760 hours = 0.876 = 87.6%
  assert.ok(Math.abs(high.annualisedPct - 87.6) < 1e-6);
  assert.ok(Math.abs(high.annualisedBps - 8760) < 1e-6);
  assert.equal(high.openInterestUsd, 2000);

  const low = result.topNegative[0];
  assert.ok(low.annualisedPct < 0);
  assert.equal(low.openInterestUsd, 100);
  assert.equal(result.topPositive[1].markPx, null);
});

test('rankHyperliquidFundingExtremes handles empty input and clamps the limit', () => {
  const empty = rankHyperliquidFundingExtremes([]);
  assert.equal(empty.marketCount, 0);
  assert.deepEqual(empty.topPositive, []);
  assert.deepEqual(empty.topNegative, []);
  assert.equal(empty.limit, 10);

  const clamped = rankHyperliquidFundingExtremes([{ coin: 'BTC', funding: 0.1 }], 0);
  assert.equal(clamped.limit, 1);
  assert.equal(clamped.topPositive.length, 1);
});

test('buildChartJsSpreadDataset returns Chart.js v4 { labels, datasets } from a summary or books', () => {
  const books = [
    book('hyperliquid', [[99.99, 1]], [[100.01, 1]]),
    book('binance', [[100.04, 2]], [[100.08, 2]]),
  ];
  const summary = summariseCrossExchangeSpread(books);
  const fromSummary = buildChartJsSpreadDataset(summary);
  const fromBooks = buildChartJsSpreadDataset(books);
  assert.deepEqual(fromSummary, fromBooks);
  assert.deepEqual(fromSummary.labels, ['hyperliquid', 'binance']);
  assert.equal(fromSummary.datasets.length, 2);
  assert.deepEqual(
    fromSummary.datasets[0].data,
    summary.venues.map((v) => v.spreadBps),
  );
  assert.equal(fromSummary.datasets[0].data.length, fromSummary.labels.length);
  assert.equal(fromSummary.datasets[1].yAxisID, 'y1');
  // Must be JSON-serialisable for transport to the browser
  assert.deepEqual(JSON.parse(JSON.stringify(fromSummary)), fromSummary);

  const emptyChart = buildChartJsSpreadDataset([]);
  assert.deepEqual(emptyChart.labels, []);
  assert.deepEqual(emptyChart.datasets[0].data, []);
});

test('buildChartJsImbalanceDataset returns bid and ask notional bars', () => {
  const imbalance = computeOrderBookImbalance(hlBook, { levels: 2 });
  const chart = buildChartJsImbalanceDataset(imbalance);
  assert.deepEqual(chart.labels, ['Bid notional (USD)', 'Ask notional (USD)']);
  assert.equal(chart.datasets.length, 1);
  assert.deepEqual(chart.datasets[0].data, [imbalance.bidNotionalUsd, imbalance.askNotionalUsd]);
  assert.equal(chart.datasets[0].backgroundColor.length, 2);
  assert.match(chart.datasets[0].label, /hyperliquid BTC/);
});

test('buildChartJsFundingDataset orders negative extremes before positive ones', () => {
  const summary = rankHyperliquidFundingExtremes(
    [
      { coin: 'A', funding: 0.0003 },
      { coin: 'B', funding: 0.0001 },
      { coin: 'C', funding: -0.0001 },
      { coin: 'D', funding: -0.0004 },
    ],
    5,
  );
  const chart = buildChartJsFundingDataset(summary);
  assert.deepEqual(chart.labels, ['C', 'D', 'A', 'B']);
  assert.equal(chart.datasets[0].data.length, 4);
  assert.ok(chart.datasets[0].data[0] < 0 && chart.datasets[0].data[3] > 0);
});

test('analytics helpers are exported from the package root and the ./analytics subpath', () => {
  for (const name of [
    'computeOrderBookImbalance',
    'summariseCrossExchangeSpread',
    'rankHyperliquidFundingExtremes',
    'buildChartJsSpreadDataset',
    'buildChartJsImbalanceDataset',
    'fetchHyperliquidFundingSnapshots',
  ]) {
    assert.equal(typeof root[name], 'function', name + ' missing from root export');
  }
  assert.equal(typeof analyticsSubpath.computeOrderBookImbalance, 'function');
});
