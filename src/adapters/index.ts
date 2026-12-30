import { HyperliquidPublicAdapter, type HyperliquidAdapterOptions } from './hyperliquid';
import { SimulatedFeedAdapter } from './simulated';
import type { FeedCallbacks, FeedMode, MarketFeedAdapter, Timeframe } from './types';

export * from './types';
export * from './hyperliquid';
export * from './simulated';

export interface FeedControllerOptions {
  liveOptions?: Omit<HyperliquidAdapterOptions, 'onFatalFallback'>;
  onFallbackActivated?: (reason: string) => void;
}

export class MarketFeedController {
  private activeAdapter: MarketFeedAdapter | null = null;
  private mode: FeedMode = 'live';
  private effectiveFeed: FeedMode = 'live';
  private coin = 'BTC';
  private timeframe: Timeframe = '15m';
  private callbacks: FeedCallbacks | null = null;
  private readonly liveOptions?: Omit<HyperliquidAdapterOptions, 'onFatalFallback'>;
  private readonly onFallbackActivated?: (reason: string) => void;

  constructor(options?: FeedControllerOptions) {
    this.liveOptions = options?.liveOptions;
    this.onFallbackActivated = options?.onFallbackActivated;
  }

  start(mode: FeedMode, coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void {
    this.stop();
    this.mode = mode;
    this.effectiveFeed = mode;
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
        this.effectiveFeed = 'demo';
        this.onFallbackActivated?.(reason);
        const sim = new SimulatedFeedAdapter({ fallback: true, reason });
        this.activeAdapter = sim;
        sim.connect(this.coin, this.timeframe, this.callbacks);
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

  setWatchedCoins(coins: readonly string[]): void {
    this.activeAdapter?.setWatchedCoins?.(coins);
  }

  getMode(): FeedMode {
    return this.mode;
  }

  getEffectiveFeed(): FeedMode {
    return this.effectiveFeed;
  }

  stop(): void {
    this.activeAdapter?.disconnect();
    this.activeAdapter = null;
  }
}
