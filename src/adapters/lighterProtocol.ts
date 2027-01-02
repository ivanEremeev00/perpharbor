import type { CandleBar, MarketTicker, OrderBookLevel, OrderBookSnapshot, TradeTick } from './types';

export type Fields = Record<string, unknown>;
export function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function number(value: unknown): number {
  return typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
    ? Number(value)
    : NaN;
}

function decimals(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 8;
}

export function parseLighterMarkets(payload: unknown): Record<string, MarketTicker> {
  const markets: Record<string, MarketTicker> = Object.create(null);
  if (!isRecord(payload) || payload.code !== 200 || !Array.isArray(payload.order_book_details))
    return markets;
  for (const row of payload.order_book_details) {
    if (
      !isRecord(row) ||
      row.market_type !== 'perp' ||
      row.status !== 'active' ||
      row.is_frozen ||
      (isRecord(row.market_config) && row.market_config.force_reduce_only) ||
      typeof row.symbol !== 'string' ||
      !row.symbol ||
      !(typeof row.market_id === 'number' && Number.isSafeInteger(row.market_id) && row.market_id >= 0) ||
      !decimals(row.supported_size_decimals) ||
      !decimals(row.supported_price_decimals)
    )
      continue;
    const minMargin = number(row.min_initial_margin_fraction);
    const rules = {
      priceDecimals: row.supported_price_decimals,
      minBase: number(row.min_base_amount),
      minQuote: number(row.min_quote_amount),
      maxOrderQuote: number(row.order_quote_limit),
      makerFeeBps: number(row.maker_fee) * 100,
      takerFeeBps: number(row.taker_fee) * 100,
      maintenanceRate: number(row.maintenance_margin_fraction) / 10_000,
    };
    if (
      number(row.multiplier) !== 1 ||
      !(minMargin > 0 && minMargin <= 10_000) ||
      Object.values(rules).some((v) => !Number.isFinite(v) || v < 0) ||
      !rules.maxOrderQuote ||
      rules.maintenanceRate >= 1
    )
      continue;
    markets[row.symbol] = {
      marketId: Number(row.market_id),
      coin: row.symbol,
      quoteAsset: 'USDC',
      rules,
      statsTimestamp: Date.now(),
      markPrice: number(row.mark_price) || 0,
      midPrice: 0,
      lastPrice: number(row.last_trade_price) || 0,
      bestBid: 0,
      bestAsk: 0,
      prevDayPrice: 0,
      change24hPct: number(row.daily_price_change),
      fundingRate: null,
      openInterestUsd: number(row.open_interest_usd),
      volume24hUsd: number(row.daily_quote_token_volume),
      maxLeverage: Math.floor(10_000 / minMargin),
      szDecimals: row.supported_size_decimals,
      singleTierMaxNotionalUsd: null,
    };
  }
  return markets;
}

export function applyLighterStats(market: MarketTicker, stats: Fields, timestamp = Date.now()): MarketTicker {
  const funding = number(stats.current_funding_rate);
  const lastRate = number(stats.funding_rate),
    fundingTime = number(stats.funding_timestamp);
  return {
    ...market,
    statsTimestamp: timestamp,
    lastFunding:
      Number.isFinite(lastRate) && fundingTime > 0
        ? { rate: lastRate / 100, timestamp: fundingTime }
        : undefined,
    markPrice: number(stats.mark_price) || 0,
    midPrice: number(stats.mid_price) || 0,
    lastPrice: number(stats.last_trade_price) || 0,
    change24hPct: number(stats.daily_price_change),
    fundingRate: Number.isFinite(funding) ? funding / 100 : null,
    openInterestUsd: number(stats.open_interest_usd),
    volume24hUsd: number(stats.daily_quote_token_volume),
  };
}

export function isOlderLighterCandle(candidate: CandleBar, previous: CandleBar): boolean {
  return candidate.volume < previous.volume ||
    (candidate.lastTradeId !== undefined && previous.lastTradeId !== undefined && candidate.lastTradeId < previous.lastTradeId) ||
    (candidate.observedAt !== undefined && previous.observedAt !== undefined && candidate.observedAt < previous.observedAt);
}

export function parseLighterCandles(rows: unknown, observedAt?: number): CandleBar[] {
  if (!Array.isArray(rows)) return [];
  const bars = new Map<number, CandleBar>();
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const bar = {
      ...(Number.isSafeInteger(row.i) ? { lastTradeId: Number(row.i) } : {}),
      ...(observedAt !== undefined ? { observedAt } : {}),
      time: number(row.t) / 1000,
      open: number(row.o),
      high: number(row.h),
      low: number(row.l),
      close: number(row.c),
      volume: number(row.v ?? 0),
    };
    if (
      Object.values(bar).every(Number.isFinite) &&
      Number.isSafeInteger(bar.time) &&
      bar.time > 0 && bar.time <= Date.now() / 1000 &&
      bar.low > 0 &&
      bar.volume >= 0 &&
      bar.low <= Math.min(bar.open, bar.close) &&
      bar.high >= Math.max(bar.open, bar.close)
    ) {
      const previous = bars.get(bar.time);
      if (!previous || !isOlderLighterCandle(bar, previous)) bars.set(bar.time, bar);
    }
  }
  return [...bars.values()].sort((a, b) => a.time - b.time);
}

export function parseLighterTrades(frame: Fields, market: MarketTicker): TradeTick[] {
  const trades = new Map<string, TradeTick>();
  for (const list of [frame.trades, frame.liquidation_trades]) {
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (!isRecord(row) || row.market_id !== market.marketId || typeof row.is_maker_ask !== 'boolean')
        continue;
      const price = number(row.price),
        size = number(row.size),
        timestamp = number(row.timestamp);
      const id = row.trade_id_str ?? row.trade_id;
      if (id == null || ![price, size, timestamp].every((v) => Number.isFinite(v) && v > 0)) continue;
      trades.set(String(id), {
        id: String(id),
        coin: market.coin,
        price,
        size,
        timestamp,
        side: row.is_maker_ask ? 'buy' : 'sell',
      });
    }
  }
  return [...trades.values()].sort(
    (a, b) => a.timestamp - b.timestamp || a.id.length - b.id.length || a.id.localeCompare(b.id),
  );
}

type SideLevels = Map<number, { size: number; revision: number }>;

function applyLevels(side: SideLevels, deleted: Set<number>, rows: unknown, revision: number) {
  if (!Array.isArray(rows)) throw Error('Missing book side');
  for (const row of rows) {
    if (!isRecord(row)) throw Error('Invalid level');
    const price = number(row.price),
      size = number(row.size);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(size) || size < 0)
      throw Error('Invalid level');
    if (size === 0) {
      side.delete(price);
      deleted.add(price);
      if (deleted.size > 512) deleted.delete(deleted.values().next().value!);
    } else {
      const previous = side.get(price);
      const generation = deleted.delete(price) ? revision : previous?.revision ?? -Math.abs(revision);
      side.set(price, { size, revision: generation });
    }
  }
}

function depth(side: SideLevels, ascending: boolean): OrderBookLevel[] {
  let total = 0;
  return [...side]
    .sort(([a], [b]) => (ascending ? a - b : b - a))
    .slice(0, 40)
    .map(([price, { size, revision }]) => {
      total += size;
      return { price, size, total, revision, orders: 0 };
    });
}

export function lighterBookMicros(frame: Fields): number {
  const data = frame.order_book;
  return isRecord(data) && data.last_updated_at != null
    ? number(data.last_updated_at)
    : number(frame.timestamp) * 1000;
}

// Keep the complete ladder internally so a deleted top level can reveal deeper liquidity.
export class LighterBook {
  private bids: SideLevels = new Map();
  private asks: SideLevels = new Map();
  private removedBids = new Set<number>();
  private removedAsks = new Set<number>();
  private nonce: number | null = null;
  constructor(private readonly watermark = { nonce: -1, micros: 0 }) {}

  apply(coin: string, snapshot: boolean, frame: Fields): OrderBookSnapshot | null {
    const data = frame.order_book;
    if (!isRecord(data) || typeof data.nonce !== 'number' || data.nonce < 0 || !Number.isSafeInteger(data.nonce))
      throw Error('Missing book nonce');
    if (snapshot && data.nonce < this.watermark.nonce) throw Error('Snapshot older than observed book sequence');
    if (!snapshot) {
      if (this.nonce !== null && data.nonce <= this.nonce) return null;
      if (this.nonce === null || data.begin_nonce !== this.nonce) {
        this.watermark.nonce = Math.max(this.watermark.nonce, data.nonce);
        throw Error('Order book sequence gap');
      }
    } else {
      if (this.nonce !== null) throw Error('Unexpected second book snapshot');
    }
    const micros = lighterBookMicros(frame);
    this.watermark.nonce = Math.max(this.watermark.nonce, data.nonce);
    if (!Number.isSafeInteger(micros) || micros <= 0 || micros < this.watermark.micros)
      throw Error('Invalid or regressing exchange book time');
    // A snapshot cannot attest when an individual level last changed.
    const revision = snapshot ? -data.nonce : data.nonce;
    applyLevels(this.bids, this.removedBids, data.bids, revision);
    applyLevels(this.asks, this.removedAsks, data.asks, revision);
    this.nonce = data.nonce;
    this.watermark.micros = micros;
    const timestamp = Math.floor(micros / 1000);
    const bids = depth(this.bids, false),
      asks = depth(this.asks, true);
    const bid = bids[0]?.price ?? 0,
      ask = asks[0]?.price ?? 0;
    if (bid > 0 && ask > 0 && bid >= ask) throw Error('Crossed order book');
    const midPrice = bid && ask ? (ask + bid) / 2 : 0;
    const spread = midPrice ? ask - bid : 0;
    return {
      coin,
      bids,
      asks,
      midPrice,
      spread,
      spreadPct: midPrice ? (spread / midPrice) * 100 : 0,
      timestamp,
    };
  }
}
