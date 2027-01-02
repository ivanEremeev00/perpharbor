import { browserFeedCheckpoints } from './checkpoints';
import { HyperliquidPublicAdapter, type HyperliquidAdapterOptions } from './hyperliquid';
import { LighterPublicAdapter } from './lighter';
import { SimulatedFeedAdapter } from './simulated';
import type { FeedCallbacks, FeedMode, MarketFeedAdapter, Timeframe, VenueId } from './types';

export * from './types';
export * from './hyperliquid';
export * from './lighter';
export * from './simulated';

export interface FeedControllerOptions {
  liveOptions?: Omit<HyperliquidAdapterOptions, 'onFatalFallback'>;
}

export class MarketFeedController {
  private selection: {
    mode: FeedMode;
    coin: string;
    timeframe: Timeframe;
    venue: VenueId;
    callbacks: FeedCallbacks;
  } | null = null;
  private activeAdapter: MarketFeedAdapter | null = null;
  private generation = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private watched: readonly string[] = [];
  private readonly factories: Record<VenueId, (offline: (reason: string) => void) => MarketFeedAdapter>;

  constructor(options?: FeedControllerOptions) {
    const checkpoints = options?.liveOptions?.checkpoints ?? browserFeedCheckpoints();
    this.factories = {
      hyperliquid: (offline) =>
        new HyperliquidPublicAdapter({ ...options?.liveOptions, checkpoints, onFatalFallback: offline }),
      lighter: () => new LighterPublicAdapter(undefined, undefined, checkpoints),
    };
  }

  start(
    mode: FeedMode,
    coin: string,
    timeframe: Timeframe,
    callbacks: FeedCallbacks,
    venue: VenueId = 'hyperliquid',
  ) {
    this.stop();
    const selection = (this.selection = { mode, coin, timeframe, venue, callbacks });
    const generation = this.generation;
    const connect = () => {
      if (generation !== this.generation) return;
      this.activeAdapter =
        mode === 'demo'
          ? new SimulatedFeedAdapter({ fallback: false })
          : this.factories[venue]((reason) => {
              if (generation !== this.generation) return;
              callbacks.onQuoteExpired?.(reason);
              callbacks.onStatus('reconnecting', reason);
              this.retry = setTimeout(connect, 15_000);
            });
      this.activeAdapter.connect(selection.coin, selection.timeframe, callbacks);
      this.activeAdapter?.setWatchedCoins?.(this.watched);
    };
    connect();
  }

  subscribeMarket(coin: string, timeframe: Timeframe) {
    if (this.selection) {
      this.selection.coin = coin;
      this.selection.timeframe = timeframe;
    }
    this.activeAdapter?.subscribeMarket(coin, timeframe);
  }

  switchMode(mode: FeedMode) {
    if (!this.selection) return;
    const { coin, timeframe, callbacks, venue } = this.selection;
    this.start(mode, coin, timeframe, callbacks, venue);
  }

  getMode(): FeedMode {
    return this.selection?.mode ?? 'live';
  }
  getEffectiveFeed(): FeedMode {
    return this.getMode();
  }

  setWatchedCoins(coins: readonly string[]) {
    this.watched = coins;
    this.activeAdapter?.setWatchedCoins?.(coins);
  }

  stop() {
    this.generation++;
    clearTimeout(this.retry);
    this.activeAdapter?.disconnect();
    this.activeAdapter = null;
  }
}
