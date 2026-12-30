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

export interface MarketTicker {
  coin: string;
  markPrice: number;
  midPrice: number;
  prevDayPrice: number;
  change24hPct: number;
  fundingRate: number; // hourly funding rate as decimal (e.g. 0.0000125 = 0.00125%)
  openInterestUsd: number;
  volume24hUsd: number;
  maxLeverage: number;
  szDecimals: number;
}

export interface OrderBookLevel {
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
  timestamp: number;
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
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'demo'
  | 'fallback_demo';

export interface FeedCallbacks {
  onStatus: (status: FeedConnectionStatus, reason?: string) => void;
  onMarkets: (markets: Record<string, MarketTicker>) => void;
  onMids: (mids: Record<string, number>) => void;
  onOrderBook: (book: OrderBookSnapshot) => void;
  onTrades: (trades: TradeTick[], replace?: boolean) => void;
  onCandlesSnapshot: (candles: CandleBar[]) => void;
  onCandleUpdate: (candle: CandleBar) => void;
}

export interface MarketFeedAdapter {
  readonly id: string;
  readonly label: string;
  connect(coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void;
  subscribeMarket(coin: string, timeframe: Timeframe): void;
  disconnect(): void;
}
