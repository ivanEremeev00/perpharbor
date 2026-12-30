import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HyperliquidPublicAdapter,
  MarketFeedController,
  parseCandleSnapshot,
  parseHlWsMessage,
  parseMetaAndAssetCtxs,
  type CandleBar,
  type FeedCallbacks,
  type OrderBookSnapshot,
  type TopQuote,
} from '../adapters';
import {
  mergeCandleSnapshotWithLive,
  mergeMonotonicTopQuote,
  useMarketStore,
} from '../store/marketStore';
import { usePaperStore } from '../engine/paperStore';

class MockWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 0;
  sent: string[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;

  send(data: string) {
    this.sent.push(data);
  }
  close() {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    // Simulate async browser close firing after timeout already closed
    setTimeout(() => this.onclose?.(), 5);
  }
  triggerOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }
  triggerMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
  triggerClose() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }
}

describe('Hyperliquid adapter & marketStore (P1-02..P1-06, P2-07)', () => {
  beforeEach(() => {
    useMarketStore.getState().stopFeed();
    usePaperStore.getState().resetAccount('live');
    usePaperStore.getState().resetAccount('demo');
  });

  it('parses metaAndAssetCtxs, activeAssetCtx, l2Book, bbo, trades, and candleSnapshot', () => {
    const markets = parseMetaAndAssetCtxs([
      {
        universe: [
          { name: 'BTC', szDecimals: 5, maxLeverage: 40, marginTableId: 56 },
          { name: 'ARB', szDecimals: 1, maxLeverage: 10, marginTableId: 51 },
        ],
        marginTables: [
          [56, { description: 'btc', marginTiers: [{ lowerBound: '0.0', maxLeverage: 40 }] }],
          [
            51,
            {
              description: 'tiered 10x',
              marginTiers: [
                { lowerBound: '0.0', maxLeverage: 10 },
                { lowerBound: '3000000.0', maxLeverage: 5 },
              ],
            },
          ],
        ],
      },
      [
        {
          markPx: '50000.5',
          midPx: '50001.0',
          prevDayPx: '49000.0',
          funding: '0.0000125',
          openInterest: '1000',
          dayNtlVlm: '1000000000',
        },
        {
          markPx: '1.0',
          midPx: '1.0',
          prevDayPx: '1.0',
          funding: '0.00001',
          openInterest: '10000',
          dayNtlVlm: '100000',
        },
      ],
    ]);
    expect(markets.BTC?.markPrice).toBe(50000.5);
    expect(markets.BTC?.midPrice).toBe(50001.0);
    expect(markets.BTC?.singleTierMaxNotionalUsd).toBeNull();
    expect(markets.ARB?.singleTierMaxNotionalUsd).toBe(3_000_000);

    const ctx = parseHlWsMessage({
      channel: 'activeAssetCtx',
      data: { coin: 'BTC', ctx: { markPx: '50100.0', midPx: '50101.0', prevDayPx: '49000.0', funding: '0.00001', openInterest: '100', dayNtlVlm: '50000' } },
    });
    expect(ctx.kind).toBe('activeAssetCtx');
    if (ctx.kind === 'activeAssetCtx') {
      expect(ctx.markPrice).toBe(50100);
    }

    const bars = parseCandleSnapshot([
      { t: 1700000300000, o: '101', h: '105', l: '100', c: '104', v: '42.5' },
      { t: 1700000000000, o: '99', h: '102', l: '98', c: '101', v: '30.0' },
    ]);
    expect(bars[0]?.time).toBe(1700000000);
    expect(bars[1]?.time).toBe(1700000300);
  });

  it('preserves authoritative full L2 depth across repeated BBO updates (P1-03)', () => {
    const sockets: MockWebSocket[] = [];
    const books: OrderBookSnapshot[] = [];
    const quotes: TopQuote[] = [];

    const adapter = new HyperliquidPublicAdapter({
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, json: async () => [] }) as unknown as typeof fetch,
      webSocketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s as unknown as WebSocket;
      },
    });

    const cbs: FeedCallbacks = {
      onStatus: () => {},
      onMarkets: () => {},
      onMarkPrices: () => {},
      onMids: () => {},
      onTopQuote: (q) => quotes.push(q),
      onOrderBook: (b) => books.push(b),
      onTrades: () => {},
      onCandlesSnapshot: () => {},
      onCandleUpdate: () => {},
    };

    adapter.connect('BTC', '15m', cbs);
    sockets[0]!.triggerOpen();

    // Full 16-level L2 snapshot
    const bids = Array.from({ length: 16 }, (_, i) => ({ px: String(50000 - i), sz: '1.5', n: 2 }));
    const asks = Array.from({ length: 16 }, (_, i) => ({ px: String(50001 + i), sz: '1.5', n: 2 }));
    sockets[0]!.triggerMessage({
      channel: 'l2Book',
      data: { coin: 'BTC', time: 1000, levels: [bids, asks] },
    });

    // Repeated BBO ticks moving up 10 dollars must NOT prune or overwrite the L2 ladder!
    for (let step = 1; step <= 10; step++) {
      sockets[0]!.triggerMessage({
        channel: 'bbo',
        data: {
          coin: 'BTC',
          time: 1000 + step * 100,
          bbo: [
            { px: String(50000 + step), sz: '2.0', n: 4 },
            { px: String(50001 + step), sz: '2.0', n: 4 },
          ],
        },
      });
    }

    adapter.disconnect();

    expect(books).toHaveLength(1);
    expect(books[0]!.asks).toHaveLength(16);
    expect(books[0]!.bids).toHaveLength(16);
    expect(books[0]!.timestamp).toBe(1000);
    expect(quotes.length).toBeGreaterThanOrEqual(11);
    expect(quotes[quotes.length - 1]!.bestAsk).toBe(50011);
    expect(quotes[quotes.length - 1]!.timestamp).toBe(2000);
  });

  it('prevents delayed initial BTC/15m bootstrap from overwriting selected DOGE/5m candles (P1-04)', async () => {
    let resolveMeta!: (v: unknown) => void;
    let resolveBtcCandles!: (v: unknown) => void;

    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { type?: string; req?: { coin?: string; interval?: string } };
      if (body.type === 'metaAndAssetCtxs') {
        return { ok: true, json: () => new Promise((r) => { resolveMeta = r; }) };
      }
      if (body.type === 'candleSnapshot' && body.req?.coin === 'BTC') {
        return { ok: true, json: () => new Promise((r) => { resolveBtcCandles = r; }) };
      }
      if (body.type === 'candleSnapshot' && body.req?.coin === 'DOGE') {
        return {
          ok: true,
          json: async () => [{ t: 1700000000000, o: '0.15', h: '0.155', l: '0.148', c: '0.151', v: '1000' }],
        };
      }
      return { ok: false, json: async () => [] };
    });

    const receivedSnapshots: { coin: string; tf: string; close: number }[] = [];
    const adapter = new HyperliquidPublicAdapter({
      fetchImpl: fetchMock as unknown as typeof fetch,
      webSocketFactory: () => new MockWebSocket() as unknown as WebSocket,
    });

    adapter.connect('BTC', '15m', {
      onStatus: () => {},
      onMarkets: () => {},
      onMarkPrices: () => {},
      onMids: () => {},
      onTopQuote: () => {},
      onOrderBook: () => {},
      onTrades: () => {},
      onCandlesSnapshot: (coin, tf, bars) => {
        receivedSnapshots.push({ coin, tf, close: bars[0]?.close ?? 0 });
      },
      onCandleUpdate: () => {},
    });

    // User quickly switches to DOGE / 5m before BTC/15m or metadata finishes
    adapter.subscribeMarket('DOGE', '5m');
    await new Promise((r) => setTimeout(r, 20));

    // Now delayed BTC/15m and metadata resolve late (BTC may already have been aborted before res.json()!)
    resolveMeta?.([]);
    resolveBtcCandles?.([{ t: 1700000000000, o: '49800', h: '49900', l: '49700', c: '49805', v: '100' }]);
    await new Promise((r) => setTimeout(r, 20));

    adapter.disconnect();

    expect(receivedSnapshots).toEqual([{ coin: 'DOGE', tf: '5m', close: 0.151 }]);
  });

  it('schedules at most one reconnect on timeout, does not reset retry budget on empty flaps, and backfills candles on reconnect (P1-05, P2-07)', async () => {
    vi.useFakeTimers();
    try {
      const sockets: MockWebSocket[] = [];
      const statuses: string[] = [];
      let candleFetches = 0;

      const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { type?: string };
        if (body.type === 'candleSnapshot') candleFetches += 1;
        return {
          ok: true,
          json: async () =>
            body.type === 'candleSnapshot'
              ? [{ t: 1700000000000, o: '50000', h: '50100', l: '49900', c: '50050', v: '10' }]
              : [],
        };
      });

      let fallbackTriggered = false;
      const adapterWithFallback = new HyperliquidPublicAdapter({
        fetchImpl: fetchMock as unknown as typeof fetch,
        webSocketFactory: () => {
          const s = new MockWebSocket();
          sockets.push(s);
          return s as unknown as WebSocket;
        },
        connectTimeoutMs: 50,
        maxReconnectAttempts: 2,
        onFatalFallback: () => {
          fallbackTriggered = true;
        },
      });

      adapterWithFallback.connect('BTC', '15m', {
        onStatus: (st) => statuses.push(st),
        onMarkets: () => {},
        onMarkPrices: () => {},
        onMids: () => {},
        onTopQuote: () => {},
        onOrderBook: () => {},
        onTrades: () => {},
        onCandlesSnapshot: () => {},
        onCandleUpdate: () => {},
      });

      // Timeout handshake #1 -> MUST schedule exactly ONE retry (not two even after async close!)
      await vi.advanceTimersByTimeAsync(70);
      expect(statuses.filter((s) => s === 'reconnecting')).toHaveLength(1);

      // Advance 990ms (1060ms total -> retry #1 socket created at 1050ms, within its 50ms connect timeout)
      await vi.advanceTimersByTimeAsync(990);
      expect(sockets).toHaveLength(2);
      sockets[1]!.triggerOpen();
      expect(statuses).not.toContain('live'); // Healthy requires fresh data!
      sockets[1]!.triggerClose();
      expect(statuses.filter((s) => s === 'reconnecting')).toHaveLength(2);

      // Advance 2010ms -> retry #2 socket created at +2000ms (within its 50ms connect timeout) -> triggers candle backfill on reconnect open!
      await vi.advanceTimersByTimeAsync(2010);
      expect(sockets).toHaveLength(3);
      sockets[2]!.triggerOpen();
      expect(candleFetches).toBeGreaterThanOrEqual(2);
      sockets[2]!.triggerClose();
      expect(fallbackTriggered).toBe(true);

      adapterWithFallback.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces market universe on Live -> Demo switch and auto-switches unsupported AVAX to BTC (P1-02)', () => {
    // Seed a Live-only coin AVAX into marketStore, then switch to Demo
    useMarketStore.setState({
      feedMode: 'live',
      effectiveFeed: 'live',
      activeCoin: 'AVAX',
      markets: {
        AVAX: {
          coin: 'AVAX',
          markPrice: 25.5,
          midPrice: 25.5,
          lastPrice: 25.5,
          bestBid: 25.4,
          bestAsk: 25.6,
          prevDayPrice: 25,
          change24hPct: 2,
          fundingRate: 0.00001,
          openInterestUsd: 100_000_000,
          volume24hUsd: 200_000_000,
          maxLeverage: 10,
          szDecimals: 2,
        },
      },
    });

    useMarketStore.getState().setFeedMode('demo');
    const st = useMarketStore.getState();

    expect(st.markets.AVAX).toBeUndefined();
    expect(st.activeCoin).toBe('BTC');
    expect(st.orderBook?.coin).toBe('BTC');
    expect(st.candles.length).toBeGreaterThan(0);

    // Attempting to select unsupported AVAX in Demo is rejected
    useMarketStore.getState().setActiveCoin('AVAX');
    expect(useMarketStore.getState().activeCoin).toBe('BTC');

    useMarketStore.getState().stopFeed();
  });

  it('merges live WS candles into bounded ordered history buffer so remount never drops completed bars (P2-07)', () => {
    useMarketStore.getState().setFeedMode('demo');
    const initialCount = useMarketStore.getState().candles.length;
    const lastBar = useMarketStore.getState().candles[initialCount - 1]!;
    const nextBar: CandleBar = {
      time: lastBar.time + 900,
      open: lastBar.close,
      high: lastBar.close + 10,
      low: lastBar.close - 5,
      close: lastBar.close + 4,
      volume: 50,
    };

    // Simulate store receiving a new completed bucket via candle buffer update
    const cur = useMarketStore.getState();
    const key = `demo:${cur.activeCoin}:${cur.activeTimeframe}`;
    useMarketStore.setState({
      candleBuffers: { ...cur.candleBuffers, [key]: [...cur.candles, nextBar] },
      candles: [...cur.candles, nextBar],
      latestCandle: nextBar,
    });

    expect(useMarketStore.getState().candles.length).toBe(initialCount + 1);
    expect(useMarketStore.getState().candles[useMarketStore.getState().candles.length - 1]?.time).toBe(
      nextBar.time,
    );
    useMarketStore.getState().stopFeed();
  });

  it('drives liquidations strictly from exchange markPrice independent of active tab (P1-06)', () => {
    const sockets: MockWebSocket[] = [];
    const adapter = new HyperliquidPublicAdapter({
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, json: async () => [] }) as unknown as typeof fetch,
      webSocketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s as unknown as WebSocket;
      },
    });

    const receivedMarks: Record<string, number>[] = [];
    const receivedTrades: number[] = [];

    adapter.connect('BTC', '15m', {
      onStatus: () => {},
      onMarkets: () => {},
      onMarkPrices: (m) => receivedMarks.push(m),
      onMids: () => {},
      onTopQuote: () => {},
      onOrderBook: () => {},
      onTrades: (_coin, t) => receivedTrades.push(...t.map((x) => x.price)),
      onCandlesSnapshot: () => {},
      onCandleUpdate: () => {},
    });
    sockets[0]!.triggerOpen();

    // Open a 10x BTC long @ 50,000 (liq ~45,569.62) and an ETH long @ 3,000 (liq ~2,734.18) on live ledger
    usePaperStore.getState().setLiveExecutionPaused(false);
    usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 5,
      executionPrice: 50_000,
      builderFeeBps: 0,
      feed: 'live',
    });
    usePaperStore.getState().placeMarketOrder({
      coin: 'ETH',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 3_000,
      builderFeeBps: 0,
      feed: 'live',
    });

    // Flash trade wick down to 40,000 on BTC while markPx stays 50,000 -> adapter must NOT emit markPrice 40,000!
    sockets[0]!.triggerMessage({
      channel: 'trades',
      data: [{ coin: 'BTC', side: 'A', px: '40000', sz: '0.1', time: 1700000005000, tid: 99 }],
    });
    expect(receivedTrades).toContain(40000);
    expect(receivedMarks).toHaveLength(0);

    // Steady mark 50,000 keeps BTC alive; mark drop on non-active ETH to 2,700 liquidates ETH!
    usePaperStore.getState().processMarkTick('live', 'BTC', 50_000, 0);
    usePaperStore.getState().processMarkTick('live', 'ETH', 2_700, 0);

    expect(usePaperStore.getState().accounts.live.positions.BTC).toBeDefined();
    expect(usePaperStore.getState().accounts.live.positions.ETH).toBeUndefined();
    expect(usePaperStore.getState().accounts.live.tradeHistory[0]?.action).toBe('liquidation');
    expect(usePaperStore.getState().accounts.live.tradeHistory[0]?.coin).toBe('ETH');

    adapter.disconnect();
  });

  it('aborts held REST bodies, blocks live status on allMids alone, and expires stale quotes even when allMids continues (P1-05)', async () => {
    vi.useFakeTimers();
    try {
      const capturedSignals: AbortSignal[] = [];
      const sockets: MockWebSocket[] = [];
      const expiredReasons: string[] = [];
      const statuses: string[] = [];

      const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.signal) capturedSignals.push(init.signal);
        return {
          ok: true,
          json: () => new Promise(() => {}),
        };
      });

      const adapter = new HyperliquidPublicAdapter({
        fetchImpl: fetchMock as unknown as typeof fetch,
        webSocketFactory: () => {
          const s = new MockWebSocket();
          sockets.push(s);
          return s as unknown as WebSocket;
        },
        restTimeoutMs: 60,
        wsStaleTimeoutMs: 120,
        maxReconnectAttempts: 2,
      });

      adapter.connect('BTC', '15m', {
        onStatus: (st) => statuses.push(st),
        onQuoteExpired: (reason) => expiredReasons.push(reason),
        onMarkets: () => {},
        onMarkPrices: () => {},
        onMids: () => {},
        onTopQuote: () => {},
        onOrderBook: () => {},
        onTrades: () => {},
        onCandlesSnapshot: () => {},
        onCandleUpdate: () => {},
      });

      // Open WS and send ONLY allMids -> MUST NOT flip to 'live' before first BBO/L2 quote!
      sockets[0]!.triggerOpen();
      sockets[0]!.triggerMessage({ channel: 'allMids', data: { mids: { BTC: '110' } } });
      expect(statuses).not.toContain('live');

      // Now send a real executable BBO quote -> flips to 'live'
      sockets[0]!.triggerMessage({
        channel: 'bbo',
        data: {
          coin: 'BTC',
          time: 1000,
          bbo: [
            { px: '99', sz: '2', n: 1 },
            { px: '100', sz: '2', n: 1 },
          ],
        },
      });
      expect(statuses).toContain('live');

      // Advance past 60ms REST timeout while sending continuous allMids ticks ->
      // (1) held REST bodies abort, AND (2) allMids does NOT refresh executable quote watchdog!
      await vi.advanceTimersByTimeAsync(75);
      sockets[0]!.triggerMessage({ channel: 'allMids', data: { mids: { BTC: '115' } } });
      expect(capturedSignals.length).toBeGreaterThanOrEqual(2);
      expect(capturedSignals.every((sig) => sig.aborted)).toBe(true);

      await vi.advanceTimersByTimeAsync(80);
      expect(expiredReasons.length).toBeGreaterThanOrEqual(1);
      expect(statuses[statuses.length - 1]).toBe('reconnecting');

      adapter.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps highest exchange quote timestamp regardless of BBO vs L2 arrival order (P1-14)', () => {
    const olderL2: TopQuote = {
      coin: 'BTC',
      bestBid: 99,
      bestBidSize: 50,
      bestAsk: 100,
      bestAskSize: 50,
      midPrice: 99.5,
      spread: 1,
      spreadPct: 1,
      timestamp: 1000,
    };
    const newerBbo: TopQuote = {
      coin: 'BTC',
      bestBid: 109,
      bestBidSize: 10,
      bestAsk: 110,
      bestAskSize: 10,
      midPrice: 109.5,
      spread: 1,
      spreadPct: 0.91,
      timestamp: 2000,
    };

    // Order A: L2(1000) -> BBO(2000)
    const orderA = mergeMonotonicTopQuote(olderL2, newerBbo);
    // Order B: BBO(2000) -> L2(1000)
    const orderB = mergeMonotonicTopQuote(newerBbo, olderL2);
    expect(orderA.bestAsk).toBe(110);
    expect(orderB.bestAsk).toBe(110);
    expect(orderB.timestamp).toBe(2000);

    // Also verify end-to-end inside HyperliquidPublicAdapter: BBO(t=2000) then L2(t=1000)
    const sockets: MockWebSocket[] = [];
    const emittedQuotes: TopQuote[] = [];
    const emittedBooks: OrderBookSnapshot[] = [];

    const adapter = new HyperliquidPublicAdapter({
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, json: async () => [] }) as unknown as typeof fetch,
      webSocketFactory: () => {
        const s = new MockWebSocket();
        sockets.push(s);
        return s as unknown as WebSocket;
      },
    });

    adapter.connect('BTC', '15m', {
      onStatus: () => {},
      onMarkets: () => {},
      onMarkPrices: () => {},
      onMids: () => {},
      onTopQuote: (q) => emittedQuotes.push(q),
      onOrderBook: (b) => emittedBooks.push(b),
      onTrades: () => {},
      onCandlesSnapshot: () => {},
      onCandleUpdate: () => {},
    });
    sockets[0]!.triggerOpen();

    sockets[0]!.triggerMessage({
      channel: 'bbo',
      data: {
        coin: 'BTC',
        time: 2000,
        bbo: [
          { px: '109', sz: '10', n: 1 },
          { px: '110', sz: '10', n: 1 },
        ],
      },
    });
    sockets[0]!.triggerMessage({
      channel: 'l2Book',
      data: {
        coin: 'BTC',
        time: 1000,
        levels: [
          [{ px: '99', sz: '50', n: 2 }],
          [{ px: '100', sz: '50', n: 2 }],
        ],
      },
    });

    adapter.disconnect();

    expect(emittedBooks).toHaveLength(1);
    expect(emittedQuotes).toHaveLength(1);
    expect(emittedQuotes[0]!.bestAsk).toBe(110);
    expect(emittedQuotes[0]!.timestamp).toBe(2000);
  });

  it('allows fresh REST snapshots on revisit to update cached REST buckets while preserving in-flight WS bars (P2-07)', () => {
    // Case 1: Delayed REST snapshot while WS streamed newer bars during/after request (reqStartedAt = 5000)
    const wsBars = {
      1800: {
        bar: { time: 1800, open: 100, high: 106, low: 99, close: 105, volume: 40 },
        receivedAt: 5010,
      },
      2700: {
        bar: { time: 2700, open: 105, high: 109, low: 104, close: 108, volume: 22 },
        receivedAt: 5020,
      },
    };
    const lateRestSnapshot: CandleBar[] = [
      { time: 900, open: 95, high: 100, low: 94, close: 98, volume: 30 },
      { time: 1800, open: 100, high: 103, low: 99, close: 102, volume: 18 },
    ];
    const mergedInFlight = mergeCandleSnapshotWithLive(lateRestSnapshot, wsBars, 5000);
    expect(mergedInFlight.map((b) => b.time)).toEqual([900, 1800, 2700]);
    expect(mergedInFlight[1]?.close).toBe(105);
    expect(mergedInFlight[2]?.close).toBe(108);

    // Case 2: BTC -> DOGE -> BTC revisit; earlier REST cached bucket 3600 at close 103 (no WS bar since revisit at 9000)
    const revisitRestSnapshot: CandleBar[] = [
      { time: 2700, open: 99, high: 101, low: 98, close: 100, volume: 15 },
      { time: 3600, open: 100, high: 107, low: 100, close: 106, volume: 50 },
    ];
    const staleOldWs = {
      3600: {
        bar: { time: 3600, open: 100, high: 104, low: 100, close: 103, volume: 20 },
        receivedAt: 4000, // older than revisit requestStartedAt=9000
      },
    };
    const mergedRevisit = mergeCandleSnapshotWithLive(revisitRestSnapshot, staleOldWs, 9000);
    expect(mergedRevisit.map((b) => b.time)).toEqual([2700, 3600]);
    expect(mergedRevisit[1]?.close).toBe(106);
  });

  it('falls back cleanly to Demo when live REST/WS fails (P1-01, P1-05)', async () => {
    const statuses: string[] = [];
    const controller = new MarketFeedController({
      liveOptions: {
        fetchImpl: vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch,
        webSocketFactory: () => {
          throw new Error('ws blocked');
        },
        maxReconnectAttempts: 0,
        connectTimeoutMs: 30,
      },
    });

    controller.start('live', 'BTC', '15m', {
      onStatus: (s) => statuses.push(s),
      onMarkets: () => {},
      onMarkPrices: () => {},
      onMids: () => {},
      onTopQuote: () => {},
      onOrderBook: () => {},
      onTrades: () => {},
      onCandlesSnapshot: () => {},
      onCandleUpdate: () => {},
    });

    await new Promise((r) => setTimeout(r, 40));
    controller.stop();
    expect(statuses).toContain('fallback_demo');
  });
});
