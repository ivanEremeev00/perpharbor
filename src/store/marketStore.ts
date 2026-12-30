import { create } from 'zustand';
import {
  MarketFeedController,
  type CandleBar,
  type FeedConnectionStatus,
  type FeedMode,
  type MarketTicker,
  type OrderBookSnapshot,
  type Timeframe,
  type TopQuote,
  type TradeTick,
} from '../adapters';
import { usePaperStore } from '../engine/paperStore';
import { useBrandStore } from './brandStore';

const MAX_CANDLE_BUFFER = 500;

function bufferKey(feed: FeedMode, coin: string, timeframe: Timeframe): string {
  return `${feed}:${coin}:${timeframe}`;
}

function normalizeCandles(bars: readonly CandleBar[]): CandleBar[] {
  const sorted = [...bars].sort((a, b) => a.time - b.time);
  const deduped: CandleBar[] = [];
  for (const bar of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.time === bar.time) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
  }
  return deduped.length > MAX_CANDLE_BUFFER
    ? deduped.slice(deduped.length - MAX_CANDLE_BUFFER)
    : deduped;
}

/**
 * Merges a REST candle snapshot with already-buffered live WS bars (P2-07):
 * - Preserves all historical bars from `snapshotBars`
 * - Preserves any newer live WS bars (`time > snapshotMaxTime`) and keeps the newer
 *   live WS bar at the overlap bucket (`time === snapshotMaxTime`) so late REST
 *   responses never clobber fresh WS ticks.
 */
export function mergeCandleSnapshotWithLive(
  existingBars: readonly CandleBar[],
  snapshotBars: readonly CandleBar[],
): CandleBar[] {
  const normalizedSnap = normalizeCandles(snapshotBars);
  if (existingBars.length === 0) return normalizedSnap;
  if (normalizedSnap.length === 0) return normalizeCandles(existingBars);

  const snapshotMaxTime = normalizedSnap[normalizedSnap.length - 1]!.time;
  const byTime = new Map<number, CandleBar>();

  for (const bar of normalizedSnap) {
    byTime.set(bar.time, bar);
  }
  for (const liveBar of existingBars) {
    if (liveBar.time >= snapshotMaxTime) {
      byTime.set(liveBar.time, liveBar);
    }
  }

  return normalizeCandles(Array.from(byTime.values()));
}

function upsertCandleBar(existing: readonly CandleBar[], bar: CandleBar): CandleBar[] {
  if (existing.length === 0) return [bar];
  const last = existing[existing.length - 1]!;
  if (bar.time === last.time) {
    const copy = existing.slice();
    copy[copy.length - 1] = bar;
    return copy;
  }
  if (bar.time > last.time) {
    const copy = [...existing, bar];
    return copy.length > MAX_CANDLE_BUFFER ? copy.slice(copy.length - MAX_CANDLE_BUFFER) : copy;
  }
  // Ignore out-of-order historical bar older than latest
  return existing as CandleBar[];
}

export interface MarketState {
  /** Requested feed mode selected by the user ('live' | 'demo') */
  feedMode: FeedMode;
  /** Actual feed currently producing displayed market data ('live' | 'demo') */
  effectiveFeed: FeedMode;
  status: FeedConnectionStatus;
  statusReason: string | null;
  activeCoin: string;
  activeTimeframe: Timeframe;
  markets: Record<string, MarketTicker>;
  orderBook: OrderBookSnapshot | null;
  topQuote: TopQuote | null;
  trades: TradeTick[];
  /** Bounded ordered per-feed/symbol/timeframe candle history buffer (P2-07) */
  candleBuffers: Record<string, CandleBar[]>;
  candles: CandleBar[];
  latestCandle: CandleBar | null;
  candleVersion: number;
  feedSession: number;

  startFeed: (mode?: FeedMode) => void;
  setFeedMode: (mode: FeedMode) => void;
  setActiveCoin: (coin: string) => void;
  setActiveTimeframe: (tf: Timeframe) => void;
  stopFeed: () => void;
}

const controller = new MarketFeedController({
  onFallbackActivated: (reason) => {
    // Live HL outage fallback: isolate live paper account (pause live execution),
    // clear stale live universe, and surface visible fallback notice (P1-01, P1-02)
    usePaperStore.getState().setLiveExecutionPaused(true);
    usePaperStore.getState().setActiveFeed('demo');
    useMarketStore.setState({
      effectiveFeed: 'demo',
      status: 'fallback_demo',
      statusReason: `${reason} — showing Demo Feed while Live paper account is paused`,
      markets: {},
      orderBook: null,
      topQuote: null,
      trades: [],
      candles: [],
      latestCandle: null,
    });
  },
});

export const useMarketStore = create<MarketState>((set, get) => ({
  feedMode: 'live',
  effectiveFeed: 'live',
  status: 'connecting',
  statusReason: null,
  activeCoin: 'BTC',
  activeTimeframe: '15m',
  markets: {},
  orderBook: null,
  topQuote: null,
  trades: [],
  candleBuffers: {},
  candles: [],
  latestCandle: null,
  candleVersion: 0,
  feedSession: 0,

  startFeed: (mode) => {
    const targetMode = mode ?? get().feedMode;
    const nextSession = get().feedSession + 1;
    const { activeCoin, activeTimeframe } = get();

    // Isolate paper account per source; pause live execution until fresh live data arrives (P1-01)
    const paper = usePaperStore.getState();
    paper.setActiveFeed(targetMode);
    paper.setLiveExecutionPaused(targetMode === 'live');

    set({
      feedSession: nextSession,
      feedMode: targetMode,
      effectiveFeed: targetMode,
      status: targetMode === 'demo' ? 'demo' : 'connecting',
      statusReason: targetMode === 'live' ? 'Connecting to Hyperliquid mainnet...' : null,
      // Replace market universe cleanly on feed switch (P1-02)
      markets: {},
      orderBook: null,
      topQuote: null,
      trades: [],
      candles: [],
      latestCandle: null,
    });

    controller.start(targetMode, activeCoin, activeTimeframe, {
      onStatus: (status, reason) => {
        if (get().feedSession !== nextSession) return;
        const isLiveHealthy = status === 'live';
        if (get().feedMode === 'live') {
          usePaperStore.getState().setLiveExecutionPaused(!isLiveHealthy);
          if (status === 'fallback_demo') {
            usePaperStore.getState().setActiveFeed('demo');
          } else if (isLiveHealthy) {
            usePaperStore.getState().setActiveFeed('live');
          }
        }
        set({
          status,
          effectiveFeed: status === 'demo' || status === 'fallback_demo' ? 'demo' : 'live',
          statusReason: reason ?? null,
        });
      },

      onQuoteExpired: (reason) => {
        if (get().feedSession !== nextSession) return;
        // Expire stale executable quotes immediately and pause live paper execution (P1-05)
        usePaperStore.getState().setLiveExecutionPaused(true);
        set((s) => {
          const clearedMarkets: Record<string, MarketTicker> = {};
          for (const [k, m] of Object.entries(s.markets)) {
            clearedMarkets[k] = { ...m, bestBid: 0, bestAsk: 0 };
          }
          return {
            status: 'reconnecting',
            statusReason: reason,
            topQuote: null,
            orderBook: null,
            markets: clearedMarkets,
          };
        });
      },

      onMarkets: (incoming, replace = false) => {
        if (get().feedSession !== nextSession) return;
        const cur = get();
        const nextMarkets = replace ? { ...incoming } : { ...cur.markets, ...incoming };

        // If current activeCoin is unsupported in the replaced market universe, auto-switch (P1-02)
        let nextCoin = cur.activeCoin;
        let coinChanged = false;
        if (replace && Object.keys(nextMarkets).length > 0 && !nextMarkets[cur.activeCoin]) {
          nextCoin = nextMarkets.BTC ? 'BTC' : Object.keys(nextMarkets)[0]!;
          coinChanged = nextCoin !== cur.activeCoin;
        }

        if (coinChanged) {
          const cached =
            cur.candleBuffers[bufferKey(cur.effectiveFeed, nextCoin, cur.activeTimeframe)] ?? [];
          set({
            markets: nextMarkets,
            activeCoin: nextCoin,
            orderBook: null,
            topQuote: null,
            trades: [],
            candles: cached,
            latestCandle: cached[cached.length - 1] ?? null,
            candleVersion: cur.candleVersion + 1,
          });
          controller.subscribeMarket(nextCoin, cur.activeTimeframe);
        } else {
          set({ markets: nextMarkets });
        }
      },

      onMarkPrices: (marks) => {
        if (get().feedSession !== nextSession) return;
        const state = get();
        const feed = state.effectiveFeed;

        // Note: REST mark updates alone NEVER unpause live execution while WS quotes are silent (P1-05)

        set((s) => {
          const updated = { ...s.markets };
          let changed = false;
          for (const [coin, mark] of Object.entries(marks)) {
            const prev = updated[coin];
            if (prev && prev.markPrice !== mark && mark > 0) {
              const change24hPct =
                prev.prevDayPrice > 0
                  ? ((mark - prev.prevDayPrice) / prev.prevDayPrice) * 100
                  : prev.change24hPct;
              updated[coin] = { ...prev, markPrice: mark, change24hPct };
              changed = true;
            }
          }
          return changed ? { markets: updated } : s;
        });

        // Mark-driven liquidations and TP/SL evaluation across ALL held coins independent of active tab (P1-06)
        const paper = usePaperStore.getState();
        const ledger = paper.accounts[feed];
        const builderFeeBps = useBrandStore.getState().builderFeeBps;
        const marketsNow = get().markets;
        const activeQuote = get().topQuote;

        for (const coin of Object.keys(ledger.positions)) {
          const markPx = marks[coin];
          if (markPx !== undefined && markPx > 0) {
            const quoteForCoin =
              activeQuote && activeQuote.coin === coin
                ? { bestBid: activeQuote.bestBid, bestAsk: activeQuote.bestAsk }
                : {
                    bestBid: marketsNow[coin]?.bestBid || markPx,
                    bestAsk: marketsNow[coin]?.bestAsk || markPx,
                  };
            paper.processMarkTick(feed, coin, markPx, builderFeeBps, quoteForCoin);
          }
        }
      },

      onMids: (mids) => {
        if (get().feedSession !== nextSession) return;
        // Update exchange midPrice only — NEVER overwrite authoritative markPrice! (P1-06)
        set((s) => {
          const updated = { ...s.markets };
          let changed = false;
          for (const [coin, mid] of Object.entries(mids)) {
            const prev = updated[coin];
            if (prev && prev.midPrice !== mid && mid > 0) {
              updated[coin] = { ...prev, midPrice: mid };
              changed = true;
            }
          }
          return changed ? { markets: updated } : s;
        });
      },

      onTopQuote: (quote) => {
        if (get().feedSession !== nextSession) return;
        const state = get();
        // Reject quote for wrong symbol (P1-02)
        if (quote.coin !== state.activeCoin) return;

        set((s) => {
          const prevMarket = s.markets[quote.coin];
          const nextMarkets = prevMarket
            ? {
                ...s.markets,
                [quote.coin]: {
                  ...prevMarket,
                  bestBid: quote.bestBid > 0 ? quote.bestBid : prevMarket.bestBid,
                  bestAsk: quote.bestAsk > 0 ? quote.bestAsk : prevMarket.bestAsk,
                },
              }
            : s.markets;
          return { topQuote: quote, markets: nextMarkets };
        });

        // Executable quote matching for resting limit orders (P1-14, P2-08)
        const feed = get().effectiveFeed;
        const paper = usePaperStore.getState();
        if (paper.accounts[feed].openOrders.some((o) => o.coin === quote.coin)) {
          paper.processQuoteTick(
            feed,
            quote.coin,
            quote.bestBid,
            quote.bestAsk,
            quote.bestBidSize,
            quote.bestAskSize,
          );
        }
      },

      onOrderBook: (book) => {
        if (get().feedSession !== nextSession) return;
        // Reject book for wrong symbol (P1-02); keep L2 snapshot authoritative (P1-03)
        if (book.coin !== get().activeCoin) return;
        set({ orderBook: book });
      },

      onTrades: (coin, incoming, replace) => {
        if (get().feedSession !== nextSession) return;
        if (coin !== get().activeCoin) return;
        const latestTrade = incoming[incoming.length - 1];
        set((s) => {
          const nextTrades = replace
            ? incoming.slice(0, 60)
            : [...incoming.slice().reverse(), ...s.trades].slice(0, 60);
          const prevMarket = s.markets[coin];
          const nextMarkets =
            prevMarket && latestTrade && latestTrade.price > 0
              ? {
                  ...s.markets,
                  [coin]: { ...prevMarket, lastPrice: latestTrade.price },
                }
              : s.markets;
          return { trades: nextTrades, markets: nextMarkets };
        });
      },

      onCandlesSnapshot: (coin, timeframe, incoming) => {
        if (get().feedSession !== nextSession) return;
        const cur = get();
        // Strictly scope candles to active symbol & interval (P1-02, P1-04)
        if (coin !== cur.activeCoin || timeframe !== cur.activeTimeframe) return;

        const key = bufferKey(cur.effectiveFeed, coin, timeframe);
        const existing = cur.candleBuffers[key] ?? [];
        // Merge snapshot with any newer WS bars without clobbering fresh ticks (P2-07)
        const merged = mergeCandleSnapshotWithLive(existing, incoming);
        set((s) => ({
          candleBuffers: { ...s.candleBuffers, [key]: merged },
          candles: merged,
          latestCandle: merged[merged.length - 1] ?? null,
          candleVersion: s.candleVersion + 1,
        }));
      },

      onCandleUpdate: (coin, timeframe, candle) => {
        if (get().feedSession !== nextSession) return;
        const cur = get();
        if (coin !== cur.activeCoin || timeframe !== cur.activeTimeframe) return;

        const key = bufferKey(cur.effectiveFeed, coin, timeframe);
        const merged = upsertCandleBar(cur.candleBuffers[key] ?? cur.candles, candle);
        set((s) => ({
          candleBuffers: { ...s.candleBuffers, [key]: merged },
          candles: merged,
          latestCandle: candle,
        }));
      },
    });
  },

  setFeedMode: (mode) => {
    get().startFeed(mode);
  },

  setActiveCoin: (coin) => {
    const cur = get();
    if (coin === cur.activeCoin) return;
    // Refuse selecting an unsupported symbol once the current feed universe has loaded (P1-02)
    if (Object.keys(cur.markets).length > 0 && !cur.markets[coin]) return;

    const cached = cur.candleBuffers[bufferKey(cur.effectiveFeed, coin, cur.activeTimeframe)] ?? [];
    set({
      activeCoin: coin,
      orderBook: null,
      topQuote: null,
      trades: [],
      candles: cached,
      latestCandle: cached[cached.length - 1] ?? null,
      candleVersion: cur.candleVersion + 1,
    });
    controller.subscribeMarket(coin, cur.activeTimeframe);
  },

  setActiveTimeframe: (tf) => {
    const cur = get();
    if (tf === cur.activeTimeframe) return;
    const cached = cur.candleBuffers[bufferKey(cur.effectiveFeed, cur.activeCoin, tf)] ?? [];
    set({
      activeTimeframe: tf,
      candles: cached,
      latestCandle: cached[cached.length - 1] ?? null,
      candleVersion: cur.candleVersion + 1,
    });
    controller.subscribeMarket(cur.activeCoin, tf);
  },

  stopFeed: () => {
    set((s) => ({ feedSession: s.feedSession + 1 }));
    controller.stop();
  },
}));
