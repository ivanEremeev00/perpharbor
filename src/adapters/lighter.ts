import { isExchangeTimestampFresh } from './feedTime';
import { FeedCheckpoints } from './checkpoints';
import {
  applyLighterStats,
  isRecord,
  LighterBook,
  lighterBookMicros,
  parseLighterCandles,
  parseLighterMarkets,
  parseLighterTrades,
} from './lighterProtocol';
import {
  TIMEFRAME_SECONDS,
  type FeedCallbacks,
  type FeedConnectionStatus,
  type MarketFeedAdapter,
  type MarketTicker,
  type Timeframe,
} from './types';

const REST = 'https://mainnet.zklighter.elliot.ai/api/v1/';
const STREAM = 'wss://mainnet.zklighter.elliot.ai/stream';
export const BOOK_MAX_AGE_MS = 30_000;

// One shared browser-tab budget also covers bursts caused by changing venues.
// Each stream sends four public subscriptions. Standard limits are 60 REST
// requests and 200 client WS messages per rolling minute per IP.
const starts: number[] = [];
let serverRetryAt = 0;
function reservePublicRead(): number {
  const now = Date.now();
  while (starts.length && starts[0]! <= now - 60_000) starts.shift();
  const next = Math.max(serverRetryAt, starts.length >= 36 ? starts[0]! + 60_000 : 0);
  if (next > now) return next - now;
  starts.push(now);
  return 0;
}

function publicWaitReason() {
  return serverRetryAt > Date.now()
    ? `Lighter HTTP 429. Public reads resume at ${new Date(serverRetryAt).toISOString()}`
    : 'Waiting for the Lighter public request budget';
}

export class LighterPublicAdapter implements MarketFeedAdapter {
  readonly id = 'lighter';
  readonly label = 'Lighter';
  private callbacks: FeedCallbacks | null = null;
  private coin = 'BTC';
  private timeframe: Timeframe = '15m';
  private markets: Record<string, MarketTicker> = {};
  private session = new AbortController();
  private marketSession = new AbortController();
  private candleSession = new AbortController();

  private wsStats = new Map<number, { data: Record<string, unknown>; at: number }>();
  private intervalTimer?: ReturnType<typeof setTimeout>;
  private subscribedInterval?: Timeframe;
  private socket: WebSocket | null = null;
  private marketStartTimer?: ReturnType<typeof setTimeout>;
  private directoryGeneration = 0;
  private directoryTimer?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private candleTimer?: ReturnType<typeof setTimeout>;
  private attempt = 0;
  private status?: FeedConnectionStatus;

  constructor(
    private readonly request: typeof fetch = (...args) => globalThis.fetch(...args),
    private readonly openSocket: (url: string) => WebSocket = (url) => new WebSocket(url),
    private readonly checkpoints = new FeedCheckpoints(),
  ) {}

  connect(coin: string, timeframe: Timeframe, callbacks: FeedCallbacks) {
    this.disconnect();
    serverRetryAt = Math.max(serverRetryAt, this.checkpoints.read('lighter.retryAt'));
    this.callbacks = callbacks;
    this.coin = coin;
    this.timeframe = timeframe;
    this.session = new AbortController();
    this.setStatus('connecting');
    void this.loadMarkets(this.session.signal);
  }

  private setStatus(status: FeedConnectionStatus, reason?: string) {
    if (status === this.status && !reason) return;
    this.status = status;
    this.callbacks?.onStatus(status, reason);
  }

  private async get(path: string, signal: AbortSignal): Promise<unknown> {
    const delay = reservePublicRead();
    if (delay) throw Error(publicWaitReason());
    const response = await this.request(REST + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      credentials: 'omit',
    });
    if (response.status === 429) {
      const header = response.headers.get('Retry-After');
      const seconds = Number(header);
      const resume = seconds > 0 ? Date.now() + seconds * 1000 : Date.parse(header ?? '');
      serverRetryAt = Math.max(serverRetryAt, Number.isFinite(resume) && resume > Date.now() ? resume : Date.now() + 60_000);
      this.checkpoints.advance('lighter.retryAt', serverRetryAt);
    }
    if (!response.ok) throw Error(`Lighter HTTP ${response.status}`);
    return response.json();
  }

  private async loadMarkets(signal: AbortSignal) {
    const generation = ++this.directoryGeneration;
    const requestedAt = Date.now();
    try {
      const markets = parseLighterMarkets(await this.get('orderBookDetails?filter=perp', signal));
      if (signal.aborted || generation !== this.directoryGeneration) return;
      if (!Object.keys(markets).length) throw Error('Empty Lighter perpetual market list');
      const activeId = this.markets[this.coin]?.marketId;
      if (this.socket && activeId !== markets[this.coin]?.marketId) {
        this.stopSocket();
        this.callbacks?.onQuoteExpired?.('Lighter market directory changed');
        this.setStatus('connecting');
      }
      for (const [coin, ticker] of Object.entries(markets)) {
        const ws = this.wsStats.get(ticker.marketId!);
        ticker.statsTimestamp = requestedAt;
        if (ws && (ws.at >= requestedAt || Date.now() - ws.at <= BOOK_MAX_AGE_MS)) markets[coin] = applyLighterStats(ticker, ws.data, ws.at);
      }
      this.markets = markets;
      this.callbacks?.onMarkets(markets, true);
      if (signal.aborted) return;
      // The store may synchronously choose a supported coin in onMarkets.
      if (!this.socket && !this.marketStartTimer && markets[this.coin]) this.startMarket();
      if (generation !== this.directoryGeneration) return;
      clearTimeout(this.directoryTimer);
      this.directoryTimer = setTimeout(() => void this.loadMarkets(signal), 300_000);
    } catch {
      if (!signal.aborted && generation === this.directoryGeneration)
        this.reconnect(serverRetryAt > Date.now() ? publicWaitReason() : 'Lighter market directory unavailable');
    }
  }

  subscribeMarket(coin: string, timeframe: Timeframe) {
    const prevCoin = this.coin, prevTimeframe = this.timeframe;
    this.coin = coin;
    this.timeframe = timeframe;
    if (!this.callbacks || !this.markets[coin]) return;
    if (coin === prevCoin && timeframe !== prevTimeframe) {
      this.changeInterval();
    } else if (coin !== prevCoin) {
      this.attempt = 0;
      this.startMarket();
    }
  }

  private changeInterval() {
    clearTimeout(this.intervalTimer);
    this.candleSession.abort();
    clearTimeout(this.candleTimer);
    if (!this.socket) return;
    if (this.socket.readyState === 1 && this.subscribedInterval !== this.timeframe) {
      const delay = reservePublicRead();
      if (delay) {
        this.callbacks?.onCandleError?.('Waiting for Lighter candle subscription budget');
        this.intervalTimer = setTimeout(() => this.changeInterval(), delay);
        return;
      }
      const channel = 'candle/' + this.markets[this.coin]!.marketId + '/';
      if (this.subscribedInterval)
        this.socket.send(JSON.stringify({ type: 'unsubscribe', channel: channel + this.subscribedInterval }));
      this.socket.send(JSON.stringify({ type: 'subscribe', channel: channel + this.timeframe }));
      this.subscribedInterval = this.timeframe;
    }
    this.startCandles();
  }

  private stopSocket() {
    clearTimeout(this.intervalTimer);
    clearTimeout(this.candleTimer);
    this.candleSession.abort();
    this.subscribedInterval = undefined;
    this.marketSession.abort();
    clearTimeout(this.marketStartTimer);
    this.marketStartTimer = undefined;
    clearInterval(this.heartbeat);
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = socket.onmessage = socket.onopen = socket.onerror = null;
      socket.close();
    }
  }

  private reconnect(reason: string, stale = false) {
    const signal = this.session.signal;
    this.directoryGeneration++;
    clearTimeout(this.directoryTimer);
    this.stopSocket();
    // Resume the selected stream only after its current rules have arrived.
    this.markets = {};
    this.callbacks?.onDirectoryPending?.();
    this.callbacks?.onQuoteExpired?.(reason);
    this.setStatus(stale ? 'stale' : 'reconnecting', reason);
    const delay = Math.max(serverRetryAt - Date.now(), Math.min(30_000, 1000 * 2 ** Math.min(this.attempt++, 5)));
    if (!signal.aborted) this.directoryTimer = setTimeout(() => void this.loadMarkets(signal), delay);
  }

  private startMarket() {
    this.stopSocket();
    const market = this.markets[this.coin];
    if (!market || !this.callbacks) return;
    this.marketSession = new AbortController();
    const signal = this.marketSession.signal;
    if (this.status === 'live') this.setStatus('connecting');
    const wait = reservePublicRead();
    if (wait) {
      this.candleSession.abort();
      clearTimeout(this.candleTimer);
      this.setStatus('reconnecting', publicWaitReason());
      this.marketStartTimer = setTimeout(() => this.startMarket(), wait);
      return;
    }
    this.startCandles();
    let socket: WebSocket;
    try {
      socket = this.openSocket(STREAM);
    } catch {
      this.reconnect('Lighter WebSocket unavailable');
      return;
    }
    this.socket = socket;
    const prefix = 'lighter.' + market.marketId;
    const watermark = { nonce: this.checkpoints.read(prefix + '.nonce'), micros: this.checkpoints.read(prefix + '.micros') };
    const book = new LighterBook(watermark);
    let lastBookAt = 0;
    let lastPing = Date.now();
    const started = Date.now();
    const suffix = ':' + market.marketId;
    this.heartbeat = setInterval(() => {
      if (signal.aborted) return;
      const now = Date.now();
      if ((!lastBookAt && now - started > 12_000) || (lastBookAt && now - lastBookAt > BOOK_MAX_AGE_MS)) {
        this.reconnect(
          lastBookAt ? 'Lighter order book is stale' : 'Waiting for a fresh Lighter snapshot',
          true,
        );
      } else if (now - lastPing > 55_000 && socket.readyState === 1) {
        socket.send('{"type":"ping"}');
        lastPing = now;
      }
    }, 1000);
    socket.onopen = () => {
      if (signal.aborted) return;
      this.subscribedInterval = this.timeframe;
      for (const channel of [
        `order_book/${market.marketId}`,
        `trade/${market.marketId}`,
        `market_stats/${market.marketId}`,
        `candle/${market.marketId}/${this.timeframe}`,
      ]) {
        socket.send(JSON.stringify({ type: 'subscribe', channel }));
      }
    };
    socket.onclose = socket.onerror = () => {
      if (!signal.aborted) this.reconnect('Lighter WebSocket disconnected');
    };
    socket.onmessage = (event) => {
      if (signal.aborted) return;
      try {
        const frame: unknown = JSON.parse(event.data);
        if (!isRecord(frame)) return;
        if (frame.type === 'ping') {
          socket.send('{"type":"pong"}');
          return;
        }
        if (frame.error || frame.type === 'shutdown') {
          this.reconnect('Lighter stream interrupted');
          return;
        }
        if (
          frame.channel === 'order_book' + suffix &&
          (frame.type === 'subscribed/order_book' || frame.type === 'update/order_book')
        ) {
          const now = Date.now();
          const timestamp = lighterBookMicros(frame) / 1000;
          if (!isExchangeTimestampFresh(Math.floor(timestamp), now, BOOK_MAX_AGE_MS)) {
            this.reconnect('Lighter order book timestamp is stale', true);
            return;
          }
          let snapshot;
          try {
            snapshot = book.apply(market.coin, frame.type === 'subscribed/order_book', frame);
          } finally {
            this.checkpoints.advance(prefix + '.nonce', watermark.nonce);
            this.checkpoints.advance(prefix + '.micros', watermark.micros);
          }
          if (!snapshot) return;
          lastBookAt = Math.min(now, snapshot.timestamp);
          const ask = snapshot.asks[0],
            bid = snapshot.bids[0];
          if (!ask || !bid) {
            this.callbacks?.onQuoteExpired?.('Waiting for both sides of the Lighter book');
            this.setStatus('stale', 'Waiting for both sides of the Lighter book');
            return;
          }
          this.attempt = 0;
          this.callbacks?.onOrderBook(snapshot);
          this.setStatus('live');
          this.callbacks?.onTopQuote({
            coin: market.coin,
            bestBid: bid.price,
            bestAsk: ask.price,
            bestBidSize: bid.size,
            bestAskSize: ask.size,
            midPrice: snapshot.midPrice,
            spread: snapshot.spread,
            spreadPct: snapshot.spreadPct,
            bidRevision: bid.revision,
            askRevision: ask.revision,
            timestamp: snapshot.timestamp,
            receivedAt: now,
            source: 'l2',
          });
        } else if (
          frame.channel === 'candle' + suffix + ':' + this.timeframe &&
          (frame.type === 'subscribed/candle' || frame.type === 'update/candle')
        ) {
          if (typeof frame.timestamp === 'number' && frame.timestamp > Date.now() + 5000) return;
          for (const bar of parseLighterCandles(frame.candles, typeof frame.timestamp === 'number' ? frame.timestamp : undefined))
            this.callbacks?.onCandleUpdate(market.coin, this.timeframe, bar);
        } else if (
          frame.channel === 'trade' + suffix &&
          (frame.type === 'subscribed/trade' || frame.type === 'update/trade')
        ) {
          this.callbacks?.onTrades(
            market.coin,
            parseLighterTrades(frame, market),
            frame.type === 'subscribed/trade',
          );
        } else if (
          frame.channel === 'market_stats' + suffix &&
          isRecord(frame.market_stats) &&
          frame.market_stats.market_id === market.marketId &&
          frame.market_stats.symbol === market.coin &&
          typeof frame.timestamp === 'number' &&
          isExchangeTimestampFresh(frame.timestamp, Date.now(), BOOK_MAX_AGE_MS)
        ) {
          const id = market.marketId!;
          if (frame.timestamp <= this.checkpoints.read(prefix + '.mark')) return;
          this.checkpoints.advance(prefix + '.mark', frame.timestamp);
          this.wsStats.set(id, { data: frame.market_stats, at: frame.timestamp });
          const updated = applyLighterStats(
            this.markets[market.coin] ?? market,
            frame.market_stats,
            frame.timestamp,
          );
          this.markets[market.coin] = updated;
          this.callbacks?.onMarkets({ [market.coin]: updated });
          if (updated.markPrice > 0) this.callbacks?.onMarkPrices({ [market.coin]: updated.markPrice }, frame.timestamp);
        }
      } catch {
        this.reconnect('Lighter stream lost continuity. Requesting a new snapshot');
      }
    };
  }

  private startCandles() {
    clearTimeout(this.candleTimer);
    this.candleSession.abort();
    this.candleSession = new AbortController();
    const { signal } = this.candleSession;
    const { coin, timeframe } = this;
    const market = this.markets[coin];
    if (!market) return;
    const loadHistory = async (retryMs: number) => {
      const started = Date.now(),
        end = Math.floor(started / 1000);
      const start = end - 480 * TIMEFRAME_SECONDS[timeframe];
      try {
        const payload = await this.get(
          `candles?market_id=${market.marketId}&resolution=${timeframe}&start_timestamp=${start}&end_timestamp=${end}&count_back=480`,
          signal,
        );
        if (signal.aborted) return;
        const bars =
          isRecord(payload) && payload.code === 200 && payload.r === timeframe
            ? parseLighterCandles(payload.c)
            : [];
        if (!bars.length) throw Error('Empty candle history');
        this.callbacks?.onCandleError?.(null);
        this.callbacks?.onCandlesSnapshot(coin, timeframe, bars, started);
      } catch {
        if (signal.aborted) return;
        this.callbacks?.onCandleError?.(serverRetryAt > Date.now() ? publicWaitReason() : 'Lighter candle history unavailable. Retrying');
        this.candleTimer = setTimeout(() => void loadHistory(Math.min(60_000, retryMs * 2)), Math.max(retryMs, serverRetryAt - Date.now()));
      }
    };
    void loadHistory(5000);
  }

  disconnect() {
    this.session.abort();
    clearTimeout(this.directoryTimer);
    this.candleSession.abort();
    clearTimeout(this.candleTimer);
    this.stopSocket();
    this.callbacks = null;
    this.markets = {};
    this.attempt = 0;
    this.status = undefined;
  }
}
