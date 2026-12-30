import {
  TIMEFRAME_SECONDS,
  type CandleBar,
  type FeedCallbacks,
  type MarketFeedAdapter,
  type MarketTicker,
  type OrderBookLevel,
  type OrderBookSnapshot,
  type Timeframe,
  type TradeTick,
} from './types';

export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';
export const HYPERLIQUID_WS_URL = 'wss://api.hyperliquid.xyz/ws';

interface HlUniverseAsset {
  name: string;
  szDecimals?: number;
  maxLeverage?: number;
}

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
  | {
      kind: 'bbo';
      coin: string;
      time: number;
      bid: { price: number; size: number; orders: number } | null;
      ask: { price: number; size: number; orders: number } | null;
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
  const meta = payload[0] as { universe?: HlUniverseAsset[] } | null;
  const ctxs = payload[1] as HlAssetCtx[] | null;
  if (!meta?.universe || !Array.isArray(meta.universe) || !Array.isArray(ctxs)) {
    return {};
  }

  const result: Record<string, MarketTicker> = {};
  const len = Math.min(meta.universe.length, ctxs.length);
  for (let i = 0; i < len; i++) {
    const asset = meta.universe[i];
    const ctx = ctxs[i];
    if (!asset?.name || !ctx) continue;

    const markPrice = toNum(ctx.markPx);
    const midPrice = toNum(ctx.midPx, markPrice) || markPrice;
    const prevDayPrice = toNum(ctx.prevDayPx, markPrice);
    if (markPrice <= 0) continue;

    const change24hPct = prevDayPrice > 0 ? ((markPrice - prevDayPrice) / prevDayPrice) * 100 : 0;
    const oiCoins = toNum(ctx.openInterest);
    result[asset.name] = {
      coin: asset.name,
      markPrice,
      midPrice,
      prevDayPrice,
      change24hPct,
      fundingRate: toNum(ctx.funding),
      openInterestUsd: oiCoins * markPrice,
      volume24hUsd: toNum(ctx.dayNtlVlm),
      maxLeverage: toNum(asset.maxLeverage, 20),
      szDecimals: toNum(asset.szDecimals, 2),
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

  if (channel === 'l2Book' && data && typeof data === 'object' && !Array.isArray(data)) {
    const bookData = data as {
      coin?: string;
      time?: number;
      levels?: [HlL2LevelRaw[], HlL2LevelRaw[]];
    };
    if (!bookData.coin || !Array.isArray(bookData.levels) || bookData.levels.length < 2) {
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
        timestamp: toNum(bookData.time, Date.now()),
      },
    };
  }

  if (channel === 'bbo' && data && typeof data === 'object' && !Array.isArray(data)) {
    const bboData = data as {
      coin?: string;
      time?: number;
      bbo?: [HlL2LevelRaw | null, HlL2LevelRaw | null];
    };
    if (!bboData.coin || !Array.isArray(bboData.bbo) || bboData.bbo.length < 2) {
      return { kind: 'ignore' };
    }
    const rawBid = bboData.bbo[0];
    const rawAsk = bboData.bbo[1];
    const bid =
      rawBid && toNum(rawBid.px) > 0
        ? { price: toNum(rawBid.px), size: toNum(rawBid.sz), orders: toNum(rawBid.n, 1) }
        : null;
    const ask =
      rawAsk && toNum(rawAsk.px) > 0
        ? { price: toNum(rawAsk.px), size: toNum(rawAsk.sz), orders: toNum(rawAsk.n, 1) }
        : null;
    if (!bid && !ask) return { kind: 'ignore' };
    return {
      kind: 'bbo',
      coin: bboData.coin,
      time: toNum(bboData.time, Date.now()),
      bid,
      ask,
    };
  }

  if (channel === 'trades' && Array.isArray(data)) {
    const trades: TradeTick[] = [];
    for (const row of data as HlTradeRaw[]) {
      const price = toNum(row.px);
      const size = toNum(row.sz);
      if (!row.coin || price <= 0 || size <= 0) continue;
      trades.push({
        id: row.tid !== undefined ? String(row.tid) : `${row.hash ?? 'hl'}-${row.time}-${price}`,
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
  infoUrl?: string;
  wsUrl?: string;
  maxReconnectAttempts?: number;
  connectTimeoutMs?: number;
  onFatalFallback?: (reason: string) => void;
  fetchImpl?: typeof fetch;
  webSocketFactory?: (url: string) => WebSocket;
}

export class HyperliquidPublicAdapter implements MarketFeedAdapter {
  readonly id = 'hyperliquid';
  readonly label = 'Live Hyperliquid';

  private readonly infoUrl: string;
  private readonly wsUrl: string;
  private readonly maxReconnectAttempts: number;
  private readonly connectTimeoutMs: number;
  private readonly onFatalFallback?: (reason: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly wsFactory: (url: string) => WebSocket;

  private callbacks: FeedCallbacks | null = null;
  private ws: WebSocket | null = null;
  private activeCoin = 'BTC';
  private activeTimeframe: Timeframe = '15m';
  private subscribedCoin: string | null = null;
  private subscribedTimeframe: Timeframe | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private metaRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private requestGen = 0;
  private disposed = true;
  private hasReceivedLiveData = false;
  private lastBook: OrderBookSnapshot | null = null;

  constructor(options?: HyperliquidAdapterOptions) {
    this.infoUrl = options?.infoUrl ?? HYPERLIQUID_INFO_URL;
    this.wsUrl = options?.wsUrl ?? HYPERLIQUID_WS_URL;
    this.maxReconnectAttempts = options?.maxReconnectAttempts ?? 3;
    this.connectTimeoutMs = options?.connectTimeoutMs ?? 6500;
    this.onFatalFallback = options?.onFatalFallback;
    this.fetchImpl = options?.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.wsFactory = options?.webSocketFactory ?? ((url) => new WebSocket(url));
  }

  connect(coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void {
    this.disconnect();
    this.disposed = false;
    this.callbacks = callbacks;
    this.activeCoin = coin;
    this.activeTimeframe = timeframe;
    this.reconnectAttempts = 0;
    this.hasReceivedLiveData = false;

    callbacks.onStatus('connecting');
    void this.bootstrapRest(coin, timeframe);
    this.openSocket();

    this.metaRefreshTimer = setInterval(() => {
      if (!this.disposed) {
        void this.fetchMeta();
      }
    }, 15_000);
  }

  subscribeMarket(coin: string, timeframe: Timeframe): void {
    if (this.disposed) return;
    const prevCoin = this.activeCoin;
    const prevTf = this.activeTimeframe;
    this.activeCoin = coin;
    this.activeTimeframe = timeframe;

    if (prevCoin !== coin || prevTf !== timeframe) {
      if (prevCoin !== coin) {
        this.lastBook = null;
      }
      this.syncSubscriptions();
      void this.fetchCandles(coin, timeframe);
    }
  }

  disconnect(): void {
    this.disposed = true;
    this.requestGen += 1;
    this.callbacks = null;
    this.subscribedCoin = null;
    this.subscribedTimeframe = null;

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
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  private async bootstrapRest(coin: string, timeframe: Timeframe): Promise<void> {
    const okMeta = await this.fetchMeta();
    const okCandles = await this.fetchCandles(coin, timeframe);
    if (!okMeta && !okCandles && !this.hasReceivedLiveData && !this.disposed) {
      this.triggerFallback('Hyperliquid REST API unreachable');
    }
  }

  private async fetchMeta(): Promise<boolean> {
    const gen = this.requestGen;
    try {
      const res = await this.fetchImpl(this.infoUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
      });
      if (!res.ok) return false;
      const json: unknown = await res.json();
      if (this.disposed || gen !== this.requestGen || !this.callbacks) return false;
      const markets = parseMetaAndAssetCtxs(json);
      if (Object.keys(markets).length > 0) {
        this.callbacks.onMarkets(markets);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  private async fetchCandles(coin: string, timeframe: Timeframe): Promise<boolean> {
    const gen = ++this.requestGen;
    const stepMs = TIMEFRAME_SECONDS[timeframe] * 1000;
    const endTime = Date.now();
    const startTime = endTime - stepMs * 180;

    try {
      const res = await this.fetchImpl(this.infoUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'candleSnapshot',
          req: { coin, interval: timeframe, startTime, endTime },
        }),
      });
      if (!res.ok) return false;
      const json: unknown = await res.json();
      if (this.disposed || gen !== this.requestGen || !this.callbacks) return false;
      const candles = parseCandleSnapshot(json);
      if (candles.length > 0) {
        this.callbacks.onCandlesSnapshot(candles);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  private openSocket(): void {
    if (this.disposed) return;

    try {
      this.ws = this.wsFactory(this.wsUrl);
    } catch {
      this.handleDisconnect('WebSocket initialization failed');
      return;
    }

    this.connectTimeoutTimer = setTimeout(() => {
      if (!this.disposed && this.ws && this.ws.readyState !== WebSocket.OPEN) {
        try {
          this.ws.close();
        } catch {
          // ignore
        }
        this.handleDisconnect('WebSocket connection timed out');
      }
    }, this.connectTimeoutMs);

    this.ws.onopen = () => {
      if (this.disposed) return;
      if (this.connectTimeoutTimer !== null) {
        clearTimeout(this.connectTimeoutTimer);
        this.connectTimeoutTimer = null;
      }
      this.reconnectAttempts = 0;
      this.subscribedCoin = null;
      this.subscribedTimeframe = null;
      this.callbacks?.onStatus('live');

      this.sendJson({ method: 'subscribe', subscription: { type: 'allMids' } });
      this.syncSubscriptions();

      if (this.pingTimer !== null) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.sendJson({ method: 'ping' });
        }
      }, 25_000);
    };

    this.ws.onmessage = (event: MessageEvent) => {
      if (this.disposed || !this.callbacks) return;
      const parsed = parseHlWsMessage(event.data);
      if (parsed.kind === 'ignore') return;
      this.hasReceivedLiveData = true;

      if (parsed.kind === 'allMids') {
        this.callbacks.onMids(parsed.mids);
      } else if (parsed.kind === 'l2Book') {
        if (parsed.book.coin === this.activeCoin) {
          this.lastBook = parsed.book;
          this.callbacks.onOrderBook(parsed.book);
          if (parsed.book.midPrice > 0) {
            this.callbacks.onMids({ [parsed.book.coin]: parsed.book.midPrice });
          }
        }
      } else if (parsed.kind === 'bbo') {
        if (parsed.coin === this.activeCoin) {
          const bidPx = parsed.bid?.price ?? this.lastBook?.bids[0]?.price ?? 0;
          const askPx = parsed.ask?.price ?? this.lastBook?.asks[0]?.price ?? 0;
          const mid = bidPx > 0 && askPx > 0 ? (bidPx + askPx) / 2 : bidPx || askPx;
          if (mid > 0) {
            this.callbacks.onMids({ [parsed.coin]: mid });
          }
          if (this.lastBook && this.lastBook.coin === parsed.coin) {
            const rawBids = parsed.bid
              ? [
                  { price: parsed.bid.price, size: parsed.bid.size, total: 0, orders: parsed.bid.orders },
                  ...this.lastBook.bids.filter((lvl) => lvl.price < parsed.bid!.price),
                ].slice(0, 16)
              : this.lastBook.bids;

            const rawAsks = parsed.ask
              ? [
                  { price: parsed.ask.price, size: parsed.ask.size, total: 0, orders: parsed.ask.orders },
                  ...this.lastBook.asks.filter((lvl) => lvl.price > parsed.ask!.price),
                ].slice(0, 16)
              : this.lastBook.asks;

            let bidAcc = 0;
            const nextBids = rawBids.map((lvl) => {
              bidAcc += lvl.size;
              return { ...lvl, total: bidAcc };
            });
            let askAcc = 0;
            const nextAsks = rawAsks.map((lvl) => {
              askAcc += lvl.size;
              return { ...lvl, total: askAcc };
            });
            const spread = bidPx > 0 && askPx > 0 ? Math.max(0, askPx - bidPx) : this.lastBook.spread;
            const spreadPct = mid > 0 ? (spread / mid) * 100 : this.lastBook.spreadPct;
            this.lastBook = {
              ...this.lastBook,
              bids: nextBids,
              asks: nextAsks,
              midPrice: mid || this.lastBook.midPrice,
              spread,
              spreadPct,
              timestamp: parsed.time,
            };
            this.callbacks.onOrderBook(this.lastBook);
          }
        }
      } else if (parsed.kind === 'trades') {
        const filtered = parsed.trades.filter((t) => t.coin === this.activeCoin);
        if (filtered.length > 0) {
          this.callbacks.onTrades(filtered, false);
          const newest = filtered[filtered.length - 1];
          if (newest && newest.price > 0) {
            this.callbacks.onMids({ [newest.coin]: newest.price });
          }
        }
      } else if (parsed.kind === 'candle') {
        if (
          (!parsed.coin || parsed.coin === this.activeCoin) &&
          (!parsed.interval || parsed.interval === this.activeTimeframe)
        ) {
          this.callbacks.onCandleUpdate(parsed.candle);
        }
      }
    };

    this.ws.onerror = () => {
      // onclose handles reconnect / fallback cleanly
    };

    this.ws.onclose = () => {
      if (this.disposed) return;
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.handleDisconnect('Hyperliquid WebSocket disconnected');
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
        subscription: { type: 'bbo', coin: this.subscribedCoin },
      });
      this.sendJson({
        method: 'unsubscribe',
        subscription: { type: 'trades', coin: this.subscribedCoin },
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
        subscription: { type: 'bbo', coin: this.activeCoin },
      });
      this.sendJson({
        method: 'subscribe',
        subscription: { type: 'trades', coin: this.activeCoin },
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

  private handleDisconnect(reason: string): void {
    if (this.disposed) return;
    if (this.connectTimeoutTimer !== null) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.triggerFallback(reason);
      return;
    }

    this.reconnectAttempts += 1;
    const delayMs = Math.min(8000, 1000 * Math.pow(2, this.reconnectAttempts - 1));
    this.callbacks?.onStatus('reconnecting', `${reason} (retry ${this.reconnectAttempts}/${this.maxReconnectAttempts})`);
    this.reconnectTimer = setTimeout(() => {
      this.openSocket();
    }, delayMs);
  }

  private triggerFallback(reason: string): void {
    if (this.disposed) return;
    const cb = this.onFatalFallback;
    this.disconnect();
    cb?.(reason);
  }
}
