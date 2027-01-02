import { getPriceTickSize, quantizePrice } from '../engine/perpMath';
import {
  TIMEFRAME_SECONDS,
  type CandleBar,
  type FeedCallbacks,
  type MarketFeedAdapter,
  type MarketTicker,
  type OrderBookLevel,
  type OrderBookSnapshot,
  type Timeframe,
  type TopQuote,
  type TradeTick,
} from './types';

interface SeedMarketSpec {
  coin: string;
  price: number;
  change24hPct: number;
  fundingRate: number;
  openInterestUsd: number;
  volume24hUsd: number;
  maxLeverage: number;
  szDecimals: number;
  volatility: number;
}

const SEED_MARKETS: readonly SeedMarketSpec[] = [
  {
    coin: 'BTC',
    price: 94_280.5,
    change24hPct: 2.34,
    fundingRate: 0.0000125,
    openInterestUsd: 1_840_000_000,
    volume24hUsd: 4_620_000_000,
    maxLeverage: 40,
    szDecimals: 5,
    volatility: 0.00045,
  },
  {
    coin: 'ETH',
    price: 3_412.4,
    change24hPct: 1.82,
    fundingRate: 0.0000108,
    openInterestUsd: 920_000_000,
    volume24hUsd: 2_310_000_000,
    maxLeverage: 25,
    szDecimals: 4,
    volatility: 0.00055,
  },
  {
    coin: 'SOL',
    price: 198.65,
    change24hPct: 4.16,
    fundingRate: 0.0000192,
    openInterestUsd: 415_000_000,
    volume24hUsd: 1_190_000_000,
    maxLeverage: 20,
    szDecimals: 2,
    volatility: 0.00075,
  },
  {
    coin: 'HYPE',
    price: 26.84,
    change24hPct: 6.42,
    fundingRate: 0.0000245,
    openInterestUsd: 380_000_000,
    volume24hUsd: 695_000_000,
    maxLeverage: 10,
    szDecimals: 2,
    volatility: 0.0009,
  },
  {
    coin: 'ARB',
    price: 0.8425,
    change24hPct: -1.28,
    fundingRate: 0.0000081,
    openInterestUsd: 112_000_000,
    volume24hUsd: 245_000_000,
    maxLeverage: 10,
    szDecimals: 1,
    volatility: 0.00085,
  },
  {
    coin: 'SUI',
    price: 4.285,
    change24hPct: 3.05,
    fundingRate: 0.0000142,
    openInterestUsd: 186_000_000,
    volume24hUsd: 482_000_000,
    maxLeverage: 10,
    szDecimals: 1,
    volatility: 0.00085,
  },
  {
    coin: 'DOGE',
    price: 0.14825,
    change24hPct: -0.74,
    fundingRate: 0.0000095,
    openInterestUsd: 224_000_000,
    volume24hUsd: 530_000_000,
    maxLeverage: 10,
    szDecimals: 0,
    volatility: 0.00095,
  },
  {
    coin: 'XRP',
    price: 2.184,
    change24hPct: 1.44,
    fundingRate: 0.0000115,
    openInterestUsd: 310_000_000,
    volume24hUsd: 780_000_000,
    maxLeverage: 20,
    szDecimals: 0,
    volatility: 0.0007,
  },
];

export const SUPPORTED_SIMULATED_COINS: readonly string[] = SEED_MARKETS.map((m) => m.coin);

function buildOrderBook(coin: string, mid: number, szDecimals: number): OrderBookSnapshot {
  const tick = getPriceTickSize(mid, szDecimals);
  const baseBid = quantizePrice(Math.max(tick, mid - tick), szDecimals);
  const baseAsk = quantizePrice(mid + tick, szDecimals);
  const depthScale = mid >= 10_000 ? 0.65 : mid >= 100 ? 12 : mid >= 1 ? 850 : 18_000;

  const bids: OrderBookLevel[] = [];
  const asks: OrderBookLevel[] = [];
  let bidTotal = 0;
  let askTotal = 0;

  for (let i = 0; i < 14; i++) {
    const stepMult = 1 + Math.floor(i / 5);
    const bidPrice = quantizePrice(Math.max(tick, baseBid - i * tick * stepMult), szDecimals);
    const askPrice = quantizePrice(baseAsk + i * tick * stepMult, szDecimals);
    const levelWeight = 0.6 + ((i * 7) % 5) * 0.25 + Math.random() * 0.9;
    const bidSize = Number((depthScale * levelWeight * (0.65 + Math.random() * 0.7)).toFixed(Math.min(4, szDecimals + 1)));
    const askSize = Number((depthScale * levelWeight * (0.65 + Math.random() * 0.7)).toFixed(Math.min(4, szDecimals + 1)));
    bidTotal = Number((bidTotal + bidSize).toFixed(4));
    askTotal = Number((askTotal + askSize).toFixed(4));

    bids.push({
      price: bidPrice,
      size: bidSize,
      total: bidTotal,
      orders: 2 + Math.floor(Math.random() * 9),
    });
    asks.push({
      price: askPrice,
      size: askSize,
      total: askTotal,
      orders: 2 + Math.floor(Math.random() * 9),
    });
  }

  const bestBid = bids[0]?.price ?? mid;
  const bestAsk = asks[0]?.price ?? mid;
  const spread = Math.max(0, bestAsk - bestBid);
  const spreadPct = mid > 0 ? (spread / mid) * 100 : 0;

  return {
    coin,
    bids,
    asks,
    spread,
    spreadPct,
    midPrice: (bestBid + bestAsk) / 2,
    timestamp: Date.now(),
  };
}

function bookToTopQuote(book: OrderBookSnapshot): TopQuote {
  const bestBid = book.bids[0]?.price ?? book.midPrice;
  const bestBidSize = book.bids[0]?.size ?? 0;
  const bestAsk = book.asks[0]?.price ?? book.midPrice;
  const bestAskSize = book.asks[0]?.size ?? 0;
  const nowMs = Date.now();
  return {
    coin: book.coin,
    bestBid,
    bestBidSize,
    bestAsk,
    bestAskSize,
    midPrice: book.midPrice,
    spread: book.spread,
    spreadPct: book.spreadPct,
    timestamp: book.timestamp,
    receivedAt: nowMs,
    bidReceivedAt: bestBid > 0 ? nowMs : 0,
    askReceivedAt: bestAsk > 0 ? nowMs : 0,
  };
}

function generateHistoricalCandles(
  endPrice: number,
  timeframe: Timeframe,
  volatility: number,
  szDecimals: number,
  count = 160,
): CandleBar[] {
  const stepSec = TIMEFRAME_SECONDS[timeframe];
  const nowSec = Math.floor(Date.now() / 1000);
  const latestBucket = Math.floor(nowSec / stepSec) * stepSec;
  const scale = Math.sqrt(stepSec / 60);
  const stepVol = volatility * Math.min(scale, 18);

  const closes: number[] = new Array(count);
  closes[count - 1] = endPrice;
  for (let i = count - 2; i >= 0; i--) {
    const prev = closes[i + 1] ?? endPrice;
    const wave = Math.sin(i * 0.14) * stepVol * 0.35;
    const noise = (Math.random() - 0.5) * 2.1 * stepVol;
    closes[i] = Math.max(prev * 0.05, prev / (1 + wave + noise));
  }

  const bars: CandleBar[] = [];
  for (let i = 0; i < count; i++) {
    const time = latestBucket - (count - 1 - i) * stepSec;
    const close = quantizePrice(closes[i] ?? endPrice, szDecimals);
    const open =
      i === 0
        ? quantizePrice(close * (1 - (Math.random() - 0.5) * stepVol), szDecimals)
        : (bars[i - 1]?.close ?? close);
    const bodyMax = Math.max(open, close);
    const bodyMin = Math.min(open, close);
    const wickUp = Math.random() * stepVol * close * 0.85;
    const wickDown = Math.random() * stepVol * close * 0.85;
    const high = quantizePrice(bodyMax + wickUp, szDecimals);
    const low = quantizePrice(Math.max(bodyMin * 0.5, bodyMin - wickDown), szDecimals);
    const volume = Number(
      ((120 + Math.random() * 680) * (1 + Math.abs(close - open) / (close * stepVol + 1e-9))).toFixed(2),
    );

    bars.push({ time, open, high, low, close, volume });
  }

  return bars;
}

export class SimulatedFeedAdapter implements MarketFeedAdapter {
  readonly id = 'simulated';
  readonly label = 'Demo Feed';

  private callbacks: FeedCallbacks | null = null;
  private activeCoin = 'BTC';
  private activeTimeframe: Timeframe = '15m';
  private markets: Record<string, MarketTicker> = {};
  private vols: Record<string, number> = {};
  private latestCandle: CandleBar | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tradeCounter = 0;
  private readonly isFallback: boolean;
  private readonly fallbackReason?: string;

  constructor(options?: { fallback?: boolean; reason?: string }) {
    this.isFallback = Boolean(options?.fallback);
    this.fallbackReason = options?.reason;
    for (const spec of SEED_MARKETS) {
      const tick = getPriceTickSize(spec.price, spec.szDecimals);
      const prevDayPrice = spec.price / (1 + spec.change24hPct / 100);
      this.markets[spec.coin] = {
        coin: spec.coin,
        markPrice: spec.price,
        midPrice: spec.price,
        lastPrice: spec.price,
        bestBid: quantizePrice(Math.max(tick, spec.price - tick), spec.szDecimals),
        bestAsk: quantizePrice(spec.price + tick, spec.szDecimals),
        prevDayPrice,
        change24hPct: spec.change24hPct,
        fundingRate: spec.fundingRate,
        openInterestUsd: spec.openInterestUsd,
        volume24hUsd: spec.volume24hUsd,
        maxLeverage: spec.maxLeverage,
        szDecimals: spec.szDecimals,
      };
      this.vols[spec.coin] = spec.volatility;
    }
  }

  connect(coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void {
    this.disconnect();
    this.callbacks = callbacks;
    this.activeCoin = this.markets[coin] ? coin : 'BTC';
    this.activeTimeframe = timeframe;

    callbacks.onStatus(
      this.isFallback ? 'fallback_demo' : 'demo',
      this.isFallback
        ? this.fallbackReason ?? 'Live Hyperliquid stream unavailable — running Demo Feed (live paper account paused)'
        : undefined,
    );
    callbacks.onMarkets({ ...this.markets }, true);
    if (!this.callbacks) return;
    this.emitMarketBootstrap();

    this.tickTimer = setInterval(() => {
      this.stepSimulation();
    }, 120);
  }

  subscribeMarket(coin: string, timeframe: Timeframe): void {
    if (!this.markets[coin]) {
      // Never silently publish another coin's depth/candles under an unsupported symbol
      return;
    }
    this.activeCoin = coin;
    this.activeTimeframe = timeframe;
    this.emitMarketBootstrap();
  }

  disconnect(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.callbacks = null;
  }

  private emitMarketBootstrap(): void {
    if (!this.callbacks) return;
    const market = this.markets[this.activeCoin];
    if (!market) return;

    const vol = this.vols[this.activeCoin] ?? 0.0006;
    const candles = generateHistoricalCandles(
      market.markPrice,
      this.activeTimeframe,
      vol,
      market.szDecimals,
      160,
    );
    this.latestCandle = candles[candles.length - 1] ?? null;
    this.callbacks.onCandlesSnapshot(this.activeCoin, this.activeTimeframe, candles);

    const book = buildOrderBook(this.activeCoin, market.markPrice, market.szDecimals);
    this.callbacks.onOrderBook(book);
    this.callbacks.onTopQuote(bookToTopQuote(book));

    const initialTrades: TradeTick[] = [];
    const now = Date.now();
    for (let i = 0; i < 24; i++) {
      const jitter = (Math.random() - 0.5) * market.markPrice * vol * 1.4;
      initialTrades.push({
        id: `sim-${++this.tradeCounter}`,
        coin: this.activeCoin,
        side: Math.random() > 0.48 ? 'buy' : 'sell',
        price: quantizePrice(Math.max(market.markPrice * 0.5, market.markPrice + jitter), market.szDecimals),
        size: this.randomTradeSize(market.markPrice, market.szDecimals),
        timestamp: now - i * (350 + Math.floor(Math.random() * 900)),
      });
    }
    this.callbacks.onTrades(this.activeCoin, initialTrades, true);
  }

  private randomTradeSize(price: number, szDecimals: number): number {
    const baseUsd = 250 + Math.pow(Math.random(), 2.2) * 45_000;
    const coins = baseUsd / Math.max(price, 0.001);
    return Number(coins.toFixed(Math.min(4, szDecimals)));
  }

  private stepSimulation(): void {
    if (!this.callbacks) return;

    const marks: Record<string, number> = {};
    const mids: Record<string, number> = {};
    for (const coin of Object.keys(this.markets)) {
      const m = this.markets[coin];
      if (!m) continue;
      const vol = this.vols[coin] ?? 0.0006;
      const shock = (Math.random() - 0.498) * vol * 0.65;
      const nextPrice = quantizePrice(Math.max(m.markPrice * 0.1, m.markPrice * (1 + shock)), m.szDecimals);
      const tick = getPriceTickSize(nextPrice, m.szDecimals);
      const change24hPct = m.prevDayPrice > 0 ? ((nextPrice - m.prevDayPrice) / m.prevDayPrice) * 100 : 0;
      this.markets[coin] = {
        ...m,
        markPrice: nextPrice,
        midPrice: nextPrice,
        bestBid: quantizePrice(Math.max(tick, nextPrice - tick), m.szDecimals),
        bestAsk: quantizePrice(nextPrice + tick, m.szDecimals),
        change24hPct,
      };
      marks[coin] = nextPrice;
      mids[coin] = nextPrice;
    }

    this.callbacks.onMarkPrices(marks);
    this.callbacks.onMids(mids);

    const activeMarket = this.markets[this.activeCoin];
    if (!activeMarket) return;

    const book = buildOrderBook(this.activeCoin, activeMarket.markPrice, activeMarket.szDecimals);
    this.callbacks.onOrderBook(book);
    this.callbacks.onTopQuote(bookToTopQuote(book));

    if (Math.random() < 0.65) {
      const trade: TradeTick = {
        id: `sim-${++this.tradeCounter}`,
        coin: this.activeCoin,
        side: Math.random() > 0.49 ? 'buy' : 'sell',
        price: activeMarket.markPrice,
        size: this.randomTradeSize(activeMarket.markPrice, activeMarket.szDecimals),
        timestamp: Date.now(),
      };
      this.markets[this.activeCoin] = { ...activeMarket, lastPrice: trade.price };
      this.callbacks.onTrades(this.activeCoin, [trade], false);

      const stepSec = TIMEFRAME_SECONDS[this.activeTimeframe];
      const bucket = Math.floor(Date.now() / 1000 / stepSec) * stepSec;
      if (!this.latestCandle || bucket > this.latestCandle.time) {
        const open = this.latestCandle ? this.latestCandle.close : activeMarket.markPrice;
        this.latestCandle = {
          time: bucket,
          open,
          high: Math.max(open, activeMarket.markPrice),
          low: Math.min(open, activeMarket.markPrice),
          close: activeMarket.markPrice,
          volume: Number((trade.size * 2).toFixed(2)),
        };
      } else {
        this.latestCandle = {
          ...this.latestCandle,
          high: Math.max(this.latestCandle.high, activeMarket.markPrice),
          low: Math.min(this.latestCandle.low, activeMarket.markPrice),
          close: activeMarket.markPrice,
          volume: Number((this.latestCandle.volume + trade.size).toFixed(2)),
        };
      }
      this.callbacks.onCandleUpdate(this.activeCoin, this.activeTimeframe, { ...this.latestCandle });
    }
  }
}
