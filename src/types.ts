export const ALL_EXCHANGES = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
  'kucoin',
  'gate',
  'coinbase',
  'kraken',
  'htx',
] as const;

export type ExchangeId = (typeof ALL_EXCHANGES)[number];

export interface BookLevel {
  price: number;
  size: number;
}

export interface NormalizedOrderBook {
  exchange: ExchangeId;
  market: string;
  symbol: string;
  bids: BookLevel[];
  asks: BookLevel[];
  latencyMs: number;
  timestampMs: number;
}

export interface DepthCurvePoint {
  price: number;
  cumulativeSize: number;
  cumulativeUsd: number;
}

export interface DepthSnapshot {
  exchange: ExchangeId;
  market: string;
  symbol: string;
  status: 'ok' | 'error';
  error?: string;
  latencyMs: number;
  timestampMs: number;
  bestBid?: number;
  bestAsk?: number;
  midPrice?: number;
  spreadBps?: number;
  depth10BpsUsd?: {
    bids: number;
    asks: number;
  };
  depth50BpsUsd?: {
    bids: number;
    asks: number;
  };
  bidCurve: DepthCurvePoint[];
  askCurve: DepthCurvePoint[];
}

export interface ComparisonSummary {
  symbol: string;
  timestampMs: number;
  exchanges: DepthSnapshot[];
}

export interface HyperliquidAssetContext {
  coin: string;
  markPx: number | null;
  midPx: number | null;
  funding: number | null;
  openInterest: number | null;
  dayNtlVlm: number | null;
  timestampMs: number;
}
