import type {
  BookLevel,
  DepthCurvePoint,
  DepthSnapshot,
  NormalizedOrderBook,
} from './types.js';

function depthWithinBps(
  levels: readonly BookLevel[],
  midPrice: number,
  bps: number,
  side: 'bids' | 'asks',
): number {
  const limitPrice =
    side === 'bids'
      ? midPrice * (1 - bps / 10_000)
      : midPrice * (1 + bps / 10_000);

  let totalUsd = 0;
  for (const level of levels) {
    if (side === 'bids' && level.price < limitPrice) break;
    if (side === 'asks' && level.price > limitPrice) break;
    totalUsd += level.price * level.size;
  }
  return totalUsd;
}

function buildCurve(
  levels: readonly BookLevel[],
  maxLevels: number,
): DepthCurvePoint[] {
  const points: DepthCurvePoint[] = [];
  let cumulativeSize = 0;
  let cumulativeUsd = 0;

  for (const level of levels.slice(0, maxLevels)) {
    cumulativeSize += level.size;
    cumulativeUsd += level.price * level.size;
    points.push({
      price: level.price,
      cumulativeSize,
      cumulativeUsd,
    });
  }

  return points;
}

export function buildDepthSnapshot(
  book: NormalizedOrderBook,
  maxLevels = 25,
): DepthSnapshot {
  const bids = [...book.bids]
    .filter((l) => Number.isFinite(l.price) && Number.isFinite(l.size) && l.price > 0 && l.size > 0)
    .sort((a, b) => b.price - a.price);

  const asks = [...book.asks]
    .filter((l) => Number.isFinite(l.price) && Number.isFinite(l.size) && l.price > 0 && l.size > 0)
    .sort((a, b) => a.price - b.price);

  if (bids.length === 0 || asks.length === 0) {
    return {
      exchange: book.exchange,
      market: book.market,
      symbol: book.symbol,
      status: 'error',
      error: 'Empty order book returned',
      latencyMs: book.latencyMs,
      timestampMs: book.timestampMs,
      bidCurve: [],
      askCurve: [],
    };
  }

  const bestBid = bids[0].price;
  const bestAsk = asks[0].price;
  const midPrice = (bestBid + bestAsk) / 2;
  const spreadBps = ((bestAsk - bestBid) / midPrice) * 10_000;

  // Reverse bids so Chart.js x-axis runs ascending from lower bid prices up to bestBid
  const bidCurve = buildCurve(bids, maxLevels).reverse();
  const askCurve = buildCurve(asks, maxLevels);

  return {
    exchange: book.exchange,
    market: book.market,
    symbol: book.symbol,
    status: 'ok',
    latencyMs: book.latencyMs,
    timestampMs: book.timestampMs,
    bestBid,
    bestAsk,
    midPrice,
    spreadBps,
    depth10BpsUsd: {
      bids: depthWithinBps(bids, midPrice, 10, 'bids'),
      asks: depthWithinBps(asks, midPrice, 10, 'asks'),
    },
    depth50BpsUsd: {
      bids: depthWithinBps(bids, midPrice, 50, 'bids'),
      asks: depthWithinBps(asks, midPrice, 50, 'asks'),
    },
    bidCurve,
    askCurve,
  };
}
