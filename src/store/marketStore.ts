import { create } from 'zustand';
import {
  MarketFeedController,
  type CandleBar,
  type FeedConnectionStatus,
  type FeedMode,
  type MarketTicker,
  type OrderBookSnapshot,
  type Timeframe,
  type TradeTick,
} from '../adapters';
import { usePaperStore } from '../engine/paperStore';
import { useBrandStore } from './brandStore';

const controller = new MarketFeedController();

export interface MarketState {
  feedMode: FeedMode;
  status: FeedConnectionStatus;
  statusReason: string | null;
  activeCoin: string;
  activeTimeframe: Timeframe;
  markets: Record<string, MarketTicker>;
  orderBook: OrderBookSnapshot | null;
  trades: TradeTick[];
  candles: CandleBar[];
  latestCandle: CandleBar | null;
  candleVersion: number;
  startFeed: (mode?: FeedMode) => void;
  setFeedMode: (mode: FeedMode) => void;
  setActiveCoin: (coin: string) => void;
  setActiveTimeframe: (tf: Timeframe) => void;
  stopFeed: () => void;
}

export const useMarketStore = create<MarketState>((set, get) => ({
  feedMode: 'live',
  status: 'connecting',
  statusReason: null,
  activeCoin: 'BTC',
  activeTimeframe: '15m',
  markets: {},
  orderBook: null,
  trades: [],
  candles: [],
  latestCandle: null,
  candleVersion: 0,

  startFeed: (mode) => {
    const targetMode = mode ?? get().feedMode;
    const { activeCoin, activeTimeframe } = get();
    set({ feedMode: targetMode, status: targetMode === 'demo' ? 'demo' : 'connecting', statusReason: null });

    controller.start(targetMode, activeCoin, activeTimeframe, {
      onStatus: (status, reason) => {
        set({ status, statusReason: reason ?? null });
      },
      onMarkets: (incoming) => {
        set((s) => ({
          markets: { ...s.markets, ...incoming },
        }));
      },
      onMids: (mids) => {
        const paper = usePaperStore.getState();
        const builderFeeBps = useBrandStore.getState().builderFeeBps;

        set((s) => {
          const updated = { ...s.markets };
          let changed = false;
          for (const [coin, mid] of Object.entries(mids)) {
            const prev = updated[coin];
            if (prev && prev.markPrice !== mid) {
              const change24hPct =
                prev.prevDayPrice > 0 ? ((mid - prev.prevDayPrice) / prev.prevDayPrice) * 100 : prev.change24hPct;
              updated[coin] = { ...prev, markPrice: mid, midPrice: mid, change24hPct };
              changed = true;
            }
          }
          return changed ? { markets: updated } : s;
        });

        // Evaluate resting limit fills & SL/TP triggers for coins that have positions or orders
        const coinsToCheck = new Set<string>([
          ...Object.keys(paper.positions),
          ...paper.openOrders.map((o) => o.coin),
        ]);
        for (const coin of coinsToCheck) {
          const px = mids[coin];
          if (px !== undefined && px > 0) {
            paper.processPriceTick(coin, px, builderFeeBps);
          }
        }
      },
      onOrderBook: (book) => {
        set({ orderBook: book });
      },
      onTrades: (incoming, replace) => {
        set((s) => {
          if (replace) {
            return { trades: incoming.slice(0, 60) };
          }
          const merged = [...incoming.reverse(), ...s.trades];
          return { trades: merged.slice(0, 60) };
        });
      },
      onCandlesSnapshot: (candles) => {
        set((s) => ({
          candles,
          latestCandle: candles[candles.length - 1] ?? null,
          candleVersion: s.candleVersion + 1,
        }));
      },
      onCandleUpdate: (candle) => {
        set({ latestCandle: candle });
      },
    });
  },

  setFeedMode: (mode) => {
    set({
      feedMode: mode,
      orderBook: null,
      trades: [],
      candles: [],
      latestCandle: null,
    });
    get().startFeed(mode);
  },

  setActiveCoin: (coin) => {
    if (coin === get().activeCoin) return;
    set({
      activeCoin: coin,
      orderBook: null,
      trades: [],
      candles: [],
      latestCandle: null,
    });
    controller.subscribeMarket(coin, get().activeTimeframe);
  },

  setActiveTimeframe: (tf) => {
    if (tf === get().activeTimeframe) return;
    set({
      activeTimeframe: tf,
      candles: [],
      latestCandle: null,
    });
    controller.subscribeMarket(get().activeCoin, tf);
  },

  stopFeed: () => {
    controller.stop();
  },
}));
