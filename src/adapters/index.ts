import { HyperliquidPublicAdapter, type HyperliquidAdapterOptions } from './hyperliquid';
import { SimulatedFeedAdapter } from './simulated';
import type { FeedCallbacks, FeedMode, MarketFeedAdapter, Timeframe } from './types';

export * from './types';
export * from './hyperliquid';
export * from './simulated';

export interface FeedControllerOptions {
  liveOptions?: Omit<HyperliquidAdapterOptions, 'onFatalFallback'>;
}

export class MarketFeedController {
  private activeAdapter: MarketFeedAdapter | null = null;
  private mode: FeedMode = 'live';
  private coin = 'BTC';
  private timeframe: Timeframe = '15m';
  private callbacks: FeedCallbacks | null = null;
  private readonly liveOptions?: Omit<HyperliquidAdapterOptions, 'onFatalFallback'>;

  constructor(options?: FeedControllerOptions) {
    this.liveOptions = options?.liveOptions;
  }

  start(mode: FeedMode, coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void {
    this.stop();
    this.mode = mode;
    this.coin = coin;
    this.timeframe = timeframe;
    this.callbacks = callbacks;

    if (mode === 'demo') {
      this.activeAdapter = new SimulatedFeedAdapter({ fallback: false });
      this.activeAdapter.connect(coin, timeframe, callbacks);
      return;
    }

    this.activeAdapter = new HyperliquidPublicAdapter({
      ...this.liveOptions,
      onFatalFallback: (reason) => {
        if (!this.callbacks) return;
        this.activeAdapter = new SimulatedFeedAdapter({ fallback: true });
        this.activeAdapter.connect(this.coin, this.timeframe, this.callbacks);
        this.callbacks.onStatus('fallback_demo', reason);
      },
    });
    this.activeAdapter.connect(coin, timeframe, callbacks);
  }

  switchMode(mode: FeedMode): void {
    if (!this.callbacks) return;
    this.start(mode, this.coin, this.timeframe, this.callbacks);
  }

  subscribeMarket(coin: string, timeframe: Timeframe): void {
    this.coin = coin;
    this.timeframe = timeframe;
    this.activeAdapter?.subscribeMarket(coin, timeframe);
  }

  getMode(): FeedMode {
    return this.mode;
  }

  stop(): void {
    this.activeAdapter?.disconnect();
    this.activeAdapter = null;
  }
}
