import { describe, expect, it, vi } from 'vitest';
import {
  MarketFeedController,
  parseCandleSnapshot,
  parseHlWsMessage,
  parseMetaAndAssetCtxs,
} from '../adapters';

describe('Hyperliquid parsers & fallback', () => {
  it('parses metaAndAssetCtxs REST payload into MarketTicker map', () => {
    const payload = [
      {
        universe: [
          { name: 'BTC', szDecimals: 5, maxLeverage: 50 },
          { name: 'HYPE', szDecimals: 2, maxLeverage: 20 },
        ],
      },
      [
        {
          markPx: '95000.5',
          midPx: '95000.0',
          prevDayPx: '92000.0',
          funding: '0.0000125',
          openInterest: '10000',
          dayNtlVlm: '4200000000',
        },
        {
          markPx: '27.5',
          midPx: '27.48',
          prevDayPx: '25.0',
          funding: '0.00002',
          openInterest: '5000000',
          dayNtlVlm: '510000000',
        },
      ],
    ];

    const markets = parseMetaAndAssetCtxs(payload);
    expect(markets.BTC?.markPrice).toBe(95000.5);
    expect(markets.BTC?.change24hPct).toBeCloseTo(((95000.5 - 92000) / 92000) * 100, 4);
    expect(markets.BTC?.openInterestUsd).toBeCloseTo(10000 * 95000.5, 2);
    expect(markets.HYPE?.maxLeverage).toBe(20);
  });

  it('parses candleSnapshot REST payload sorted chronologically in seconds', () => {
    const payload = [
      { t: 1700000300000, o: '101', h: '105', l: '100', c: '104', v: '42.5' },
      { t: 1700000000000, o: '99', h: '102', l: '98', c: '101', v: '30.0' },
    ];
    const bars = parseCandleSnapshot(payload);
    expect(bars).toHaveLength(2);
    expect(bars[0]?.time).toBe(1700000000);
    expect(bars[1]?.time).toBe(1700000300);
    expect(bars[1]?.close).toBe(104);
  });

  it('parses allMids, l2Book, trades, and candle WS messages safely', () => {
    const mids = parseHlWsMessage(
      JSON.stringify({ channel: 'allMids', data: { mids: { BTC: '94500.5', ETH: '3400.25' } } }),
    );
    expect(mids.kind).toBe('allMids');
    if (mids.kind === 'allMids') {
      expect(mids.mids.BTC).toBe(94500.5);
      expect(mids.mids.ETH).toBe(3400.25);
    }

    const book = parseHlWsMessage(
      JSON.stringify({
        channel: 'l2Book',
        data: {
          coin: 'BTC',
          time: 1700000000000,
          levels: [
            [
              { px: '94499.5', sz: '1.5', n: 4 },
              { px: '94499.0', sz: '2.0', n: 3 },
            ],
            [
              { px: '94500.5', sz: '1.2', n: 2 },
              { px: '94501.0', sz: '3.0', n: 5 },
            ],
          ],
        },
      }),
    );
    expect(book.kind).toBe('l2Book');
    if (book.kind === 'l2Book') {
      expect(book.book.spread).toBeCloseTo(1.0, 6);
      expect(book.book.midPrice).toBeCloseTo(94500.0, 6);
      expect(book.book.bids[1]?.total).toBeCloseTo(3.5, 6);
    }

    const trades = parseHlWsMessage(
      JSON.stringify({
        channel: 'trades',
        data: [{ coin: 'BTC', side: 'B', px: '94500', sz: '0.25', time: 1700000001000, tid: 77 }],
      }),
    );
    expect(trades.kind).toBe('trades');
    if (trades.kind === 'trades') {
      expect(trades.trades[0]?.side).toBe('buy');
      expect(trades.trades[0]?.id).toBe('77');
    }

    const candle = parseHlWsMessage(
      JSON.stringify({
        channel: 'candle',
        data: { s: 'BTC', i: '15m', t: 1700000000000, o: '94000', h: '94600', l: '93900', c: '94500', v: '123.4' },
      }),
    );
    expect(candle.kind).toBe('candle');
    if (candle.kind === 'candle') {
      expect(candle.candle.close).toBe(94500);
    }

    const bbo = parseHlWsMessage(
      JSON.stringify({
        channel: 'bbo',
        data: {
          coin: 'BTC',
          time: 1700000002000,
          bbo: [
            { px: '94499.5', sz: '4.2', n: 8 },
            { px: '94500.5', sz: '3.1', n: 6 },
          ],
        },
      }),
    );
    expect(bbo.kind).toBe('bbo');
    if (bbo.kind === 'bbo') {
      expect(bbo.bid?.price).toBe(94499.5);
      expect(bbo.ask?.price).toBe(94500.5);
    }

    expect(parseHlWsMessage('not valid json')).toEqual({ kind: 'ignore' });
  });

  it('gracefully falls back to SimulatedFeedAdapter when live REST/WS fails', async () => {
    const statuses: string[] = [];
    let gotFallbackMarkets = false;

    const failingFetch = vi.fn().mockRejectedValue(new Error('network offline'));
    const failingWs = () => {
      throw new Error('ws blocked');
    };

    const controller = new MarketFeedController({
      liveOptions: {
        fetchImpl: failingFetch as unknown as typeof fetch,
        webSocketFactory: failingWs,
        maxReconnectAttempts: 0,
        connectTimeoutMs: 50,
      },
    });

    controller.start('live', 'BTC', '15m', {
      onStatus: (status) => statuses.push(status),
      onMarkets: (markets) => {
        if (markets.BTC && markets.BTC.markPrice > 0) gotFallbackMarkets = true;
      },
      onMids: () => {},
      onOrderBook: () => {},
      onTrades: () => {},
      onCandlesSnapshot: () => {},
      onCandleUpdate: () => {},
    });

    // Wait briefly for rejected REST promise to trigger fallback
    await new Promise((r) => setTimeout(r, 40));
    controller.stop();

    expect(statuses).toContain('fallback_demo');
    expect(gotFallbackMarkets).toBe(true);
  });
});
