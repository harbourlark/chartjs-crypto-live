import type { BookLevel, ExchangeId, NormalizedOrderBook } from './types.js';

/**
 * Pure, zero-network analytics helpers that turn normalised Siebly SDK order
 * books and Hyperliquid asset contexts into summaries and Chart.js v4-ready
 * { labels, datasets } objects.
 */

export interface ChartJsDataset {
  label: string;
  data: number[];
  backgroundColor?: string | string[];
  borderColor?: string | string[];
  borderWidth?: number;
  yAxisID?: string;
}

export interface ChartJsData {
  labels: string[];
  datasets: ChartJsDataset[];
}

export interface OrderBookImbalanceOptions {
  /** Number of top levels per side to include (default 10, clamped to 1..500). */
  levels?: number;
  /** Only include levels within this many bps of the mid price. */
  bpsBand?: number;
}

export interface OrderBookImbalance {
  exchange: ExchangeId;
  market: string;
  symbol: string;
  status: 'ok' | 'empty';
  levels: number;
  bpsBand: number | null;
  bestBid: number | null;
  bestAsk: number | null;
  midPrice: number | null;
  /** Size-weighted mid (microprice) from the best bid and ask sizes. */
  weightedMid: number | null;
  spreadBps: number | null;
  bidNotionalUsd: number;
  askNotionalUsd: number;
  /** (bidNotional - askNotional) / (bidNotional + askNotional), from -1 (all asks) to 1 (all bids). */
  imbalance: number;
  timestampMs: number;
}

export interface VenueSpreadRow {
  exchange: ExchangeId;
  market: string;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spreadBps: number;
  /** Mid price distance from the lowest venue mid, in bps. */
  midOffsetBps: number;
  liquidity10BpsUsd: number;
}

export interface CrossExchangeSpreadSummary {
  symbol: string | null;
  venueCount: number;
  venues: VenueSpreadRow[];
  tightestVenue: VenueSpreadRow | null;
  widestVenue: VenueSpreadRow | null;
  bestBid: { exchange: ExchangeId; price: number } | null;
  bestAsk: { exchange: ExchangeId; price: number } | null;
  /** Cross-venue top of book spread (lowest ask vs highest bid) in bps; negative means crossed books. */
  crossVenueSpreadBps: number | null;
  /** (highest mid - lowest mid) / lowest mid, in bps. */
  midDispersionBps: number | null;
  totalLiquidity10BpsUsd: { bids: number; asks: number; total: number };
}

export interface FundingContextInput {
  coin: string;
  funding: number | string | null;
  markPx?: number | string | null;
  openInterest?: number | string | null;
  isDelisted?: boolean;
}

export interface FundingExtremeRow {
  coin: string;
  /** Hourly funding rate as a decimal fraction (Hyperliquid funding is paid hourly). */
  fundingRate1h: number;
  fundingBps1h: number;
  fundingPct1h: number;
  annualisedBps: number;
  annualisedPct: number;
  markPx: number | null;
  openInterestUsd: number | null;
}

export interface FundingExtremesSummary {
  marketCount: number;
  limit: number;
  topPositive: FundingExtremeRow[];
  topNegative: FundingExtremeRow[];
}

const BID_COLOUR = 'rgba(34, 197, 94, 0.7)';
const ASK_COLOUR = 'rgba(239, 68, 68, 0.7)';
const NEUTRAL_COLOUR = 'rgba(59, 130, 246, 0.7)';

const HOURS_PER_YEAR = 24 * 365;

function round(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function toFiniteNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function cleanSide(levels: readonly BookLevel[], descending: boolean): BookLevel[] {
  return levels
    .filter((l) => Number.isFinite(l.price) && Number.isFinite(l.size) && l.price > 0 && l.size > 0)
    .sort((a, b) => (descending ? b.price - a.price : a.price - b.price));
}

function notionalWithinBand(
  levels: readonly BookLevel[],
  maxLevels: number,
  midPrice: number,
  bpsBand: number | null,
  side: 'bids' | 'asks',
): number {
  let total = 0;
  let used = 0;
  for (const level of levels) {
    if (used >= maxLevels) break;
    if (bpsBand !== null) {
      const distanceBps = (Math.abs(level.price - midPrice) / midPrice) * 10_000;
      if (distanceBps > bpsBand + 1e-9) {
        // Levels are sorted by distance from the mid, so we can stop early.
        if ((side === 'bids' && level.price < midPrice) || (side === 'asks' && level.price > midPrice)) {
          break;
        }
        continue;
      }
    }
    total += level.price * level.size;
    used += 1;
  }
  return total;
}

function normaliseLevelsOption(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 10;
  return Math.min(Math.max(Math.floor(value), 1), 500);
}

/**
 * Compute bid/ask notional, the order book imbalance ratio (-1..1), the
 * size-weighted mid, and the spread in bps for a single normalised book.
 */
export function computeOrderBookImbalance(
  book: NormalizedOrderBook,
  opts: OrderBookImbalanceOptions = {},
): OrderBookImbalance {
  const levels = normaliseLevelsOption(opts.levels);
  const bpsBand =
    opts.bpsBand !== undefined && Number.isFinite(opts.bpsBand) && opts.bpsBand > 0 ? opts.bpsBand : null;

  const bids = cleanSide(book.bids, true);
  const asks = cleanSide(book.asks, false);

  const base = {
    exchange: book.exchange,
    market: book.market,
    symbol: book.symbol,
    levels,
    bpsBand,
    timestampMs: book.timestampMs,
  };

  if (bids.length === 0 || asks.length === 0) {
    return {
      ...base,
      status: 'empty',
      bestBid: bids[0]?.price ?? null,
      bestAsk: asks[0]?.price ?? null,
      midPrice: null,
      weightedMid: null,
      spreadBps: null,
      bidNotionalUsd: 0,
      askNotionalUsd: 0,
      imbalance: 0,
    };
  }

  const bestBid = bids[0];
  const bestAsk = asks[0];
  const midPrice = (bestBid.price + bestAsk.price) / 2;
  const spreadBps = ((bestAsk.price - bestBid.price) / midPrice) * 10_000;
  const topSize = bestBid.size + bestAsk.size;
  const weightedMid =
    topSize > 0 ? (bestBid.price * bestAsk.size + bestAsk.price * bestBid.size) / topSize : midPrice;

  const bidNotionalUsd = notionalWithinBand(bids, levels, midPrice, bpsBand, 'bids');
  const askNotionalUsd = notionalWithinBand(asks, levels, midPrice, bpsBand, 'asks');
  const total = bidNotionalUsd + askNotionalUsd;
  const imbalance = total > 0 ? (bidNotionalUsd - askNotionalUsd) / total : 0;

  return {
    ...base,
    status: 'ok',
    bestBid: bestBid.price,
    bestAsk: bestAsk.price,
    midPrice,
    weightedMid: round(weightedMid, 8),
    spreadBps: round(spreadBps),
    bidNotionalUsd: round(bidNotionalUsd, 2),
    askNotionalUsd: round(askNotionalUsd, 2),
    imbalance: round(imbalance, 6),
  };
}

/**
 * Summarise spreads across several venues: tightest and widest venue, best
 * bid and ask across venues, mid-price dispersion in bps, and total +/-10 bps
 * liquidity. Empty or one-sided books are skipped.
 */
export function summariseCrossExchangeSpread(
  books: readonly NormalizedOrderBook[],
): CrossExchangeSpreadSummary {
  const rows: VenueSpreadRow[] = [];
  let bidLiquidity = 0;
  let askLiquidity = 0;

  for (const book of books) {
    const bids = cleanSide(book.bids, true);
    const asks = cleanSide(book.asks, false);
    if (bids.length === 0 || asks.length === 0) continue;

    const bestBid = bids[0].price;
    const bestAsk = asks[0].price;
    const midPrice = (bestBid + bestAsk) / 2;
    const bids10 = notionalWithinBand(bids, Number.POSITIVE_INFINITY, midPrice, 10, 'bids');
    const asks10 = notionalWithinBand(asks, Number.POSITIVE_INFINITY, midPrice, 10, 'asks');
    bidLiquidity += bids10;
    askLiquidity += asks10;

    rows.push({
      exchange: book.exchange,
      market: book.market,
      bestBid,
      bestAsk,
      midPrice,
      spreadBps: round(((bestAsk - bestBid) / midPrice) * 10_000),
      midOffsetBps: 0,
      liquidity10BpsUsd: round(bids10 + asks10, 2),
    });
  }

  const symbol = books[0]?.symbol ?? null;

  if (rows.length === 0) {
    return {
      symbol,
      venueCount: 0,
      venues: [],
      tightestVenue: null,
      widestVenue: null,
      bestBid: null,
      bestAsk: null,
      crossVenueSpreadBps: null,
      midDispersionBps: null,
      totalLiquidity10BpsUsd: { bids: 0, asks: 0, total: 0 },
    };
  }

  const mids = rows.map((r) => r.midPrice);
  const minMid = Math.min(...mids);
  const maxMid = Math.max(...mids);
  for (const row of rows) {
    row.midOffsetBps = round(((row.midPrice - minMid) / minMid) * 10_000);
  }

  const bySpread = [...rows].sort((a, b) => a.spreadBps - b.spreadBps);
  const bestBidRow = rows.reduce((best, row) => (row.bestBid > best.bestBid ? row : best), rows[0]);
  const bestAskRow = rows.reduce((best, row) => (row.bestAsk < best.bestAsk ? row : best), rows[0]);
  const crossMid = (bestBidRow.bestBid + bestAskRow.bestAsk) / 2;

  return {
    symbol,
    venueCount: rows.length,
    venues: rows,
    tightestVenue: bySpread[0],
    widestVenue: bySpread[bySpread.length - 1],
    bestBid: { exchange: bestBidRow.exchange, price: bestBidRow.bestBid },
    bestAsk: { exchange: bestAskRow.exchange, price: bestAskRow.bestAsk },
    crossVenueSpreadBps: round(((bestAskRow.bestAsk - bestBidRow.bestBid) / crossMid) * 10_000),
    midDispersionBps: round(((maxMid - minMid) / minMid) * 10_000),
    totalLiquidity10BpsUsd: {
      bids: round(bidLiquidity, 2),
      asks: round(askLiquidity, 2),
      total: round(bidLiquidity + askLiquidity, 2),
    },
  };
}

/**
 * Rank Hyperliquid perpetual markets by hourly funding rate and return the
 * top positive (longs pay shorts) and top negative (shorts pay longs) markets,
 * with 1h and annualised rates in bps and percent.
 */
export function rankHyperliquidFundingExtremes(
  ctxs: readonly FundingContextInput[],
  limit = 10,
): FundingExtremesSummary {
  const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 100) : 10;

  const rows: FundingExtremeRow[] = [];
  for (const ctx of ctxs) {
    if (ctx.isDelisted) continue;
    const funding = toFiniteNumber(ctx.funding);
    if (funding === null || !ctx.coin) continue;
    const markPx = toFiniteNumber(ctx.markPx);
    const openInterest = toFiniteNumber(ctx.openInterest);
    rows.push({
      coin: ctx.coin,
      fundingRate1h: funding,
      fundingBps1h: round(funding * 10_000, 6),
      fundingPct1h: round(funding * 100, 8),
      annualisedBps: round(funding * HOURS_PER_YEAR * 10_000, 2),
      annualisedPct: round(funding * HOURS_PER_YEAR * 100, 4),
      markPx,
      openInterestUsd:
        openInterest !== null && markPx !== null ? round(openInterest * markPx, 2) : null,
    });
  }

  const positive = rows
    .filter((r) => r.fundingRate1h > 0)
    .sort((a, b) => b.fundingRate1h - a.fundingRate1h)
    .slice(0, safeLimit);
  const negative = rows
    .filter((r) => r.fundingRate1h < 0)
    .sort((a, b) => a.fundingRate1h - b.fundingRate1h)
    .slice(0, safeLimit);

  return {
    marketCount: rows.length,
    limit: safeLimit,
    topPositive: positive,
    topNegative: negative,
  };
}

function isSpreadSummary(
  value: CrossExchangeSpreadSummary | readonly NormalizedOrderBook[],
): value is CrossExchangeSpreadSummary {
  return !Array.isArray(value) && typeof value === 'object' && value !== null && 'venues' in value;
}

/**
 * Build a Chart.js v4-ready { labels, datasets } object for a bar chart of
 * per-venue spread (bps) and +/-10 bps liquidity (USD).
 */
export function buildChartJsSpreadDataset(
  summaryOrBooks: CrossExchangeSpreadSummary | readonly NormalizedOrderBook[],
): ChartJsData {
  const summary = isSpreadSummary(summaryOrBooks)
    ? summaryOrBooks
    : summariseCrossExchangeSpread(summaryOrBooks);

  return {
    labels: summary.venues.map((v) => v.exchange),
    datasets: [
      {
        label: 'Spread (bps)',
        data: summary.venues.map((v) => v.spreadBps),
        backgroundColor: NEUTRAL_COLOUR,
        yAxisID: 'y',
      },
      {
        label: '+/-10 bps liquidity (USD)',
        data: summary.venues.map((v) => v.liquidity10BpsUsd),
        backgroundColor: BID_COLOUR,
        yAxisID: 'y1',
      },
    ],
  };
}

/**
 * Build a Chart.js v4-ready { labels, datasets } object for a bar chart of
 * bid vs ask notional (USD) for one venue.
 */
export function buildChartJsImbalanceDataset(imbalance: OrderBookImbalance): ChartJsData {
  return {
    labels: ['Bid notional (USD)', 'Ask notional (USD)'],
    datasets: [
      {
        label:
          imbalance.exchange +
          ' ' +
          imbalance.symbol +
          ' depth (imbalance ' +
          imbalance.imbalance.toFixed(3) +
          ')',
        data: [imbalance.bidNotionalUsd, imbalance.askNotionalUsd],
        backgroundColor: [BID_COLOUR, ASK_COLOUR],
        borderWidth: 1,
      },
    ],
  };
}

/**
 * Build a Chart.js v4-ready diverging bar chart of the funding extremes
 * (annualised percent), most negative markets first.
 */
export function buildChartJsFundingDataset(summary: FundingExtremesSummary): ChartJsData {
  const rows = [...summary.topNegative].reverse().concat(summary.topPositive);
  return {
    labels: rows.map((r) => r.coin),
    datasets: [
      {
        label: 'Hyperliquid funding (annualised %)',
        data: rows.map((r) => r.annualisedPct),
        backgroundColor: rows.map((r) => (r.fundingRate1h < 0 ? ASK_COLOUR : BID_COLOUR)),
      },
    ],
  };
}
