import { RestClient as HyperliquidClient } from '@siebly/hyperliquid-api';
import { MainClient as BinanceClient } from 'binance';
import { RestClientV5 as BybitClient } from 'bybit-api';
import { RestClient as OkxClient } from 'okx-api';
import { RestClientV2 as BitgetClient } from 'bitget-api';
import { SpotClient as KucoinSpotClient } from 'kucoin-api';
import { RestClient as GateClient } from 'gateio-api';
import { CBAdvancedTradeClient } from 'coinbase-api';
import { SpotClient as KrakenSpotClient } from '@siebly/kraken-api';
import { SpotClient as HtxSpotClient } from '@siebly/htx-api';
import { buildDepthSnapshot } from './depth.js';
import {
  ALL_EXCHANGES,
  type BookLevel,
  type ComparisonSummary,
  type DepthSnapshot,
  type ExchangeId,
  type NormalizedOrderBook,
} from './types.js';

interface ClientPool {
  hyperliquidMainnet?: HyperliquidClient;
  hyperliquidTestnet?: HyperliquidClient;
  binance?: BinanceClient;
  bybit?: BybitClient;
  okx?: OkxClient;
  bitget?: BitgetClient;
  kucoin?: KucoinSpotClient;
  gate?: GateClient;
  coinbase?: CBAdvancedTradeClient;
  kraken?: KrakenSpotClient;
  htx?: HtxSpotClient;
}

const clients: ClientPool = {};

function getHyperliquidClient(testnet: boolean): HyperliquidClient {
  if (testnet) {
    return (clients.hyperliquidTestnet ??= new HyperliquidClient({ testnet: true }));
  }
  return (clients.hyperliquidMainnet ??= new HyperliquidClient({ testnet: false }));
}

function parseTupleLevels(
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): BookLevel[] {
  const levels: BookLevel[] = [];
  for (const row of rows) {
    const price = Number(row[0]);
    const size = Number(row[1]);
    if (Number.isFinite(price) && Number.isFinite(size) && price > 0 && size > 0) {
      levels.push({ price, size });
    }
  }
  return levels;
}

export function tryNormaliseBaseAsset(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[-/_]?(USDT|USDC|USD|PERP)$/, '')
    .replace(/[^A-Z0-9]/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

export function normaliseBaseAsset(raw: string | null | undefined, fallback = 'BTC'): string {
  if (raw == null) return fallback;
  return tryNormaliseBaseAsset(raw) ?? fallback;
}

export function isExchangeId(value: string): value is ExchangeId {
  return (ALL_EXCHANGES as readonly string[]).includes(value);
}

function clampDepth(depth: number): number {
  if (!Number.isFinite(depth) || depth < 1) return 50;
  return Math.min(Math.floor(depth), 500);
}

export async function fetchExchangeOrderBook(
  exchange: ExchangeId,
  rawSymbol: string,
  depth = 50,
  testnet = false,
): Promise<NormalizedOrderBook> {
  const base = tryNormaliseBaseAsset(rawSymbol);
  if (!base) {
    throw new Error(`Invalid base asset symbol: "${rawSymbol}"`);
  }
  const safeDepth = clampDepth(depth);
  const started = performance.now();

  switch (exchange) {
    case 'hyperliquid': {
      const client = getHyperliquidClient(testnet);
      const book = await client.getOrderBook({ coin: base });
      if (!book || !book.levels) {
        throw new Error(`No order book returned for ${base} on Hyperliquid`);
      }
      const [rawBids, rawAsks] = book.levels;
      return {
        exchange,
        market: `${base}-PERP`,
        symbol: base,
        bids: rawBids.map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
        asks: rawAsks.map((l) => ({ price: Number(l.px), size: Number(l.sz) })),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'binance': {
      const client = (clients.binance ??= new BinanceClient());
      const market = `${base}USDT`;
      const book = await client.getOrderBook({
        symbol: market,
        limit: Math.min(safeDepth, 500),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(book.bids),
        asks: parseTupleLevels(book.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'bybit': {
      const client = (clients.bybit ??= new BybitClient());
      const market = `${base}USDT`;
      const res = await client.getOrderbook({
        category: 'spot',
        symbol: market,
        limit: Math.min(safeDepth, 200),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.result.b),
        asks: parseTupleLevels(res.result.a),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'okx': {
      const client = (clients.okx ??= new OkxClient());
      const market = `${base}-USDT`;
      const books = await client.getOrderBook({
        instId: market,
        sz: String(Math.min(safeDepth, 400)),
      });
      const first = books[0];
      if (!first) {
        throw new Error(`No order book returned for ${market} on OKX`);
      }
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(first.bids),
        asks: parseTupleLevels(first.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'bitget': {
      const client = (clients.bitget ??= new BitgetClient());
      const market = `${base}USDT`;
      const res = await client.getSpotOrderBookDepth({
        symbol: market,
        type: 'step0',
        limit: String(Math.min(safeDepth, 150)),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.data.bids),
        asks: parseTupleLevels(res.data.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'kucoin': {
      const client = (clients.kucoin ??= new KucoinSpotClient());
      const market = `${base}-USDT`;
      const res = await client.getOrderBookLevel100({ symbol: market });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(res.data.bids),
        asks: parseTupleLevels(res.data.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'gate': {
      const client = (clients.gate ??= new GateClient());
      const market = `${base}_USDT`;
      const book = await client.getSpotOrderBook({
        currency_pair: market,
        limit: Math.min(safeDepth, 100),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: parseTupleLevels(book.bids),
        asks: parseTupleLevels(book.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'coinbase': {
      const client = (clients.coinbase ??= new CBAdvancedTradeClient());
      const market = `${base}-USD`;
      const res = await client.getPublicProductBook({
        product_id: market,
        limit: Math.min(safeDepth, 200),
      });
      return {
        exchange,
        market,
        symbol: base,
        bids: res.pricebook.bids.map((l) => ({
          price: Number(l.price),
          size: Number(l.size),
        })),
        asks: res.pricebook.asks.map((l) => ({
          price: Number(l.price),
          size: Number(l.size),
        })),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'kraken': {
      const client = (clients.kraken ??= new KrakenSpotClient());
      const krakenBase = base === 'BTC' ? 'XBT' : base;
      const market = `${krakenBase}USD`;
      const res = await client.getOrderBook({
        pair: market,
        count: Math.min(safeDepth, 500),
      });
      const pairKey = Object.keys(res.result)[0];
      if (!pairKey) {
        throw new Error(`No order book returned for ${market} on Kraken`);
      }
      const book = res.result[pairKey];
      return {
        exchange,
        market: pairKey,
        symbol: base,
        bids: parseTupleLevels(book.bids),
        asks: parseTupleLevels(book.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }

    case 'htx': {
      const client = (clients.htx ??= new HtxSpotClient());
      const market = `${base.toLowerCase()}usdt`;
      const res = await client.getMarketDepth({
        symbol: market,
        type: 'step0',
        depth: 20,
      });
      return {
        exchange,
        market: market.toUpperCase(),
        symbol: base,
        bids: parseTupleLevels(res.tick.bids),
        asks: parseTupleLevels(res.tick.asks),
        latencyMs: Math.round(performance.now() - started),
        timestampMs: Date.now(),
      };
    }
  }
}

export async function fetchAllExchangeDepths(
  rawSymbol: string,
  exchanges: readonly ExchangeId[] = ALL_EXCHANGES,
  depth = 50,
  testnet = false,
): Promise<ComparisonSummary> {
  const symbol = tryNormaliseBaseAsset(rawSymbol);
  if (!symbol) {
    throw new Error(`Invalid base asset symbol: "${rawSymbol}"`);
  }
  const uniqueExchanges = Array.from(new Set(exchanges));
  const safeDepth = clampDepth(depth);

  const snapshots = await Promise.all(
    uniqueExchanges.map(async (exchange): Promise<DepthSnapshot> => {
      const started = performance.now();
      try {
        const book = await fetchExchangeOrderBook(exchange, symbol, safeDepth, testnet);
        return buildDepthSnapshot(book, 25);
      } catch (err) {
        return {
          exchange,
          market: symbol,
          symbol,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
          latencyMs: Math.round(performance.now() - started),
          timestampMs: Date.now(),
          bidCurve: [],
          askCurve: [],
        };
      }
    }),
  );

  return {
    symbol,
    timestampMs: Date.now(),
    exchanges: snapshots,
  };
}

export interface HyperliquidFundingSnapshot {
  coin: string;
  funding: number | null;
  markPx: number | null;
  midPx: number | null;
  openInterest: number | null;
  dayNtlVlm: number | null;
  isDelisted: boolean;
}

function toNullableNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Fetch per-market funding snapshots for every Hyperliquid perpetual via the
 * lazy Siebly @siebly/hyperliquid-api REST client (metaAndAssetCtxs).
 */
export async function fetchHyperliquidFundingSnapshots(
  testnet = false,
): Promise<HyperliquidFundingSnapshot[]> {
  const client = getHyperliquidClient(testnet);
  const [meta, contexts] = await client.getPerpAssetContexts();
  const snapshots: HyperliquidFundingSnapshot[] = [];

  meta.universe.forEach((asset, index) => {
    const ctx = contexts[index];
    if (!ctx) return;
    snapshots.push({
      coin: asset.name,
      funding: toNullableNumber(ctx.funding),
      markPx: toNullableNumber(ctx.markPx),
      midPx: toNullableNumber(ctx.midPx),
      openInterest: toNullableNumber(ctx.openInterest),
      dayNtlVlm: toNullableNumber(ctx.dayNtlVlm),
      isDelisted: asset.isDelisted === true,
    });
  });

  return snapshots;
}

export interface ExchangeOrderBookResult {
  exchange: ExchangeId;
  book?: NormalizedOrderBook;
  error?: string;
}

/**
 * Fetch normalised L2 order books from several venues concurrently, isolating
 * per-venue errors so one failing exchange does not fail the whole batch.
 */
export async function fetchOrderBooksForExchanges(
  rawSymbol: string,
  exchanges: readonly ExchangeId[] = ALL_EXCHANGES,
  depth = 50,
  testnet = false,
): Promise<ExchangeOrderBookResult[]> {
  const symbol = tryNormaliseBaseAsset(rawSymbol);
  if (!symbol) {
    throw new Error('Invalid base asset symbol: "' + rawSymbol + '"');
  }
  const uniqueExchanges = Array.from(new Set(exchanges));
  return Promise.all(
    uniqueExchanges.map(async (exchange): Promise<ExchangeOrderBookResult> => {
      try {
        const book = await fetchExchangeOrderBook(exchange, symbol, depth, testnet);
        return { exchange, book };
      } catch (err) {
        return { exchange, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}
