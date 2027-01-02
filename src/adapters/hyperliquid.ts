import { isExchangeTimestampFresh } from './feedTime';
import { FeedCheckpoints } from './checkpoints';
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

export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';
export const HYPERLIQUID_WS_URL = 'wss://api.hyperliquid.xyz/ws';

interface HlUniverseAsset {
  isDelisted?: boolean;
  name: string;
  szDecimals?: number;
  maxLeverage?: number;
  marginTableId?: number;
}

interface HlMarginTierRaw {
  lowerBound?: string;
  maxLeverage?: number;
}

type HlMarginTableEntry = [number, { description?: string; marginTiers?: HlMarginTierRaw[] }];

interface HlAssetCtx {
  markPx?: string;
  midPx?: string | null;
  prevDayPx?: string;
  funding?: string;
  openInterest?: string;
  dayNtlVlm?: string;
}

interface HlCandleRaw {
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
  s?: string;
  i?: string;
}

interface HlL2LevelRaw {
  px: string;
  sz: string;
  n: number;
}

interface HlTradeRaw {
  coin: string;
  side: 'B' | 'A' | string;
  px: string;
  sz: string;
  time: number;
  tid?: number;
  hash?: string;
}

export type ParsedHlWsMessage =
  | { kind: 'allMids'; mids: Record<string, number> }
  | { kind: 'l2Book'; book: OrderBookSnapshot }
  | { kind: 'bbo'; quote: TopQuote }
  | {
      kind: 'activeAssetCtx';
      coin: string;
      markPrice: number;
      midPrice: number;
      prevDayPrice: number;
      fundingRate: number;
      openInterestUsd: number;
      volume24hUsd: number;
    }
  | { kind: 'trades'; trades: TradeTick[] }
  | { kind: 'candle'; coin: string; interval: string; candle: CandleBar }
  | { kind: 'ignore' };

function toNum(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function parseMetaAndAssetCtxs(payload: unknown): Record<string, MarketTicker> {
  if (!Array.isArray(payload) || payload.length < 2) return {};
  const meta = payload[0] as {
    universe?: HlUniverseAsset[];
    marginTables?: HlMarginTableEntry[];
  } | null;
  const ctxs = payload[1] as HlAssetCtx[] | null;
  if (!meta?.universe || !Array.isArray(meta.universe) || !Array.isArray(ctxs)) {
    return {};
  }

  // Parse Hyperliquid marginTables to determine each asset's exact first-tier upper bound (P1-07/P2)
  const singleTierCaps = new Map<number, number | null>();
  if (Array.isArray(meta.marginTables)) {
    for (const entry of meta.marginTables) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const [tableId, def] = entry;
      const tiers = def?.marginTiers;
      if (typeof tableId === 'number' && Array.isArray(tiers)) {
        if (tiers.length >= 2) {
          const secondLower = toNum(tiers[1]?.lowerBound);
          singleTierCaps.set(tableId, secondLower > 0 ? secondLower : null);
        } else {
          singleTierCaps.set(tableId, null);
        }
      }
    }
  }

  const result: Record<string, MarketTicker> = {};
  const len = Math.min(meta.universe.length, ctxs.length);
  for (let i = 0; i < len; i++) {
    const asset = meta.universe[i];
    const ctx = ctxs[i];
    if (!asset?.name || asset.isDelisted || !ctx) continue;

    const markPrice = toNum(ctx.markPx);
    const midPrice = toNum(ctx.midPx, markPrice) || markPrice;
    const prevDayPrice = toNum(ctx.prevDayPx, markPrice);
    if (markPrice <= 0) continue;

    const change24hPct = prevDayPrice > 0 ? ((markPrice - prevDayPrice) / prevDayPrice) * 100 : 0;
    const oiCoins = toNum(ctx.openInterest);
    const singleTierMaxNotionalUsd =
      typeof asset.marginTableId === 'number' && singleTierCaps.has(asset.marginTableId)
        ? (singleTierCaps.get(asset.marginTableId) ?? null)
        : undefined;

    result[asset.name] = {
      coin: asset.name,
      markPrice,
      midPrice,
      lastPrice: midPrice,
      bestBid: 0,
      bestAsk: 0,
      prevDayPrice,
      change24hPct,
      fundingRate: toNum(ctx.funding),
      openInterestUsd: oiCoins * markPrice,
      volume24hUsd: toNum(ctx.dayNtlVlm),
      maxLeverage: toNum(asset.maxLeverage, 20),
      szDecimals: toNum(asset.szDecimals, 2),
      singleTierMaxNotionalUsd,
    };
  }
  return result;
}

export function parseCandleSnapshot(payload: unknown): CandleBar[] {
  if (!Array.isArray(payload)) return [];
  const bars: CandleBar[] = [];
  for (const item of payload as HlCandleRaw[]) {
    if (!item || typeof item !== 'object') continue;
    const timeSec = Math.floor(toNum(item.t) / 1000);
    const open = toNum(item.o);
    const high = toNum(item.h);
    const low = toNum(item.l);
    const close = toNum(item.c);
    const volume = toNum(item.v);
    if (timeSec <= 0 || open <= 0 || close <= 0) continue;
    bars.push({ time: timeSec, open, high, low, close, volume });
  }
  bars.sort((a, b) => a.time - b.time);
  return bars;
}

function buildLevels(rawLevels: HlL2LevelRaw[], maxDepth = 16): OrderBookLevel[] {
  const levels: OrderBookLevel[] = [];
  let runningTotal = 0;
  for (const row of rawLevels.slice(0, maxDepth)) {
    const price = toNum(row.px);
    const size = toNum(row.sz);
    if (price <= 0 || size <= 0) continue;
    runningTotal += size;
    levels.push({
      price,
      size,
      total: runningTotal,
      orders: toNum(row.n, 1),
    });
  }
  return levels;
}

export function parseHlWsMessage(raw: unknown): ParsedHlWsMessage {
  let msg: Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { kind: 'ignore' };
    }
  } else if (raw && typeof raw === 'object') {
    msg = raw as Record<string, unknown>;
  } else {
    return { kind: 'ignore' };
  }

  const channel = msg.channel;
  const data = msg.data as Record<string, unknown> | unknown[] | undefined;

  if (channel === 'allMids' && data && typeof data === 'object' && !Array.isArray(data)) {
    const rawMids = (data as { mids?: Record<string, string> }).mids;
    if (!rawMids || typeof rawMids !== 'object') return { kind: 'ignore' };
    const mids: Record<string, number> = {};
    for (const [coin, pxStr] of Object.entries(rawMids)) {
      const px = toNum(pxStr);
      if (px > 0) mids[coin] = px;
    }
    return { kind: 'allMids', mids };
  }

  if (channel === 'activeAssetCtx' && data && typeof data === 'object' && !Array.isArray(data)) {
    const payload = data as { coin?: string; ctx?: HlAssetCtx };
    if (!payload.coin || !payload.ctx) return { kind: 'ignore' };
    const markPrice = toNum(payload.ctx.markPx);
    if (markPrice <= 0) return { kind: 'ignore' };
    const midPrice = toNum(payload.ctx.midPx, markPrice) || markPrice;
    const prevDayPrice = toNum(payload.ctx.prevDayPx, markPrice);
    const oiCoins = toNum(payload.ctx.openInterest);
    return {
      kind: 'activeAssetCtx',
      coin: payload.coin,
      markPrice,
      midPrice,
      prevDayPrice,
      fundingRate: toNum(payload.ctx.funding),
      openInterestUsd: oiCoins * markPrice,
      volume24hUsd: toNum(payload.ctx.dayNtlVlm),
    };
  }

  if (channel === 'l2Book' && data && typeof data === 'object' && !Array.isArray(data)) {
    const bookData = data as {
      coin?: string;
      time?: number;
      levels?: [HlL2LevelRaw[], HlL2LevelRaw[]];
    };
    if (typeof bookData.time !== 'number' || !Number.isSafeInteger(bookData.time) || bookData.time <= 0 || !bookData.coin || !Array.isArray(bookData.levels) || bookData.levels.length < 2) {
      return { kind: 'ignore' };
    }
    const bids = buildLevels(bookData.levels[0] ?? []);
    const asks = buildLevels(bookData.levels[1] ?? []);
    const bestBid = bids[0]?.price ?? 0;
    const bestAsk = asks[0]?.price ?? 0;
    const midPrice = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : bestBid || bestAsk;
    const spread = bestBid > 0 && bestAsk > 0 ? Math.max(0, bestAsk - bestBid) : 0;
    const spreadPct = midPrice > 0 ? (spread / midPrice) * 100 : 0;
    return {
      kind: 'l2Book',
      book: {
        coin: bookData.coin,
        bids,
        asks,
        spread,
        spreadPct,
        midPrice,
        timestamp: bookData.time,
      },
    };
  }

  if (channel === 'bbo' && data && typeof data === 'object' && !Array.isArray(data)) {
    const bboData = data as {
      coin?: string;
      time?: number;
      bbo?: [HlL2LevelRaw | null, HlL2LevelRaw | null];
    };
    if (typeof bboData.time !== 'number' || !Number.isSafeInteger(bboData.time) || bboData.time <= 0 || !bboData.coin || !Array.isArray(bboData.bbo) || bboData.bbo.length < 2) {
      return { kind: 'ignore' };
    }
    const rawBid = bboData.bbo[0];
    const rawAsk = bboData.bbo[1];
    const bestBid = rawBid ? toNum(rawBid.px) : 0;
    const bestBidSize = rawBid ? toNum(rawBid.sz) : 0;
    const bestAsk = rawAsk ? toNum(rawAsk.px) : 0;
    const bestAskSize = rawAsk ? toNum(rawAsk.sz) : 0;

    // Publish even when both sides are null ([null, null]) so withdrawn quotes clear BOTH sides (P1-05)
    const midPrice = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : bestBid || bestAsk;
    const spread = bestBid > 0 && bestAsk > 0 ? Math.max(0, bestAsk - bestBid) : 0;
    const spreadPct = midPrice > 0 ? (spread / midPrice) * 100 : 0;
    return {
      kind: 'bbo',
      quote: {
        coin: bboData.coin,
        bestBid,
        bestBidSize,
        bestAsk,
        bestAskSize,
        midPrice,
        spread,
        spreadPct,
        timestamp: bboData.time,
      },
    };
  }

  if (channel === 'trades' && Array.isArray(data)) {
    const trades: TradeTick[] = [];
    for (const row of data as HlTradeRaw[]) {
      const price = toNum(row.px);
      const size = toNum(row.sz);
      if (!row.coin || price <= 0 || size <= 0) continue;
      trades.push({
        id: row.tid !== undefined ? `${row.time}:${row.coin}:${row.tid}` : `${row.hash ?? 'hl'}-${row.time}-${price}`,
        coin: row.coin,
        side: row.side === 'B' ? 'buy' : 'sell',
        price,
        size,
        timestamp: toNum(row.time, Date.now()),
      });
    }
    if (trades.length === 0) return { kind: 'ignore' };
    return { kind: 'trades', trades };
  }

  if (channel === 'candle' && data && typeof data === 'object' && !Array.isArray(data)) {
    const c = data as unknown as HlCandleRaw;
    const time = Math.floor(toNum(c.t) / 1000);
    const open = toNum(c.o);
    const high = toNum(c.h);
    const low = toNum(c.l);
    const close = toNum(c.c);
    const volume = toNum(c.v);
    if (time <= 0 || open <= 0 || close <= 0) return { kind: 'ignore' };
    return {
      kind: 'candle',
      coin: c.s ?? '',
      interval: c.i ?? '',
      candle: { time, open, high, low, close, volume },
    };
  }

  return { kind: 'ignore' };
}

export interface HyperliquidAdapterOptions {
  checkpoints?: FeedCheckpoints;
  infoUrl?: string;
  wsUrl?: string;
  maxReconnectAttempts?: number;
  connectTimeoutMs?: number;
  restTimeoutMs?: number;
  metaRefreshIntervalMs?: number;
  /** Maximum WS silence before expiring executable quotes & pausing live execution (P1-05) */
  wsStaleTimeoutMs?: number;
  onFatalFallback?: (reason: string) => void;
  fetchImpl?: typeof fetch;
  webSocketFactory?: (url: string) => WebSocket;
}

type WsStats = Extract<ParsedHlWsMessage, { kind: 'activeAssetCtx' }>;

function withWsStats(market: MarketTicker, ctx: WsStats, at: number): MarketTicker {
  return {
    ...market,
    statsTimestamp: at,
    markPrice: ctx.markPrice,
    midPrice: ctx.midPrice,
    prevDayPrice: ctx.prevDayPrice,
    change24hPct: ctx.prevDayPrice > 0
      ? 100 * (ctx.markPrice - ctx.prevDayPrice) / ctx.prevDayPrice : market.change24hPct,
    fundingRate: ctx.fundingRate,
    openInterestUsd: ctx.openInterestUsd,
    volume24hUsd: ctx.volume24hUsd,
  };
}

// A truncated L2 snapshot proves a withdrawal only inside its visible price range.
class VisibleLevels {
  private present = new Map<number, number>();
  private withdrawn = new Set<number>();

  revision(price: number, time: number) {
    return this.present.get(price) ?? -time;
  }

  observe(levels: OrderBookLevel[], time: number, bid: boolean) {
    const boundary = levels.at(-1)?.price;
    const next = new Map<number, number>();
    for (const level of levels) {
      level.revision = this.withdrawn.delete(level.price) ? time : this.revision(level.price, time);
      next.set(level.price, level.revision);
    }
    for (const price of this.present.keys()) {
      if (!next.has(price) && (boundary === undefined || (bid ? price >= boundary : price <= boundary))) {
        this.withdrawn.add(price);
        if (this.withdrawn.size > 512) this.withdrawn.delete(this.withdrawn.values().next().value!);
      }
    }
    this.present = next;
  }
}

export class HyperliquidPublicAdapter implements MarketFeedAdapter {
  readonly id = 'hyperliquid';
  readonly label = 'Live Hyperliquid';

  private readonly infoUrl: string;
  private readonly wsUrl: string;
  private readonly maxReconnectAttempts: number;
  private readonly connectTimeoutMs: number;
  private readonly restTimeoutMs: number;
  private readonly metaRefreshIntervalMs: number;
  private readonly wsStaleTimeoutMs: number;
  private readonly onFatalFallback?: (reason: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly wsFactory: (url: string) => WebSocket;

  private callbacks: FeedCallbacks | null = null;
  private ws: WebSocket | null = null;
  private activeCoin = 'BTC';
  private activeTimeframe: Timeframe = '15m';
  private subscribedCoin: string | null = null;
  private subscribedTimeframe: Timeframe | null = null;
  private watchedCoins: Set<string> = new Set();
  private subscribedBboCoins: Set<string> = new Set();

  // Connection lifecycle & idempotency guards (P1-04, P1-05)
  private sessionId = 0;
  private socketSeq = 0;
  private activeSocketId = 0;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private metaRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private staleWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  /** Timestamp of last observed executable quote (bbo / l2Book) for activeCoin (P1-05) */
  private lastExecutableQuoteAt = 0;
  private quoteWindowStartAt = 0;
  /** Highest exchange quote timestamp emitted per coin for monotonic L2 vs BBO ordering (P1-14) */
  private maxQuoteExchangeTsByCoin: Map<string, number> = new Map();
  private maxExplicitBboTsByCoin: Map<string, number> = new Map();

  // Independent cancellation tokens for metadata vs candle snapshots (P1-04)
  private metaGen = 0;
  private metaAbort: AbortController | null = null;
  private candleGen = 0;
  private candleAbort: AbortController | null = null;

  private readonly checkpoints: FeedCheckpoints;
  private firstBookFloor = 0;
  private wsStats = new Map<string, { at: number; ctx: WsStats }>();
  private bidLevels = new VisibleLevels();
  private askLevels = new VisibleLevels();
  private disposed = true;
  private hasReceivedAnyLiveData = false;
  private hasConnectedBefore = false;
  private hasReceivedMeta = false;
  private marketsCache: Record<string, MarketTicker> = {};

  constructor(options?: HyperliquidAdapterOptions) {
    this.checkpoints = options?.checkpoints ?? new FeedCheckpoints();
    this.infoUrl = options?.infoUrl ?? HYPERLIQUID_INFO_URL;
    this.wsUrl = options?.wsUrl ?? HYPERLIQUID_WS_URL;
    this.maxReconnectAttempts = options?.maxReconnectAttempts ?? 3;
    this.connectTimeoutMs = options?.connectTimeoutMs ?? 6500;
    this.restTimeoutMs = options?.restTimeoutMs ?? 6000;
    this.metaRefreshIntervalMs = options?.metaRefreshIntervalMs ?? 5000;
    this.wsStaleTimeoutMs = options?.wsStaleTimeoutMs ?? 30_000;
    this.onFatalFallback = options?.onFatalFallback;
    this.fetchImpl = options?.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.wsFactory = options?.webSocketFactory ?? ((url) => new WebSocket(url));
  }

  connect(coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void {
    this.disconnect();
    this.disposed = false;
    this.sessionId += 1;
    const currentSession = this.sessionId;
    this.callbacks = callbacks;
    this.activeCoin = coin;
    this.activeTimeframe = timeframe;
    this.reconnectAttempts = 0;
    this.hasReceivedAnyLiveData = false;
    this.hasConnectedBefore = false;
    this.hasReceivedMeta = false;
    this.marketsCache = {};
    this.wsStats.clear();
    this.subscribedBboCoins.clear();
    this.maxQuoteExchangeTsByCoin.clear();
    this.maxExplicitBboTsByCoin.clear();
    this.lastExecutableQuoteAt = 0;
    this.quoteWindowStartAt = Date.now();

    callbacks.onStatus('connecting');
    void this.bootstrapRest(currentSession, coin, timeframe);
    this.openSocket(currentSession);

    // Refresh metaAndAssetCtxs periodically so ALL coins have fresh markPx independent of active tab (P1-06)
    this.metaRefreshTimer = setInterval(() => {
      if (!this.disposed && currentSession === this.sessionId) {
        void this.fetchMeta(currentSession, false);
      }
    }, this.metaRefreshIntervalMs);
  }

  private resetBook(coin: string) {
    this.firstBookFloor = Math.max(this.checkpoints.read('hl.book.' + coin), this.checkpoints.read('hl.bbo.' + coin));
    this.bidLevels = new VisibleLevels();
    this.askLevels = new VisibleLevels();
  }

  subscribeMarket(coin: string, timeframe: Timeframe): void {
    if (this.disposed) return;
    const prevCoin = this.activeCoin;
    const prevTf = this.activeTimeframe;
    this.activeCoin = coin;
    this.activeTimeframe = timeframe;

    if (prevCoin !== coin) {
      this.resetBook(coin);
      // Require fresh observed executable quote for the newly selected symbol (P1-05)
      this.lastExecutableQuoteAt = 0;
      this.quoteWindowStartAt = Date.now();
    }

    if (prevCoin !== coin || prevTf !== timeframe) {
      this.syncSubscriptions();
      void this.fetchCandles(this.sessionId, coin, timeframe);
    }
  }

  setWatchedCoins(coins: readonly string[]): void {
    this.watchedCoins = new Set(coins.filter(Boolean));
    if (!this.disposed) {
      this.syncSubscriptions();
    }
  }

  disconnect(): void {
    this.disposed = true;
    this.sessionId += 1;
    this.activeSocketId = 0;
    this.callbacks = null;
    this.subscribedCoin = null;
    this.subscribedTimeframe = null;
    this.subscribedBboCoins.clear();
    this.maxQuoteExchangeTsByCoin.clear();
    this.maxExplicitBboTsByCoin.clear();

    this.metaGen += 1;
    this.metaAbort?.abort();
    this.metaAbort = null;

    this.candleGen += 1;
    this.candleAbort?.abort();
    this.candleAbort = null;

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.connectTimeoutTimer !== null) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
    if (this.metaRefreshTimer !== null) {
      clearInterval(this.metaRefreshTimer);
      this.metaRefreshTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.staleWatchdogTimer !== null) {
      clearInterval(this.staleWatchdogTimer);
      this.staleWatchdogTimer = null;
    }
    this.lastExecutableQuoteAt = 0;
    this.quoteWindowStartAt = 0;
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.onopen = null;
        sock.onmessage = null;
        sock.onerror = null;
        sock.onclose = null;
        sock.close();
      } catch {
        // ignore close errors
      }
    }
  }

  /**
   * Keeps the AbortController deadline active through BOTH fetch headers AND
   * full `res.json()` body consumption so stalled bodies cannot hang past restTimeoutMs (P1-05).
   */
  private async fetchJsonWithTimeout(
    body: unknown,
    controller: AbortController,
  ): Promise<{ ok: boolean; json: unknown }> {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.restTimeoutMs);

    try {
      const res = await this.fetchImpl(this.infoUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok || controller.signal.aborted) {
        return { ok: false, json: null };
      }

      // Race body consumption against abort signal in case a mock or stream ignores signal after headers
      const json = await new Promise<unknown>((resolve, reject) => {
        const onAbort = () => reject(new Error(timedOut ? 'REST body read timed out' : 'REST request aborted'));
        if (controller.signal.aborted) {
          onAbort();
          return;
        }
        controller.signal.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(res.json()).then(
          (val) => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve(val);
          },
          (err) => {
            controller.signal.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });

      return { ok: !controller.signal.aborted, json };
    } finally {
      clearTimeout(timer);
    }
  }

  private async bootstrapRest(session: number, coin: string, timeframe: Timeframe): Promise<void> {
    // Run metadata and initial candles in parallel with independent cancellation tokens (P1-04)
    const [okMeta, okCandles] = await Promise.all([
      this.fetchMeta(session, true),
      this.fetchCandles(session, coin, timeframe),
    ]);

    if (
      !okMeta &&
      !okCandles &&
      !this.hasReceivedAnyLiveData &&
      !this.disposed &&
      session === this.sessionId
    ) {
      this.triggerFallback(session, 'Hyperliquid REST API unreachable');
    }
  }

  private async fetchMeta(session: number, replaceUniverse: boolean): Promise<boolean> {
    if (this.disposed || session !== this.sessionId) return false;
    const gen = ++this.metaGen;
    const requestedAt = Date.now();
    this.metaAbort?.abort();
    const controller = new AbortController();
    this.metaAbort = controller;

    try {
      const { ok, json } = await this.fetchJsonWithTimeout({ type: 'metaAndAssetCtxs' }, controller);
      if (!ok) return false;
      if (this.disposed || session !== this.sessionId || gen !== this.metaGen || !this.callbacks) {
        return false;
      }
      const markets = parseMetaAndAssetCtxs(json);
      if (Object.keys(markets).length > 0) {
        const directoryChanged = Object.keys(this.marketsCache).some(coin => !markets[coin]);
        this.marketsCache = markets;
        const marks: Record<string, number> = {};
        for (const [k, m] of Object.entries(markets)) {
          const ws = this.wsStats.get(k);
          if (ws && (ws.at >= requestedAt || Date.now() - ws.at <= this.wsStaleTimeoutMs)) {
            markets[k] = withWsStats(m, ws.ctx, ws.at);
          } else {
            m.statsTimestamp = requestedAt;
            marks[k] = m.markPrice;
          }
        }
        this.callbacks.onMarkets(markets, directoryChanged || (replaceUniverse && !this.hasReceivedMeta));
        this.hasReceivedMeta = true;
        if (Object.keys(marks).length) this.callbacks?.onMarkPrices(marks, requestedAt);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (this.metaAbort === controller) {
        this.metaAbort = null;
      }
    }
  }

  private async fetchCandles(session: number, coin: string, timeframe: Timeframe): Promise<boolean> {
    if (this.disposed || session !== this.sessionId) return false;
    const gen = ++this.candleGen;
    this.candleAbort?.abort();
    const controller = new AbortController();
    this.candleAbort = controller;

    const stepMs = TIMEFRAME_SECONDS[timeframe] * 1000;
    const fetchStartedAt = Date.now();
    const endTime = fetchStartedAt;
    const startTime = endTime - stepMs * 180;

    try {
      const { ok, json } = await this.fetchJsonWithTimeout(
        {
          type: 'candleSnapshot',
          req: { coin, interval: timeframe, startTime, endTime },
        },
        controller,
      );
      if (!ok) return false;
      if (
        this.disposed ||
        session !== this.sessionId ||
        gen !== this.candleGen ||
        coin !== this.activeCoin ||
        timeframe !== this.activeTimeframe ||
        !this.callbacks
      ) {
        return false;
      }
      const candles = parseCandleSnapshot(json);
      if (candles.length > 0) {
        // Pass actual fetch start boundary so reconnect backfills refresh older cached WS bars (P2-07)
        this.callbacks.onCandlesSnapshot(coin, timeframe, candles, fetchStartedAt);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (this.candleAbort === controller) {
        this.candleAbort = null;
      }
    }
  }

  private openSocket(session: number): void {
    this.resetBook(this.activeCoin);
    if (this.disposed || session !== this.sessionId) return;

    // Clear any leftover timers before opening a new socket
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.connectTimeoutTimer !== null) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.staleWatchdogTimer !== null) {
      clearInterval(this.staleWatchdogTimer);
      this.staleWatchdogTimer = null;
    }
    this.lastExecutableQuoteAt = 0;
    this.quoteWindowStartAt = 0;

    const socketId = ++this.socketSeq;
    this.activeSocketId = socketId;
    let terminated = false;


    const terminateSocket = (reason: string) => {
      if (terminated || this.disposed || session !== this.sessionId || socketId !== this.activeSocketId) {
        return;
      }
      terminated = true;

      if (this.connectTimeoutTimer !== null) {
        clearTimeout(this.connectTimeoutTimer);
        this.connectTimeoutTimer = null;
      }
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.staleWatchdogTimer !== null) {
        clearInterval(this.staleWatchdogTimer);
        this.staleWatchdogTimer = null;
      }

      if (this.ws) {
        const oldSock = this.ws;
        this.ws = null;
        try {
          oldSock.onopen = null;
          oldSock.onmessage = null;
          oldSock.onerror = null;
          oldSock.onclose = null;
          oldSock.close();
        } catch {
          // ignore close errors
        }
      }

      this.scheduleReconnect(session, reason);
    };

    let sock: WebSocket;
    try {
      sock = this.wsFactory(this.wsUrl);
      this.ws = sock;
    } catch {
      terminateSocket('WebSocket initialization failed');
      return;
    }

    this.connectTimeoutTimer = setTimeout(() => {
      if (!terminated && socketId === this.activeSocketId && sock.readyState !== WebSocket.OPEN) {
        terminateSocket('WebSocket connection timed out');
      }
    }, this.connectTimeoutMs);

    sock.onopen = () => {
      if (terminated || this.disposed || session !== this.sessionId || socketId !== this.activeSocketId) {
        try {
          sock.close();
        } catch {
          // ignore
        }
        return;
      }
      if (this.connectTimeoutTimer !== null) {
        clearTimeout(this.connectTimeoutTimer);
        this.connectTimeoutTimer = null;
      }
      this.subscribedCoin = null;
      this.subscribedTimeframe = null;
      this.subscribedBboCoins.clear();
      this.lastExecutableQuoteAt = 0;
      this.quoteWindowStartAt = Date.now();

      this.sendJson({ method: 'subscribe', subscription: { type: 'allMids' } });
      this.syncSubscriptions();

      // On reconnect, backfill any missed candles & fresh mark prices (P2-07)
      if (this.hasConnectedBefore) {
        void this.fetchCandles(session, this.activeCoin, this.activeTimeframe);
        void this.fetchMeta(session, false);
      }
      this.hasConnectedBefore = true;

      if (this.pingTimer !== null) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.ws === sock && sock.readyState === WebSocket.OPEN) {
          this.sendJson({ method: 'ping' });
        }
      }, 25_000);

      // Watchdog strictly monitors executable quote (bbo / l2Book) freshness on activeCoin (P1-05):
      // allMids, trades, and REST marks do NOT keep executable quotes alive!
      if (this.staleWatchdogTimer !== null) clearInterval(this.staleWatchdogTimer);
      const checkIntervalMs = Math.max(50, Math.min(5_000, Math.floor(this.wsStaleTimeoutMs / 3)));
      this.staleWatchdogTimer = setInterval(() => {
        if (terminated || this.disposed || session !== this.sessionId || socketId !== this.activeSocketId) {
          return;
        }
        const referenceTs =
          this.lastExecutableQuoteAt > 0 ? this.lastExecutableQuoteAt : this.quoteWindowStartAt;
        const elapsed = Date.now() - referenceTs;
        if (elapsed >= this.wsStaleTimeoutMs) {
          const reason = `No fresh executable quote (BBO/L2) for ${this.activeCoin} in ${Math.round(elapsed / 1000)}s — quotes expired`;
          this.callbacks?.onQuoteExpired?.(reason);
          terminateSocket(reason);
        }
      }, checkIntervalMs);
    };

    sock.onmessage = (event: MessageEvent) => {
      if (terminated || this.disposed || session !== this.sessionId || socketId !== this.activeSocketId || !this.callbacks) {
        return;
      }
      const parsed = parseHlWsMessage(event.data);
      if (parsed.kind === 'ignore') return;
      const exchangeTime = parsed.kind === 'bbo' ? parsed.quote.timestamp :
        parsed.kind === 'l2Book' ? parsed.book.timestamp : undefined;
      if (exchangeTime !== undefined && !isExchangeTimestampFresh(exchangeTime, Date.now(), this.wsStaleTimeoutMs)) return;

      const markQuoteFreshIfActive = (quoteCoin: string, quote: TopQuote, source: 'bbo' | 'l2') => {
        const nowMs = Date.now();
        const hasExecutableSide = quote.bestBid > 0 || quote.bestAsk > 0;

        // Transition to 'live' BEFORE dispatching the first fresh quote so persisted resting orders
        // after reload match on the very first eligible ask/bid frame (P1-14 Fix A).
        // Delayed quotes (exchangeTs > wsStaleTimeoutMs old) or empty [null, null] withdrawals never mark live (P1-05, P1-08).
        if (quoteCoin === this.activeCoin && hasExecutableSide) {
          const firstQuote = this.lastExecutableQuoteAt === 0;
          this.lastExecutableQuoteAt = nowMs;
          if (firstQuote) {
            this.hasReceivedAnyLiveData = true;
            this.reconnectAttempts = 0;
            this.callbacks?.onStatus('live');
          }
        }
        const prevTs = this.maxQuoteExchangeTsByCoin.get(quoteCoin) ?? 0;
        const prevExplicitBboTs = this.maxExplicitBboTsByCoin.get(quoteCoin) ?? 0;

        // Enforce monotonic exchange timestamp AND preserve explicit BBO priority over equal-timestamp L2 (P1, P1-14)
        if (source === 'l2' && quote.timestamp <= prevExplicitBboTs) {
          return;
        }
        if (quote.timestamp >= prevTs) {
          this.maxQuoteExchangeTsByCoin.set(quoteCoin, quote.timestamp);
          if (source === 'bbo') {
            this.maxExplicitBboTsByCoin.set(quoteCoin, Math.max(prevExplicitBboTs, quote.timestamp));
          }
          this.callbacks?.onTopQuote({
            ...quote,
            source,
            receivedAt: nowMs,
            bidReceivedAt: quote.bestBid > 0 ? nowMs : 0,
            askReceivedAt: quote.bestAsk > 0 ? nowMs : 0,
          });
        }
      };

      if (parsed.kind === 'allMids') {
        this.callbacks.onMids(parsed.mids);
      } else if (parsed.kind === 'activeAssetCtx') {
        if (parsed.coin !== this.activeCoin && !this.watchedCoins.has(parsed.coin)) return;
        const observedAt = Date.now();
        this.wsStats.set(parsed.coin, { at: observedAt, ctx: parsed });
        this.callbacks.onMarkPrices({ [parsed.coin]: parsed.markPrice }, observedAt);
        const prev = this.marketsCache[parsed.coin];
        if (prev) {
          const updated = withWsStats(prev, parsed, observedAt);
          this.marketsCache[parsed.coin] = updated;
          this.callbacks.onMarkets({ [parsed.coin]: updated }, false);
        }
      } else if (parsed.kind === 'l2Book') {
        if (parsed.book.coin === this.activeCoin) {
          const key = 'hl.book.' + parsed.book.coin;
          if (parsed.book.timestamp <= this.firstBookFloor || parsed.book.timestamp < this.checkpoints.read(key)) return;
          this.checkpoints.advance(key, parsed.book.timestamp);
          if (parsed.book.timestamp >= this.checkpoints.read('hl.bbo.' + parsed.book.coin)) {
            this.bidLevels.observe(parsed.book.bids, parsed.book.timestamp, true);
            this.askLevels.observe(parsed.book.asks, parsed.book.timestamp, false);
          } else {
            // Keep the delayed ladder for display without inferring replenishment behind a newer BBO.
            for (const level of parsed.book.bids) level.revision = this.bidLevels.revision(level.price, parsed.book.timestamp);
            for (const level of parsed.book.asks) level.revision = this.askLevels.revision(level.price, parsed.book.timestamp);
          }
          // Keep full L2 ladder authoritative (P1-03)
          this.callbacks.onOrderBook(parsed.book);
          const bestBid = parsed.book.bids[0]?.price ?? 0;
          const bestAsk = parsed.book.asks[0]?.price ?? 0;
          if (bestBid > 0 || bestAsk > 0) {
            markQuoteFreshIfActive(
              parsed.book.coin,
              {
                coin: parsed.book.coin,
                bidRevision: parsed.book.bids[0]?.revision, askRevision: parsed.book.asks[0]?.revision,
                bestBid,
                bestBidSize: parsed.book.bids[0]?.size ?? 0,
                bestAsk,
                bestAskSize: parsed.book.asks[0]?.size ?? 0,
                midPrice: parsed.book.midPrice,
                spread: parsed.book.spread,
                spreadPct: parsed.book.spreadPct,
                timestamp: parsed.book.timestamp,
              },
              'l2',
            );
          }
        }
      } else if (parsed.kind === 'bbo') {
        if (parsed.quote.coin === this.activeCoin || this.watchedCoins.has(parsed.quote.coin)) {
          // BBO updates ONLY the separately timestamped top quote; never prunes L2 depth (P1-03)
          // Also delivers executable quotes for off-screen watched positions (P1-08)
          const prefix = parsed.quote.coin;
          if (prefix === this.activeCoin && parsed.quote.timestamp <= this.firstBookFloor) return;
          if (parsed.quote.timestamp < Math.max(this.checkpoints.read('hl.bbo.' + prefix), this.checkpoints.read('hl.book.' + prefix))) return;
          this.checkpoints.advance('hl.bbo.' + prefix, parsed.quote.timestamp);
          markQuoteFreshIfActive(prefix, { ...parsed.quote,
            bidRevision: prefix === this.activeCoin ? this.bidLevels.revision(parsed.quote.bestBid, parsed.quote.timestamp) : -parsed.quote.timestamp,
            askRevision: prefix === this.activeCoin ? this.askLevels.revision(parsed.quote.bestAsk, parsed.quote.timestamp) : -parsed.quote.timestamp,
          }, 'bbo');
        }
      } else if (parsed.kind === 'trades') {
        const filtered = parsed.trades.filter((t) => t.coin === this.activeCoin);
        if (filtered.length > 0) {
          this.callbacks.onTrades(this.activeCoin, filtered, false);
        }
      } else if (parsed.kind === 'candle') {
        const candleCoin = parsed.coin || this.activeCoin;
        const candleTf = (parsed.interval || this.activeTimeframe) as Timeframe;
        if (candleCoin === this.activeCoin && candleTf === this.activeTimeframe) {
          this.callbacks.onCandleUpdate(candleCoin, candleTf, parsed.candle);
        }
      }
    };

    sock.onerror = () => {
      // Let onclose handle teardown cleanly, or timeout if handshake stalls
    };

    sock.onclose = () => {
      terminateSocket('Hyperliquid WebSocket disconnected');
    };
  }

  private syncSubscriptions(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    if (this.subscribedCoin && this.subscribedCoin !== this.activeCoin) {
      this.sendJson({
        method: 'unsubscribe',
        subscription: { type: 'l2Book', coin: this.subscribedCoin },
      });
      this.sendJson({
        method: 'unsubscribe',
        subscription: { type: 'trades', coin: this.subscribedCoin },
      });
      this.sendJson({
        method: 'unsubscribe',
        subscription: { type: 'activeAssetCtx', coin: this.subscribedCoin },
      });
    }

    if (
      this.subscribedCoin &&
      this.subscribedTimeframe &&
      (this.subscribedCoin !== this.activeCoin || this.subscribedTimeframe !== this.activeTimeframe)
    ) {
      this.sendJson({
        method: 'unsubscribe',
        subscription: {
          type: 'candle',
          coin: this.subscribedCoin,
          interval: this.subscribedTimeframe,
        },
      });
    }

    if (this.subscribedCoin !== this.activeCoin) {
      this.sendJson({
        method: 'subscribe',
        subscription: { type: 'l2Book', coin: this.activeCoin },
      });
      this.sendJson({
        method: 'subscribe',
        subscription: { type: 'trades', coin: this.activeCoin },
      });
      this.sendJson({
        method: 'subscribe',
        subscription: { type: 'activeAssetCtx', coin: this.activeCoin },
      });
    }

    if (
      this.subscribedCoin !== this.activeCoin ||
      this.subscribedTimeframe !== this.activeTimeframe
    ) {
      this.sendJson({
        method: 'subscribe',
        subscription: {
          type: 'candle',
          coin: this.activeCoin,
          interval: this.activeTimeframe,
        },
      });
    }

    // Maintain live BBO subscriptions for activeCoin + any off-screen coins with open positions (P1-08)
    const desiredBboCoins = new Set<string>([this.activeCoin, ...this.watchedCoins]);
    for (const oldCoin of Array.from(this.subscribedBboCoins)) {
      if (!desiredBboCoins.has(oldCoin)) {
        this.sendJson({
          method: 'unsubscribe',
          subscription: { type: 'bbo', coin: oldCoin },
        });
        this.subscribedBboCoins.delete(oldCoin);
      }
    }
    for (const coin of desiredBboCoins) {
      if (!this.subscribedBboCoins.has(coin)) {
        this.sendJson({
          method: 'subscribe',
          subscription: { type: 'bbo', coin },
        });
        this.subscribedBboCoins.add(coin);
      }
    }

    this.subscribedCoin = this.activeCoin;
    this.subscribedTimeframe = this.activeTimeframe;
  }

  private sendJson(payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(payload));
      } catch {
        // ignore transient send errors
      }
    }
  }

  private scheduleReconnect(session: number, reason: string): void {
    if (this.disposed || session !== this.sessionId) return;

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.triggerFallback(session, reason);
      return;
    }

    this.reconnectAttempts += 1;
    const delayMs = Math.min(8000, 1000 * Math.pow(2, this.reconnectAttempts - 1));
    this.callbacks?.onStatus(
      'reconnecting',
      `${reason} — live paper execution paused (retry ${this.reconnectAttempts}/${this.maxReconnectAttempts})`,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket(session);
    }, delayMs);
  }

  private triggerFallback(session: number, reason: string): void {
    if (this.disposed || session !== this.sessionId) return;
    const cb = this.onFatalFallback;
    this.disconnect();
    cb?.(reason);
  }
}
