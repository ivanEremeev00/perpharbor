export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';

export const TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

export const VENUES = { hyperliquid: 'Hyperliquid', lighter: 'Lighter' } as const;
export type VenueId = keyof typeof VENUES;

export interface InstrumentRules {
  priceDecimals: number;
  minBase: number;
  minQuote: number;
  maxOrderQuote: number;
  makerFeeBps: number;
  takerFeeBps: number;
  maintenanceRate: number;
}

export interface MarketTicker {
  marketId?: number;
  quoteAsset?: string;
  rules?: InstrumentRules;
  coin: string;
  /** Authoritative exchange mark price (drives liquidations & uPnL valuation) */
  markPrice: number;
  /** Exchange mid price (allMids / midPx) */
  midPrice: number;
  /** Latest traded price (display/chart reference only; never drives liquidations) */
  lastPrice: number;
  /** Best executable bid (if known) */
  bestBid: number;
  /** Best executable ask (if known) */
  bestAsk: number;
  prevDayPrice: number;
  change24hPct: number;
  fundingRate: number | null; // hourly funding rate as decimal (e.g. 0.0000125 = 0.00125%)
  statsTimestamp?: number;
  lastFunding?: { rate: number; timestamp: number };
  openInterestUsd: number;
  volume24hUsd: number;
  maxLeverage: number;
  szDecimals: number;
  /** Upper notional bound (USD) of the first Hyperliquid margin tier (null = single tier uncapped) */
  singleTierMaxNotionalUsd?: number | null;
}

export interface OrderBookLevel {
  /** Matching-engine revision of the last change at this price, for delta feeds. */
  revision?: number;
  price: number;
  size: number;
  total: number;
  orders: number;
}

export interface OrderBookSnapshot {
  coin: string;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  spread: number;
  spreadPct: number;
  midPrice: number;
  /** Timestamp of the authoritative full L2 snapshot */
  timestamp: number;
}

export interface TopQuote {
  coin: string;
  bestBid: number;
  bestBidSize: number;
  bestAsk: number;
  bestAskSize: number;
  midPrice: number;
  spread: number;
  spreadPct: number;
  /** Exchange-reported timestamp of the quote (used for monotonic L2 vs BBO reconciliation) */
  timestamp: number;
  /** Local receipt timestamp in ms (used for executable quote freshness checks) */
  receivedAt?: number;
  /** Per-side local receipt timestamps in ms (0 when side was withdrawn/absent) (P1-05, P1-08) */
  bidReceivedAt?: number;
  askReceivedAt?: number;
  /** Feed source that produced this top quote ('bbo' takes precedence over 'l2' at equal timestamps) (P1) */
  source?: 'bbo' | 'l2';
  bidRevision?: number;
  askRevision?: number;
}

export interface TradeTick {
  id: string;
  coin: string;
  side: 'buy' | 'sell';
  price: number;
  size: number;
  timestamp: number;
}

export interface CandleBar {
  lastTradeId?: number;
  observedAt?: number;
  /** Unix timestamp in seconds */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type FeedMode = 'live' | 'demo';

export type FeedConnectionStatus =
  | 'archived'
  | 'connecting'
  | 'live'
  | 'stale'
  | 'reconnecting'
  | 'demo'
  | 'fallback_demo';

export interface FeedCallbacks {
  onStatus: (status: FeedConnectionStatus, reason?: string) => void;
  /** Fires when live WS quote stream goes silent past freshness threshold (P1-05) */
  onQuoteExpired?: (reason: string) => void;
  onCandleError?: (reason: string | null) => void;
  /** The adapter is waiting for a complete directory before resuming the selected market. */
  onDirectoryPending?: () => void;
  /** replace=true publishes the complete directory, including removals. */
  onMarkets: (markets: Record<string, MarketTicker>, replace?: boolean) => void;
  /** Authoritative exchange mark prices (independent of active coin tab) */
  onMarkPrices: (marks: Record<string, number>, observedAt?: number) => void;
  /** Exchange mid prices (allMids) */
  onMids: (mids: Record<string, number>) => void;
  /** Independently timestamped best bid/ask top quote */
  onTopQuote: (quote: TopQuote) => void;
  /** Authoritative full L2 ladder snapshot */
  onOrderBook: (book: OrderBookSnapshot) => void;
  onTrades: (coin: string, trades: TradeTick[], replace?: boolean) => void;
  onCandlesSnapshot: (
    coin: string,
    timeframe: Timeframe,
    candles: CandleBar[],
    fetchStartedAt?: number,
  ) => void;
  onCandleUpdate: (coin: string, timeframe: Timeframe, candle: CandleBar) => void;
}

export interface MarketFeedAdapter {
  readonly id: string;
  readonly label: string;
  connect(coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void;
  subscribeMarket(coin: string, timeframe: Timeframe): void;
  /** Optional list of additional off-screen coins with open positions needing live BBO quotes (P1-08) */
  setWatchedCoins?(coins: readonly string[]): void;
  disconnect(): void;
}
