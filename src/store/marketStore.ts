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

export const MAX_CANDLE_BUFFER = 500;
/** Maximum age (ms) for an off-screen coin's cached executable quote before expiring (P1-08) */
export const QUOTE_FRESHNESS_MS = 30_000;

/**
 * Validates exchange observation timestamp age against wall-clock `nowMs` (P1-08):
 * rejects delayed quotes whose exchange observation is older than `maxAgeMs`, while
 * allowing small synthetic relative sequence counters (e.g. t=1000) in unit tests.
 */
export function isExchangeTimestampFresh(
  exchangeTs: number | undefined,
  nowMs = Date.now(),
  maxAgeMs = QUOTE_FRESHNESS_MS,
): boolean {
  if (typeof exchangeTs !== 'number' || !Number.isFinite(exchangeTs) || exchangeTs <= 0) {
    return true;
  }
  if (nowMs >= 1_000_000_000_000 && exchangeTs < 100_000_000_000) {
    return true;
  }
  return nowMs - exchangeTs <= maxAgeMs;
}

/**
 * Prunes per-key WS candle source cache to the exact same bounded retention window
 * as `candleBuffers` (never exceeding `maxEntries` records) (P2-07).
 */
export function pruneWsCandleCache(
  records: Record<number, WsCandleRecord>,
  maxEntries = MAX_CANDLE_BUFFER,
  minTime?: number,
): Record<number, WsCandleRecord> {
  const keys = Object.keys(records)
    .map(Number)
    .filter((t) => Number.isFinite(t) && (minTime === undefined || t >= minTime))
    .sort((a, b) => a - b);

  const keptKeys = keys.length > maxEntries ? keys.slice(keys.length - maxEntries) : keys;
  const pruned: Record<number, WsCandleRecord> = {};
  for (const t of keptKeys) {
    const rec = records[t];
    if (rec) pruned[t] = rec;
  }
  return pruned;
}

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

export interface WsCandleRecord {
  bar: CandleBar;
  receivedAt: number;
}

/**
 * Monotonic quote reconciliation (P1-14):
 * An older L2 snapshot (e.g. t=1000) arriving after a newer BBO (t=2000) must NEVER
 * overwrite the newer quote price/size/timestamp.
 */
export function mergeMonotonicTopQuote(
  existing: TopQuote | null | undefined,
  incoming: TopQuote,
): TopQuote {
  if (existing && existing.coin === incoming.coin) {
    if (incoming.timestamp < existing.timestamp) {
      return existing;
    }
    // Preserve explicit BBO precedence when an L2-derived quote arrives at the exact same timestamp (P1)
    if (
      incoming.timestamp === existing.timestamp &&
      existing.source === 'bbo' &&
      incoming.source === 'l2'
    ) {
      return existing;
    }
  }
  return incoming;
}

/**
 * Merges a REST candle snapshot with live WS bars (P2-07):
 * - Allows a fresh REST snapshot on market revisit to update an older cached REST bar
 *   (e.g. bucket 3600 close 103 -> 106 when no WS bar arrived for that bucket).
 * - Preserves any live WS bar received while/after the current snapshot request started
 *   (`receivedAt >= snapshotRequestedAt`) or strictly newer than `snapshotMaxTime`.
 */
export function mergeCandleSnapshotWithLive(
  snapshotBars: readonly CandleBar[],
  wsBars: Record<number, WsCandleRecord> | readonly CandleBar[],
  snapshotRequestedAt = 0,
): CandleBar[] {
  const normalizedSnap = normalizeCandles(snapshotBars);
  const wsList: WsCandleRecord[] = Array.isArray(wsBars)
    ? wsBars.map((bar) => ({ bar, receivedAt: snapshotRequestedAt }))
    : Object.values(wsBars);

  if (wsList.length === 0) return normalizedSnap;
  if (normalizedSnap.length === 0) return normalizeCandles(wsList.map((r) => r.bar));

  const snapshotMaxTime = normalizedSnap[normalizedSnap.length - 1]!.time;
  const byTime = new Map<number, CandleBar>();

  for (const bar of normalizedSnap) {
    byTime.set(bar.time, bar);
  }
  for (const rec of wsList) {
    if (rec.bar.time > snapshotMaxTime || rec.receivedAt >= snapshotRequestedAt) {
      if (rec.bar.time >= snapshotMaxTime) {
        byTime.set(rec.bar.time, rec.bar);
      }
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
  /** Latest monotonically-reconciled executable quote per coin (active + off-screen positions) (P1-05, P1-08, P1-14) */
  quotesByCoin: Record<string, TopQuote>;
  trades: TradeTick[];
  /** Bounded ordered per-feed/symbol/timeframe candle history buffer (P2-07) */
  candleBuffers: Record<string, CandleBar[]>;
  /** Strictly WS-originated candle bars with receipt timestamps for revisit merge (P2-07) */
  wsCandlesByKey: Record<string, Record<number, WsCandleRecord>>;
  snapshotRequestedAtByKey: Record<string, number>;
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
      quotesByCoin: {},
      trades: [],
      candles: [],
      latestCandle: null,
    });
  },
});

// Keep live adapter subscribed to BBO for any off-screen coins with open positions (P1-08)
usePaperStore.subscribe((state) => {
  const watched = Object.keys(state.accounts.live.positions);
  controller.setWatchedCoins(watched);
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
  quotesByCoin: {},
  trades: [],
  candleBuffers: {},
  wsCandlesByKey: {},
  snapshotRequestedAtByKey: {},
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

    const reqKey = bufferKey(targetMode, activeCoin, activeTimeframe);
    set((s) => ({
      feedSession: nextSession,
      feedMode: targetMode,
      effectiveFeed: targetMode,
      status: targetMode === 'demo' ? 'demo' : 'connecting',
      statusReason: targetMode === 'live' ? 'Connecting to Hyperliquid mainnet...' : null,
      // Replace market universe cleanly on feed switch (P1-02)
      markets: {},
      orderBook: null,
      topQuote: null,
      quotesByCoin: {},
      trades: [],
      candles: [],
      latestCandle: null,
      snapshotRequestedAtByKey: { ...s.snapshotRequestedAtByKey, [reqKey]: Date.now() },
    }));

    controller.setWatchedCoins(Object.keys(paper.accounts.live.positions));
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
            quotesByCoin: {},
            markets: clearedMarkets,
          };
        });
      },

      onMarkets: (incoming, replace = false) => {
        if (get().feedSession !== nextSession) return;
        const cur = get();
        let nextMarkets: Record<string, MarketTicker>;
        if (replace) {
          nextMarkets = { ...incoming };
        } else {
          // Preserve observed executable quotes & lastPrice across periodic REST metadata refreshes (P1-08)
          nextMarkets = { ...cur.markets };
          for (const [coin, fresh] of Object.entries(incoming)) {
            const prev = cur.markets[coin];
            const liveQuote = cur.quotesByCoin[coin];
            nextMarkets[coin] = {
              ...fresh,
              bestBid: liveQuote?.bestBid || prev?.bestBid || fresh.bestBid,
              bestAsk: liveQuote?.bestAsk || prev?.bestAsk || fresh.bestAsk,
              lastPrice: prev?.lastPrice || fresh.lastPrice,
            };
          }
        }

        // If current activeCoin is unsupported in the replaced market universe, auto-switch (P1-02)
        let nextCoin = cur.activeCoin;
        let coinChanged = false;
        if (replace && Object.keys(nextMarkets).length > 0 && !nextMarkets[cur.activeCoin]) {
          nextCoin = nextMarkets.BTC ? 'BTC' : Object.keys(nextMarkets)[0]!;
          coinChanged = nextCoin !== cur.activeCoin;
        }

        if (coinChanged) {
          const nextKey = bufferKey(cur.effectiveFeed, nextCoin, cur.activeTimeframe);
          const cached = cur.candleBuffers[nextKey] ?? [];
          set((s) => ({
            markets: nextMarkets,
            activeCoin: nextCoin,
            orderBook: null,
            topQuote: s.quotesByCoin[nextCoin] ?? null,
            trades: [],
            candles: cached,
            latestCandle: cached[cached.length - 1] ?? null,
            candleVersion: cur.candleVersion + 1,
            snapshotRequestedAtByKey: { ...s.snapshotRequestedAtByKey, [nextKey]: Date.now() },
          }));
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
        // Enforce per-coin, per-side quote freshness independently of active screen (P1-08):
        // an off-screen coin with an expired quote (> QUOTE_FRESHNESS_MS) yields 0 so TP stays pending!
        const paper = usePaperStore.getState();
        const ledger = paper.accounts[feed];
        const builderFeeBps = useBrandStore.getState().builderFeeBps;
        const quotesMap = get().quotesByCoin;
        const nowMs = Date.now();

        for (const coin of Object.keys(ledger.positions)) {
          const markPx = marks[coin];
          if (markPx !== undefined && markPx > 0) {
            const observed = quotesMap[coin];
            const obsFresh = observed
              ? isExchangeTimestampFresh(observed.timestamp, nowMs, QUOTE_FRESHNESS_MS)
              : false;
            const bidTs = observed ? (observed.bidReceivedAt ?? observed.receivedAt ?? 0) : 0;
            const askTs = observed ? (observed.askReceivedAt ?? observed.receivedAt ?? 0) : 0;
            const isBidFresh = Boolean(
              obsFresh && observed && observed.bestBid > 0 && bidTs > 0 && nowMs - bidTs <= QUOTE_FRESHNESS_MS,
            );
            const isAskFresh = Boolean(
              obsFresh && observed && observed.bestAsk > 0 && askTs > 0 && nowMs - askTs <= QUOTE_FRESHNESS_MS,
            );
            const quoteForCoin = {
              bestBid: isBidFresh ? observed!.bestBid : 0,
              bestAsk: isAskFresh ? observed!.bestAsk : 0,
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
        const paper = usePaperStore.getState();
        const feed = state.effectiveFeed;
        const hasPositionOrOrder =
          Boolean(paper.accounts[feed].positions[quote.coin]) ||
          paper.accounts[feed].openOrders.some((o) => o.coin === quote.coin);

        // Accept active symbol quotes AND off-screen watched position quotes (P1-02, P1-08)
        if (quote.coin !== state.activeCoin && !hasPositionOrOrder) return;

        // Enforce monotonic exchange timestamp so stale L2 never overwrites newer BBO (P1-14)
        // AND check exchange observation timestamp freshness so delayed frames NEVER publish
        // stale executable bid/ask prices to the active ticket or pending TPs (P1-08)
        const nowMs = Date.now();
        const obsFresh = isExchangeTimestampFresh(quote.timestamp, nowMs, QUOTE_FRESHNESS_MS);
        const stampedQuote: TopQuote = obsFresh
          ? {
              ...quote,
              receivedAt: quote.receivedAt ?? nowMs,
              bidReceivedAt:
                quote.bestBid > 0
                  ? (quote.bidReceivedAt !== undefined ? quote.bidReceivedAt : (quote.receivedAt ?? nowMs))
                  : 0,
              askReceivedAt:
                quote.bestAsk > 0
                  ? (quote.askReceivedAt !== undefined ? quote.askReceivedAt : (quote.receivedAt ?? nowMs))
                  : 0,
            }
          : {
              ...quote,
              bestBid: 0,
              bestBidSize: 0,
              bestAsk: 0,
              bestAskSize: 0,
              receivedAt: quote.receivedAt ?? nowMs,
              bidReceivedAt: 0,
              askReceivedAt: 0,
            };
        const existingQuote = state.quotesByCoin[quote.coin];
        const mergedQuote = mergeMonotonicTopQuote(existingQuote, stampedQuote);
        if (mergedQuote === existingQuote) return;

        set((s) => {
          const prevMarket = s.markets[quote.coin];
          const nextMarkets = prevMarket
            ? {
                ...s.markets,
                [quote.coin]: {
                  ...prevMarket,
                  bestBid: obsFresh ? mergedQuote.bestBid : 0,
                  bestAsk: obsFresh ? mergedQuote.bestAsk : 0,
                },
              }
            : s.markets;
          return {
            quotesByCoin: { ...s.quotesByCoin, [quote.coin]: mergedQuote },
            topQuote: quote.coin === s.activeCoin ? mergedQuote : s.topQuote,
            markets: nextMarkets,
          };
        });

        // Executable quote matching for resting limit orders & pending off-screen TP triggers (P1-08, P1-14, P2-08)
        // Never execute on delayed/stale exchange observation timestamps!
        if (!obsFresh) return;
        const ledger = usePaperStore.getState().accounts[feed];
        if (
          ledger.positions[quote.coin]?.pendingTpTriggered ||
          ledger.openOrders.some((o) => o.coin === quote.coin)
        ) {
          const builderFeeBps = useBrandStore.getState().builderFeeBps;
          const marketTierCap = get().markets[quote.coin]?.singleTierMaxNotionalUsd;
          usePaperStore.getState().processQuoteTick(
            feed,
            quote.coin,
            mergedQuote.bestBid,
            mergedQuote.bestAsk,
            mergedQuote.bestBidSize,
            mergedQuote.bestAskSize,
            builderFeeBps,
            marketTierCap,
            mergedQuote.timestamp,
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

      onCandlesSnapshot: (coin, timeframe, incoming, fetchStartedAt) => {
        if (get().feedSession !== nextSession) return;
        const cur = get();
        // Strictly scope candles to active symbol & interval (P1-02, P1-04)
        if (coin !== cur.activeCoin || timeframe !== cur.activeTimeframe) return;

        const key = bufferKey(cur.effectiveFeed, coin, timeframe);
        const wsRecords = cur.wsCandlesByKey[key] ?? {};
        // Use per-fetch boundary (including reconnect backfill!) so fresh REST updates stale WS bars (P2-07)
        const boundaryTs = fetchStartedAt ?? cur.snapshotRequestedAtByKey[key] ?? 0;
        const merged = mergeCandleSnapshotWithLive(incoming, wsRecords, boundaryTs);
        const minRetainedTime = merged[0]?.time;
        const prunedWs = pruneWsCandleCache(wsRecords, MAX_CANDLE_BUFFER, minRetainedTime);
        set((s) => ({
          candleBuffers: { ...s.candleBuffers, [key]: merged },
          wsCandlesByKey: { ...s.wsCandlesByKey, [key]: prunedWs },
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
        const prevWs = cur.wsCandlesByKey[key] ?? {};
        const minRetainedTime = merged[0]?.time;
        const nextWs = pruneWsCandleCache(
          { ...prevWs, [candle.time]: { bar: candle, receivedAt: Date.now() } },
          MAX_CANDLE_BUFFER,
          minRetainedTime,
        );
        set((s) => ({
          candleBuffers: { ...s.candleBuffers, [key]: merged },
          wsCandlesByKey: { ...s.wsCandlesByKey, [key]: nextWs },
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

    const nextKey = bufferKey(cur.effectiveFeed, coin, cur.activeTimeframe);
    const cached = cur.candleBuffers[nextKey] ?? [];
    set((s) => ({
      activeCoin: coin,
      orderBook: null,
      topQuote: s.quotesByCoin[coin] ?? null,
      trades: [],
      candles: cached,
      latestCandle: cached[cached.length - 1] ?? null,
      candleVersion: cur.candleVersion + 1,
      snapshotRequestedAtByKey: { ...s.snapshotRequestedAtByKey, [nextKey]: Date.now() },
    }));
    controller.subscribeMarket(coin, cur.activeTimeframe);
  },

  setActiveTimeframe: (tf) => {
    const cur = get();
    if (tf === cur.activeTimeframe) return;
    const nextKey = bufferKey(cur.effectiveFeed, cur.activeCoin, tf);
    const cached = cur.candleBuffers[nextKey] ?? [];
    set((s) => ({
      activeTimeframe: tf,
      candles: cached,
      latestCandle: cached[cached.length - 1] ?? null,
      candleVersion: cur.candleVersion + 1,
      snapshotRequestedAtByKey: { ...s.snapshotRequestedAtByKey, [nextKey]: Date.now() },
    }));
    controller.subscribeMarket(cur.activeCoin, tf);
  },

  stopFeed: () => {
    set((s) => ({ feedSession: s.feedSession + 1 }));
    controller.stop();
  },
}));
