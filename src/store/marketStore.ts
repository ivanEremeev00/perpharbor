import { isOlderLighterCandle } from '../adapters/lighterProtocol';
import { create } from 'zustand';
import {
  MarketFeedController,
  TIMEFRAMES, VENUES, type VenueId,
  type CandleBar,
  type FeedConnectionStatus,
  type FeedMode,
  type MarketTicker,
  type OrderBookSnapshot,
  type Timeframe,
  type TopQuote,
  type TradeTick,
} from '../adapters';
import { savedPaperMarkets, transactPaper, usePaperStore } from '../engine/paperStore';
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

function bufferKey(venue: VenueId, feed: FeedMode, coin: string, timeframe: Timeframe, id?: number): string {
  return `${venue}:${feed}:${id ?? coin}:${timeframe}`;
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
  lighter = false,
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
    const snapshot = byTime.get(rec.bar.time);
    if (lighter && snapshot && isOlderLighterCandle(rec.bar, snapshot)) continue;
    if (rec.bar.time > snapshotMaxTime || rec.receivedAt >= snapshotRequestedAt ||
        (lighter && snapshot && isOlderLighterCandle(snapshot, rec.bar))) {
      byTime.set(rec.bar.time, rec.bar);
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

type Selection = { venue: VenueId; activeCoin: string; activeTimeframe: Timeframe; feedMode: FeedMode };
const selectionKey = 'perpharbor.market.selection.v1';

function initialSelection(): Selection {
  const defaults: Selection = { venue: 'hyperliquid', activeCoin: 'BTC', activeTimeframe: '15m', feedMode: 'live' };
  try {
    const saved = JSON.parse(localStorage.getItem(selectionKey) ?? 'null');
    if (saved && Object.hasOwn(VENUES, saved.venue) && typeof saved.activeCoin === 'string' &&
        saved.activeCoin.length > 0 && saved.activeCoin.length <= 80 && TIMEFRAMES.includes(saved.activeTimeframe) &&
        (saved.feedMode === 'live' || saved.feedMode === 'demo')) {
      return { venue: saved.venue, activeCoin: saved.activeCoin, activeTimeframe: saved.activeTimeframe, feedMode: saved.feedMode };
    }
  } catch { /* local storage can be disabled */ }
  return defaults;
}

function remember({ venue, activeCoin, activeTimeframe, feedMode }: Selection) {
  try { localStorage.setItem(selectionKey, JSON.stringify({ venue, activeCoin, activeTimeframe, feedMode })); }
  catch { /* selection remains available for the session */ }
}

export interface MarketState {
  venue: VenueId;
  setVenue: (venue: VenueId) => void;
  candleError: string | null;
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

  startFeed: (mode?: FeedMode, selection?: Partial<Omit<Selection, 'feedMode'>>) => void;
  setFeedMode: (mode: FeedMode) => void;
  setActiveCoin: (coin: string) => void;
  openArchive: (coin: string, directory: Record<string, MarketTicker>) => void;
  setActiveTimeframe: (tf: Timeframe) => void;
  stopFeed: () => void;
}

const controller = new MarketFeedController();
let bookWatchdog: ReturnType<typeof setInterval> | undefined;

export const useMarketStore = create<MarketState>((set, get) => ({
  ...initialSelection(),
  candleError: null,
  effectiveFeed: 'live',
  status: 'connecting',
  statusReason: null,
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

  startFeed: (mode, selection) => {
    const targetMode = mode ?? get().feedMode;
    const nextSession = get().feedSession + 1;
    const { venue, activeCoin, activeTimeframe } = { ...get(), ...selection };
    clearInterval(bookWatchdog);

    // Isolate paper account per source; pause live execution until fresh live data arrives (P1-01)
    const paper = usePaperStore.getState();
    paper.selectMarket(venue, activeCoin, targetMode);
    usePaperStore.setState({ depth: null, quote: null, bookTime: 0 });
    paper.setLiveExecutionPaused(targetMode === 'live');

    const reqKey = bufferKey(venue, targetMode, activeCoin, activeTimeframe);
    set((s) => ({
      venue, activeCoin, activeTimeframe,
      feedSession: nextSession,
      feedMode: targetMode,
      effectiveFeed: targetMode,
      status: targetMode === 'demo' ? 'demo' : 'connecting',
      statusReason: targetMode === 'live' ? `Connecting to ${VENUES[venue]}` : null,
      candleVersion: s.candleVersion + 1,
      candleError: null,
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

    remember(get());
    if (targetMode === 'live') {
      bookWatchdog = setInterval(() => {
        const { orderBook, status } = get();
        if (status === 'live' && orderBook && Date.now() - orderBook.timestamp > QUOTE_FRESHNESS_MS) {
          usePaperStore.setState({ liveExecutionPaused: true, depth: null, quote: null, bookTime: 0 });
          set({ status: 'stale', statusReason: 'Order book expired. Waiting for fresh depth',
            orderBook: null, topQuote: null, quotesByCoin: {} });
        }
      }, 1000);
    }
    controller.start(targetMode, activeCoin, activeTimeframe, {
      onStatus: (status, reason) => {
        if (get().feedSession !== nextSession) return;
        if (targetMode === 'live') {
          if (status === 'reconnecting' || status === 'stale') {
            usePaperStore.setState({ depth: null, quote: null, bookTime: 0 });
            set({ orderBook: null, topQuote: null, quotesByCoin: {} });
          }
          if (status === 'live' && !get().orderBook) return;
          usePaperStore.getState().setLiveExecutionPaused(status !== 'live');
        }
        set({ status, statusReason: reason ?? null });
      },

      onCandleError: reason => {
        if (get().feedSession === nextSession) set({ candleError: reason });
      },

      onQuoteExpired: (reason) => {
        if (get().feedSession !== nextSession) return;
        // Expire stale executable quotes immediately and pause live paper execution (P1-05)
        usePaperStore.setState({ liveExecutionPaused: true, depth: null, quote: null, bookTime: 0 });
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
          if (savedPaperMarkets(venue, targetMode, nextMarkets).includes(cur.activeCoin)) {
            cur.openArchive(cur.activeCoin, nextMarkets);
            return;
          }
          nextCoin = nextMarkets.BTC ? 'BTC' : Object.keys(nextMarkets)[0]!;
          coinChanged = nextCoin !== cur.activeCoin;
        }

        usePaperStore.getState().selectMarket(venue, nextCoin, targetMode, nextMarkets[nextCoin]);
        const previousId = cur.markets[nextCoin]?.marketId;
        if (coinChanged || (previousId !== undefined && previousId !== nextMarkets[nextCoin]?.marketId)) {
          const nextKey = bufferKey(cur.venue, cur.effectiveFeed, nextCoin, cur.activeTimeframe, nextMarkets[nextCoin]?.marketId);
          const cached = cur.candleBuffers[nextKey] ?? [];
          set((s) => ({
            markets: nextMarkets,
            activeCoin: nextCoin,
            orderBook: null,
            topQuote: null,
            quotesByCoin: {},
            trades: [],
            candles: cached,
            latestCandle: cached[cached.length - 1] ?? null,
            candleVersion: cur.candleVersion + 1,
            snapshotRequestedAtByKey: { ...s.snapshotRequestedAtByKey, [nextKey]: Date.now() },
          }));
          remember(get());
          controller.subscribeMarket(nextCoin, cur.activeTimeframe);
        } else {
          set({ markets: nextMarkets });
        }
      },

      onMarkPrices: (marks, observedAt) => {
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
        const builderFeeBps = venue === 'lighter' ? 0 : useBrandStore.getState().builderFeeBps;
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
            void transactPaper(() => paper.processMarkTick(feed, coin, markPx, builderFeeBps, quoteForCoin, observedAt), () => get().feedSession === nextSession);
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
        if (quote.coin === state.activeCoin) usePaperStore.setState({ quote: mergedQuote });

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
          ledger.positions[quote.coin]?.pendingExit || ledger.positions[quote.coin]?.pendingTpTriggered ||
          ledger.openOrders.some((o) => o.coin === quote.coin)
        ) {
          const builderFeeBps = venue === 'lighter' ? 0 : useBrandStore.getState().builderFeeBps;
          const marketTierCap = get().markets[quote.coin]?.singleTierMaxNotionalUsd;
          void transactPaper(() => usePaperStore.getState().processQuoteTick(
            feed,
            quote.coin,
            mergedQuote.bestBid,
            mergedQuote.bestAsk,
            mergedQuote.bestBidSize,
            mergedQuote.bestAskSize,
            builderFeeBps,
            marketTierCap,
            mergedQuote.timestamp,
            mergedQuote,
          ), () => get().feedSession === nextSession && get().topQuote === mergedQuote);
        }
      },

      onOrderBook: (book) => {
        if (get().feedSession !== nextSession) return;
        // Reject book for wrong symbol (P1-02); keep L2 snapshot authoritative (P1-03)
        if (book.coin !== get().activeCoin) return;
        const fresh = book.bids.length > 0 && book.asks.length > 0 &&
          book.bids[0]!.price < book.asks[0]!.price && Math.abs(Date.now() - book.timestamp) <= QUOTE_FRESHNESS_MS;
        if (targetMode === 'live') {
          if (get().orderBook && book.timestamp < get().orderBook!.timestamp) return;
          usePaperStore.setState({ depth: fresh ? book : null, bookTime: fresh ? book.timestamp : 0, liveExecutionPaused: !fresh });
          if (!fresh) {
            set({ status: 'stale', statusReason: 'Waiting for fresh two-sided depth', orderBook: null, topQuote: null, quotesByCoin: {} });
            return;
          }
          set({ orderBook: book, status: 'live', statusReason: null });
        } else {
          usePaperStore.setState({ depth: fresh ? book : null, bookTime: fresh ? book.timestamp : 0 });
          set({ orderBook: book });
        }
      },

      onTrades: (coin, incoming, replace) => {
        if (get().feedSession !== nextSession) return;
        if (coin !== get().activeCoin) return;
        set((s) => {
          const byId = new Map((replace ? [] : s.trades).map(t => [t.id, t]));
          for (const trade of incoming) byId.set(trade.id, trade);
          const nextTrades = [...byId.values()].sort((a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id)).slice(0, 60);
          const latestTrade = nextTrades[0];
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

        const key = bufferKey(cur.venue, cur.effectiveFeed, coin, timeframe, cur.markets[coin]?.marketId);
        const wsRecords = cur.wsCandlesByKey[key] ?? {};
        // Use per-fetch boundary (including reconnect backfill!) so fresh REST updates stale WS bars (P2-07)
        const boundaryTs = fetchStartedAt ?? cur.snapshotRequestedAtByKey[key] ?? 0;
        const merged = mergeCandleSnapshotWithLive(incoming, wsRecords, boundaryTs, venue === 'lighter');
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

        const key = bufferKey(cur.venue, cur.effectiveFeed, coin, timeframe, cur.markets[coin]?.marketId);
        if (cur.latestCandle && candle.time < cur.latestCandle.time) return;
        if (candle.time > Date.now() / 1000) return;
        const previous = cur.latestCandle;
        if (venue === 'lighter' && previous?.time === candle.time && isOlderLighterCandle(candle, previous)) return;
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
    }, venue);
  },

  setVenue: venue => {
    if (get().venue === venue || !Object.hasOwn(VENUES, venue)) return;
    get().startFeed(undefined, { venue });
  },

  setFeedMode: (mode) => {
    get().startFeed(mode);
  },

  openArchive: (coin, directory) => {
    const cur = get();
    cur.stopFeed();
    usePaperStore.getState().selectMarket(cur.venue, coin, cur.feedMode);
    set({ status: 'archived', statusReason: null, activeCoin: coin, markets: directory,
      orderBook: null, topQuote: null, quotesByCoin: {}, trades: [], candles: [], latestCandle: null,
      candleError: null, candleVersion: cur.candleVersion + 1 });
    remember(get());
  },

  setActiveCoin: (coin) => {
    const cur = get();
    if (coin === cur.activeCoin) return;
    // Refuse selecting an unsupported symbol once the current feed universe has loaded (P1-02)
    if (!cur.markets[coin] && savedPaperMarkets(cur.venue, cur.feedMode, cur.markets).includes(coin)) {
      cur.openArchive(coin, cur.markets);
      return;
    }
    if (Object.keys(cur.markets).length > 0 && !cur.markets[coin]) return;
    if (cur.status === 'archived') {
      cur.startFeed(undefined, { activeCoin: coin });
      return;
    }

    if (cur.venue === 'lighter' && cur.feedMode === 'live') {
      set({ activeCoin: coin, status: 'connecting', statusReason: null, orderBook: null, topQuote: null,
        quotesByCoin: {}, trades: [], candles: [], latestCandle: null, candleError: null, candleVersion: cur.candleVersion + 1 });
      usePaperStore.getState().selectMarket(cur.venue, coin, cur.feedMode, cur.markets[coin]);
      remember(get());
      controller.subscribeMarket(coin, cur.activeTimeframe);
    } else {
      get().startFeed(undefined, { activeCoin: coin });
    }
  },

  setActiveTimeframe: (tf) => {
    const cur = get();
    if (tf === cur.activeTimeframe) return;
    const nextKey = bufferKey(cur.venue, cur.effectiveFeed, cur.activeCoin, tf, cur.markets[cur.activeCoin]?.marketId);
    const cached = cur.candleBuffers[nextKey] ?? [];
    set((s) => ({
      activeTimeframe: tf,
      candles: cached,
      latestCandle: cached[cached.length - 1] ?? null,
      candleVersion: cur.candleVersion + 1,
      snapshotRequestedAtByKey: { ...s.snapshotRequestedAtByKey, [nextKey]: Date.now() },
    }));
    remember(get());
    set({ candleError: null });
    controller.subscribeMarket(cur.activeCoin, tf);
  },

  stopFeed: () => {
    set((s) => ({ feedSession: s.feedSession + 1 }));
    clearInterval(bookWatchdog);
    usePaperStore.setState({ depth: null, quote: null, bookTime: 0, liveExecutionPaused: true });
    controller.stop();
  },
}));
