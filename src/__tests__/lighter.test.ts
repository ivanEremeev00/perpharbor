import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarketFeedController } from '../adapters';
import { useMarketStore } from '../store/marketStore';
import { usePaperStore } from '../engine/paperStore';
import { LighterPublicAdapter } from '../adapters/lighter';
import {
  applyLighterStats,
  LighterBook,
  parseLighterCandles,
  parseLighterMarkets,
  parseLighterTrades,
} from '../adapters/lighterProtocol';
import type { FeedCallbacks } from '../adapters/types';

const btc = {
  market_id: 1,
  symbol: 'BTC',
  market_type: 'perp',
  status: 'active',
  multiplier: '1.0',
  mark_price: '60372.4',
  min_base_amount: '0.00007',
  min_quote_amount: '10',
  order_quote_limit: '500000',
  supported_price_decimals: 1,
  supported_size_decimals: 5,
  min_initial_margin_fraction: 200,
  maintenance_margin_fraction: 120,
  taker_fee: '0.0120',
  maker_fee: '0.0000',
  daily_price_change: -2,
  daily_quote_token_volume: 830,
  open_interest: 5,
  open_interest_usd: '600000',
};
const marketRows = { code: 200, order_book_details: [btc, { ...btc, market_id: 0, symbol: 'ETH' }] };
const levels = (price: number, size: number) => ({ price: String(price), size: String(size) });
function frame(snapshot: boolean, lastNonce: number, nonce: number, bid: number, id = 1, time = Date.now()) {
  return {
    channel: 'order_book:' + id,
    type: snapshot ? 'subscribed/order_book' : 'update/order_book',
    timestamp: time,
    order_book: {
      nonce,
      begin_nonce: lastNonce,
      last_updated_at: time * 1000,
      bids: [levels(bid, 1)],
      asks: [levels(60100, 2)],
    },
  };
}

function callbacks() {
  return {
    onStatus: vi.fn(),
    onQuoteExpired: vi.fn(),
    onDirectoryPending: vi.fn(),
    onMarkets: vi.fn(),
    onMarkPrices: vi.fn(),
    onMids: vi.fn(),
    onTopQuote: vi.fn(),
    onOrderBook: vi.fn(),
    onTrades: vi.fn(),
    onCandlesSnapshot: vi.fn(),
    onCandleUpdate: vi.fn(),
    onCandleError: vi.fn(),
  } satisfies FeedCallbacks;
}
class Socket {
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  emit(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

describe('Lighter public protocol', () => {
  it('uses explicit instrument units and excludes unavailable or unsupported contracts', () => {
    const markets = parseLighterMarkets({
      code: 200,
      order_book_details: [
        btc,
        { ...btc, symbol: 'SPOT', market_type: 'spot' },
        { ...btc, symbol: 'HALTED', status: 'inactive' },
        { ...btc, symbol: 'RESTRICTED', market_config: { force_reduce_only: true } },
        { ...btc, symbol: 'OTHER', multiplier: '2' },
        { ...btc, symbol: 'BROKEN', min_base_amount: null },
      ],
    });
    expect(Object.keys(markets)).toEqual(['BTC']);
    const market = markets.BTC!;
    expect(market).toMatchObject({
      marketId: 1,
      szDecimals: 5,
      maxLeverage: 50,
      openInterestUsd: 600000,
      fundingRate: null,
      rules: {
        priceDecimals: 1,
        minBase: 0.00007,
        minQuote: 10,
        maxOrderQuote: 500000,
        takerFeeBps: 1.2,
        maintenanceRate: 0.012,
      },
    });
    expect(
      applyLighterStats(market, {
        current_funding_rate: '-0.0011',
        funding_rate: '0.0020',
        funding_timestamp: 1000,
        open_interest_usd: 100100,
        open_interest: 999,
        daily_quote_token_volume: 789,
      }),
    ).toMatchObject({
      fundingRate: expect.closeTo(-0.000011, 12),
      lastFunding: { rate: 0.00002, timestamp: 1000 },
      openInterestUsd: 100100,
      volume24hUsd: 789,
    });
  });

  it('uses base volume, millisecond bar start and the taker side, merging liquidation duplicates', () => {
    const t = 1_700_000_000_000;
    const raw = { t, o: 11, h: 12, l: 9, c: 10, v: 3, V: 32 };
    expect(parseLighterCandles([raw, { ...raw, c: 11 }, { ...raw, l: -1 }])).toEqual([
      { time: t / 1000, open: 11, high: 12, low: 9, close: 11, volume: 3 },
    ]);
    const market = parseLighterMarkets(marketRows).BTC!;
    const trade = {
      market_id: 1,
      price: '10.5',
      size: '2.1',
      trade_id_str: '90071992547409935',
      is_maker_ask: false,
      timestamp: t,
    };
    const trades = parseLighterTrades(
      {
        trades: [trade, { ...trade, is_maker_ask: true, trade_id_str: '9', timestamp: t - 1 }],
        liquidation_trades: [trade, { ...trade, market_id: 0 }],
      },
      market,
    );
    expect(trades.map((tick) => [tick.id, tick.side, tick.size])).toEqual([
      ['9', 'buy', 2.1],
      [trade.trade_id_str, 'sell', 2.1],
    ]);
  });

  it('replaces snapshots, applies absolute sizes and deletions, and rejects broken chains', () => {
    const book = new LighterBook();
    expect(() => book.apply('BTC', false, frame(false, 0, 5, 60000))).toThrow(/gap/);
    const first = frame(true, 0, 5, 60000);
    first.order_book.bids.push(levels(59900, 4));
    book.apply('BTC', true, first);
    const diff = frame(false, 5, 99, 60010);
    diff.order_book.bids.push(levels(60000, 0), levels(59900, 3));
    const updated = book.apply('BTC', false, diff);
    expect(updated?.bids.map((row) => [row.price, row.size, row.total])).toEqual([
      [60010, 1, 1],
      [59900, 3, 4],
    ]);
    expect(book.apply('BTC', false, diff)).toBeNull();
    expect(() => book.apply('BTC', false, frame(false, 98, 102, 60020))).toThrow(/gap/);
    expect(() => book.apply('BTC', true, frame(true, 0, 4, 59950))).toThrow(/older than observed|second book snapshot/);
    const recovered = new LighterBook();
    expect(recovered.apply('BTC', true, frame(true, 0, 300, 59950))?.bids).toHaveLength(1);
    expect(() => recovered.apply('BTC', false, frame(false, 300, 301, 60500))).toThrow(/Crossed/);
  });
});

describe('Lighter connection lifecycle', () => {
  afterEach(() => vi.useRealTimers());

  it('revokes quotes on gaps and disconnects, rejects late socket and REST callbacks, and backfills after resync', async () => {
    vi.useFakeTimers();
    const sockets: Socket[] = [],
      histories: Array<(r: Response) => void> = [];
    const cb = callbacks();
    const request = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('orderBookDetails')) return Response.json(marketRows);
      return new Promise<Response>((resolve) => histories.push(resolve));
    });
    const adapter = new LighterPublicAdapter(request, () => {
      const sock = new Socket();
      sockets.push(sock);
      return sock as unknown as WebSocket;
    });
    adapter.connect('BTC', '15m', cb);
    await vi.advanceTimersByTimeAsync(0);
    const old = sockets[0]!;
    old.onopen!();
    expect(old.sent.map((raw) => JSON.parse(raw).channel)).toEqual([
      'order_book/1',
      'trade/1',
      'market_stats/1',
      'candle/1/15m',
    ]);
    old.emit(frame(true, 0, 10, 60000));
    expect(cb.onStatus).toHaveBeenLastCalledWith('live', undefined);
    const late = old.onmessage!;
    old.emit(frame(false, 9, 20, 60020));
    expect(cb.onQuoteExpired).toHaveBeenCalledTimes(1);
    expect(cb.onStatus.mock.lastCall?.[0]).toBe('reconnecting');
    late({ data: JSON.stringify(frame(true, 0, 100, 59900)) });
    expect(cb.onOrderBook).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1100);
    const fresh = sockets[1]!;
    fresh.emit(frame(true, 0, 300, 59900));
    expect(cb.onOrderBook.mock.lastCall?.[0].bids[0].price).toBe(59900);
    adapter.subscribeMarket('ETH', '1m');
    const eth = sockets[2]!;
    const bar = { t: Math.floor(Date.now() / 60_000) * 60_000 - 60_000, o: 11, h: 12, l: 10, c: 12, v: 2 };
    for (const resolve of histories.slice(0, 2)) resolve(Response.json({ code: 200, r: '15m', c: [bar] }));
    histories[2]!(Response.json({ code: 200, r: '1m', c: [bar] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(cb.onCandlesSnapshot).toHaveBeenCalledTimes(1);
    expect(cb.onCandlesSnapshot.mock.lastCall?.slice(0, 2)).toEqual(['ETH', '1m']);
    eth.emit({ type: 'update/candle', channel: 'candle:1:15m', candles: [bar] });
    expect(cb.onCandleUpdate).not.toHaveBeenCalled();
    eth.emit({
      type: 'update/candle',
      channel: 'candle:0:1m',
      candles: [bar, { ...bar, t: bar.t + 60_000 }],
    });
    expect(cb.onCandleUpdate).toHaveBeenCalledTimes(2);
    eth.emit(frame(true, 0, 350, 60000, 0));
    eth.onclose!();
    expect(cb.onStatus.mock.lastCall?.[0]).toBe('reconnecting');
    adapter.disconnect();
    await vi.advanceTimersByTimeAsync(35_000);
    expect(sockets).toHaveLength(3);
  });

  it('rejects a stale initial snapshot before publishing any quote', async () => {
    vi.useFakeTimers();
    const cb = callbacks(),
      sock = new Socket();
    const adapter = new LighterPublicAdapter(
      async () => Response.json(marketRows),
      () => sock as unknown as WebSocket,
    );
    adapter.connect('BTC', '15m', cb);
    await vi.advanceTimersByTimeAsync(0);
    sock.emit(frame(true, 0, 8, 59800, 1, Date.now() - 31_000));
    expect(cb.onOrderBook).not.toHaveBeenCalled();
    expect(cb.onTopQuote).not.toHaveBeenCalled();
    expect(cb.onStatus.mock.lastCall?.[0]).toBe('stale');
    adapter.disconnect();
  });
  it('expires a silent book while the other public channels are healthy', async () => {
    vi.useFakeTimers();
    const cb = callbacks();
    const socket = new Socket();
    const adapter = new LighterPublicAdapter(
      async () => Response.json(marketRows),
      () => socket as unknown as WebSocket,
    );
    adapter.connect('BTC', '1m', cb);
    await vi.advanceTimersByTimeAsync(0);
    socket.emit(frame(true, 0, 100, 59900));
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(5000);
      socket.emit({
        channel: 'market_stats:1',
        type: 'update/market_stats',
        timestamp: Date.now(),
        market_stats: { market_id: 1, symbol: 'BTC', mark_price: '59950' },
      });
      socket.emit({ channel: 'trade:1', type: 'update/trade', trades: [] });
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(cb.onMarkPrices).toHaveBeenCalledTimes(6);
    expect(cb.onTopQuote).toHaveBeenCalledTimes(1);
    expect(cb.onQuoteExpired).toHaveBeenCalledOnce();
    expect(cb.onStatus.mock.lastCall?.[0]).toBe('stale');
    adapter.disconnect();
  });
});

it('discards delayed same-symbol callbacks across venue switches and clears the chart before the new snapshot', () => {
  const starts = vi.spyOn(MarketFeedController.prototype, 'start').mockImplementation(() => {});
  const market = parseLighterMarkets(marketRows).BTC!;
  const bar = { time: 1600000000, open: 100, close: 101, high: 102, low: 98, volume: 1 };
  try {
    const state = useMarketStore.getState();
    state.startFeed('live', { activeCoin: 'BTC', venue: 'hyperliquid', activeTimeframe: '15m' });
    const hl = starts.mock.calls[0]![3];
    hl.onCandlesSnapshot('BTC', '15m', [bar]);
    state.setVenue('lighter');
    expect(useMarketStore.getState().candles).toHaveLength(0);
    const lighter = starts.mock.calls[1]![3];
    lighter.onMarkets({ BTC: market }, true);
    lighter.onCandlesSnapshot('BTC', '15m', [{ ...bar, close: 102 }]);
    hl.onMarkets({ BTC: { ...market, markPrice: 9 } }, true);
    hl.onMarkPrices({ BTC: 9 });
    hl.onCandleUpdate('BTC', '15m', bar);
    hl.onTrades('BTC', [{ coin: 'BTC', price: 9, size: 1, id: 'old', timestamp: Date.now(), side: 'sell' }]);
    hl.onOrderBook(new LighterBook().apply('BTC', true, frame(true, 0, 1, 60000))!);
    hl.onStatus('live');
    const active = useMarketStore.getState();
    expect(active.markets.BTC?.markPrice).toBe(market.markPrice);
    expect(active.candles[0]?.close).toBe(102);
    expect(active.trades).toEqual([]);
    expect(active.orderBook).toBeNull();
    expect(usePaperStore.getState().liveExecutionPaused).toBe(true);
  } finally {
    useMarketStore.getState().stopFeed();
    starts.mockRestore();
  }
});

it('keeps candle updates monotonic within a bar and discards future buckets', () => {
  const starts = vi.spyOn(MarketFeedController.prototype, 'start').mockImplementation(() => {});
  try {
    useMarketStore.getState().startFeed('live', { venue: 'lighter', activeCoin: 'BTC', activeTimeframe: '15m' });
    const feed = starts.mock.calls[0]![3];
    const t = Math.floor(Date.now() / 900000) * 900000;
    const raw = { t, o: 100, c: 102, l: 99, h: 106, v: 11, i: 51 };
    for (const [row, time] of [[raw, t], [{ ...raw, c: 100, i: 49 }, t],
      [{ ...raw, c: 100, v: 4 }, t], [{ ...raw, c: 101 }, t - 1], [{ ...raw, t: t + 900000 }, t]] as const) {
      for (const bar of parseLighterCandles([row], time)) feed.onCandleUpdate('BTC', '15m', bar);
    }
    expect(useMarketStore.getState().latestCandle).toMatchObject({ time: t / 1000, close: 102, volume: 11 });
  } finally { useMarketStore.getState().stopFeed(); starts.mockRestore(); }
});

it('switches Hyperliquid intervals on the current controller without invalidating the book', () => {
  const starts = vi.spyOn(MarketFeedController.prototype, 'start').mockImplementation(() => {});
  const subscriptions = vi.spyOn(MarketFeedController.prototype, 'subscribeMarket');
  try {
    useMarketStore.getState().startFeed('live', { venue: 'hyperliquid', activeCoin: 'BTC', activeTimeframe: '15m' });
    const feed = starts.mock.calls[0]![3];
    const snapshot = new LighterBook().apply('BTC', true, frame(true, 0, 10, 60000))!;
    feed.onOrderBook(snapshot);
    for (let i = 0; i < 32; i++) useMarketStore.getState().setActiveTimeframe(i % 2 ? '15m' : '1m');
    expect(starts).toHaveBeenCalledTimes(1);
    expect(subscriptions).toHaveBeenCalledTimes(32);
    expect(useMarketStore.getState().orderBook).toBe(snapshot);
  } finally { useMarketStore.getState().stopFeed(); subscriptions.mockRestore(); starts.mockRestore(); }
});

it('revokes executable depth on exchange time regression until a current snapshot arrives', async () => {
  vi.useFakeTimers();
  const sockets: Socket[] = [];
  const cb = callbacks();
  const adapter = new LighterPublicAdapter(async () => Response.json(marketRows), () => {
    const socket = new Socket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  try {
    adapter.connect('BTC', '1m', cb);
    await vi.advanceTimersByTimeAsync(0);
    const t = Date.now();
    sockets[0]!.emit(frame(true, 0, 10, 59900, 1, t));
    const removal = frame(false, 10, 11, 59900, 1, t - 1);
    removal.order_book.asks = [levels(60100, 0)];
    sockets[0]!.emit(removal);
    expect(cb.onQuoteExpired).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1100);
    sockets[1]!.emit(frame(true, 0, 10, 59900));
    expect(cb.onQuoteExpired).toHaveBeenCalledTimes(2);
    expect(cb.onTopQuote).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2100);
    sockets[2]!.emit(frame(true, 0, 12, 59900));
    expect(cb.onTopQuote).toHaveBeenCalledTimes(2);
  } finally { adapter.disconnect(); vi.useRealTimers(); }
});

it.each([
  { stage: 'startup', listed: true },
  { stage: 'refresh', listed: true },
  { stage: 'startup', listed: false },
])('waits for the $stage directory before resolving a saved market (ETH listed = $listed)', ({ stage, listed }) => {
  const starts = vi.spyOn(MarketFeedController.prototype, 'start').mockImplementation(() => {});
  const subscriptions = vi.spyOn(MarketFeedController.prototype, 'subscribeMarket');
  const stops = vi.spyOn(MarketFeedController.prototype, 'stop');
  const markets = parseLighterMarkets(marketRows);
  try {
    usePaperStore.setState(usePaperStore.getInitialState(), true);
    const paper = usePaperStore.getState();
    paper.selectMarket('lighter', 'ETH', 'live', markets.ETH);
    paper.resetAccount();
    const store = useMarketStore.getState();
    store.startFeed('live', { activeCoin: 'BTC', venue: 'lighter', activeTimeframe: '15m' });
    const feed = starts.mock.calls[0]![3];
    if (stage === 'refresh') {
      feed.onMarkets({ BTC: markets.BTC! }, true);
      expect(useMarketStore.getState().directoryReady).toBe(true);
      feed.onDirectoryPending!();
    }
    feed.onStatus('reconnecting', 'HTTP 429');
    feed.onMarkets({ BTC: markets.BTC! }); // A partial update cannot establish which symbols are missing.
    store.setActiveCoin('ETH');
    expect(useMarketStore.getState()).toMatchObject({
      activeCoin: 'ETH', directoryReady: false, status: 'reconnecting', statusReason: 'HTTP 429',
    });
    expect(subscriptions).toHaveBeenCalledWith('ETH', '15m');
    expect(stops).not.toHaveBeenCalled();
    expect(usePaperStore.getState().liveExecutionPaused).toBe(true);
    feed.onMarkets(listed ? markets : { BTC: markets.BTC! }, true);
    expect(useMarketStore.getState().directoryReady).toBe(true);
    if (listed) {
      expect(stops).not.toHaveBeenCalled();
      expect(usePaperStore.getState().liveExecutionPaused).toBe(true);
      feed.onOrderBook(new LighterBook().apply('ETH', true, frame(true, 0, 5, 60000, 0))!);
      expect(useMarketStore.getState().status).toBe('live');
      expect(usePaperStore.getState().liveExecutionPaused).toBe(false);
    } else {
      expect(useMarketStore.getState().status).toBe('archived');
      expect(stops).toHaveBeenCalledOnce();
      expect(usePaperStore.getState().liveExecutionPaused).toBe(true);
    }
  } finally {
    useMarketStore.getState().stopFeed();
    stops.mockRestore(); subscriptions.mockRestore(); starts.mockRestore();
  }
});

it('recovers the directory before opening the selected book and keeps refreshing its rules every five minutes', async () => {
  vi.useFakeTimers();
  const cb = callbacks();
  const sockets: Socket[] = [];
  const requests: number[] = [];
  const started = Date.now();
  const adapter = new LighterPublicAdapter(async url => {
    if (!String(url).includes('orderBookDetails')) return Response.json({ code: 200, r: '15m', c: [
      { t: Math.floor(Date.now() / 900000) * 900000, o: 100, c: 100, h: 101, l: 99, v: 1 },
    ] });
    requests.push(Date.now() - started);
    if (requests.length === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '4' } });
    const minQuote = requests.length === 1 ? '10' : String((requests.length - 2) * 250);
    return Response.json({ ...marketRows, order_book_details: marketRows.order_book_details.map(m => ({
      ...m, min_quote_amount: m.symbol === 'ETH' ? minQuote : m.min_quote_amount,
    })) });
  }, () => {
    const socket = new Socket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  // Keep the book fresh across the real five-minute schedule on virtual time.
  let id = 1, nonce = 0;
  const heartbeat = setInterval(() => {
    const socket = sockets.at(-1);
    if (socket?.readyState !== 1) return;
    const previous = nonce;
    nonce += 1;
    socket.emit(frame(previous === 0, previous, nonce, 60000, id));
  }, 5000);
  try {
    adapter.connect('BTC', '15m', cb);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(requests).toEqual([0, 300_000]);
    expect(cb.onDirectoryPending).toHaveBeenCalledOnce();
    expect(cb.onStatus.mock.lastCall?.[1]).toMatch(/429/);
    adapter.subscribeMarket('ETH', '15m');
    adapter.subscribeMarket('BTC', '1m');
    adapter.subscribeMarket('ETH', '15m');
    id = 0;
    nonce = 0;
    await vi.advanceTimersByTimeAsync(3999);
    expect(sockets).toHaveLength(1);
    expect(cb.onMarkets.mock.lastCall?.[0].ETH.rules.minQuote).toBe(10);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toEqual([0, 300_000, 304_000]);
    expect(cb.onMarkets.mock.lastCall?.[0].ETH.rules.minQuote).toBe(250);
    expect(sockets).toHaveLength(2);
    sockets[1]!.onopen!();
    expect(sockets[1]!.sent.map(raw => JSON.parse(raw).channel)).toContain('order_book/0');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(requests).toEqual([0, 300_000, 304_000, 604_000]);
    expect(cb.onMarkets.mock.lastCall?.[0].ETH.rules.minQuote).toBe(500);
    expect(cb.onOrderBook.mock.lastCall?.[0].coin).toBe('ETH');
    expect(cb.onStatus.mock.lastCall?.[0]).toBe('live');
    expect(sockets).toHaveLength(2);
    adapter.disconnect();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(requests).toHaveLength(4);
  } finally {
    clearInterval(heartbeat);
    adapter.disconnect();
    vi.useRealTimers();
  }
});
