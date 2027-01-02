import { beforeEach, describe, expect, it, vi } from 'vitest';
import legacyFixture from '../../scripts/fixtures/paper-v2.json';
import type { MarketTicker, VenueId } from '../adapters/types';
import { PAPER_STORAGE_KEY, savedPaperMarkets, usePaperStore } from '../engine/paperStore';

const instrument: MarketTicker = {
  marketId: 1,
  coin: 'BTC',
  szDecimals: 5,
  maxLeverage: 50,
  markPrice: 48801,
  midPrice: 48801,
  bestBid: 48800,
  bestAsk: 48802,
  prevDayPrice: 48000,
  change24hPct: 0,
  lastPrice: 48802,
  volume24hUsd: 100,
  openInterestUsd: 20,
  fundingRate: null,
  singleTierMaxNotionalUsd: null,
  rules: {
    priceDecimals: 1,
    minBase: 0.00007,
    minQuote: 10,
    maxOrderQuote: 10000,
    makerFeeBps: 0,
    takerFeeBps: 0,
    maintenanceRate: 0.012,
  },
};
const place = {
  coin: 'BTC',
  side: 'long' as const,
  sizeUsd: 500,
  leverage: 5,
  executionPrice: 48802.3,
  builderFeeBps: 0,
};
const limit = { ...place, limitPrice: 48801.37, executableAsk: 48802.3 };
function activate(venue: VenueId, coin: string, id: number, feed: 'demo' | 'live' = 'live') {
  usePaperStore.getState().selectMarket(venue, coin, feed, { ...instrument, coin, marketId: id });
  usePaperStore.setState({ bookTime: Date.now(), liveExecutionPaused: false });
}
const paper = usePaperStore.getState;

describe('market-scoped Paper accounts', () => {
  beforeEach(() => usePaperStore.setState(usePaperStore.getInitialState(), true));

  it('isolates balances, same-symbol positions, pending limits, consumed depth and fills across venues, markets and demo', () => {
    activate('lighter', 'BTC', 1);
    expect(paper().placeMarketOrder({ ...place, quoteTimestamp: Date.now() }).ok).toBe(true);
    expect(paper().placeLimitOrder(limit).ok).toBe(true);
    const original = paper().accounts.live;
    expect(original.openOrders[0]?.limitPrice).toBe(48801.4);
    expect(original.tradeHistory[0]?.feeUsd).toBe(0);
    expect(original.positions.BTC?.maintenanceRate).toBe(0.012);
    expect(Object.keys(original.consumedQuotes)).not.toHaveLength(0);
    activate('lighter', 'ETH', 0);
    expect(paper().cashBalance).toBe(10000);
    expect(paper().placeMarketOrder(place).ok).toBe(false);
    expect(paper().openOrders).toHaveLength(0);
    activate('hyperliquid', 'BTC', 1);
    expect(paper().positions.BTC).toBeUndefined();
    expect(paper().tradeHistory).toHaveLength(0);
    activate('lighter', 'BTC', 1, 'demo');
    expect(paper().cashBalance).toBe(10000);
    activate('lighter', 'BTC', 1);
    paper().reloadFromStorage();
    expect(paper().cashBalance).toBe(original.cashBalance);
    expect(paper().positions.BTC?.liqPrice).toBe(original.positions.BTC?.liqPrice);
    expect(paper().openOrders).toEqual(original.openOrders);
    expect(paper().tradeHistory).toEqual(original.tradeHistory);
    expect(paper().accounts.live.consumedQuotes).toEqual(original.consumedQuotes);
    activate('hyperliquid', 'BTC', 1);
    paper().selectMarket('lighter', 'BTC', 'live');
    expect(paper().cashBalance).toBe(original.cashBalance);
    expect(paper().placeMarketOrder(place).ok).toBe(false);
  });

  it('checks size, order value and book age at execution time for manual and automatic actions', () => {
    activate('lighter', 'BTC', 1);
    expect(paper().placeLimitOrder({ ...limit, sizeUsd: 2 }).error).toMatch(/base size/);
    expect(paper().placeMarketOrder({ ...place, sizeUsd: 8 }).ok).toBe(true);
    expect(paper().placeLimitOrder({ ...limit, sizeUsd: 8, executableAsk: 48800 }).ok).toBe(true);
    expect(paper().placeLimitOrder({ ...limit, sizeUsd: 8 }).error).toMatch(/Minimum order value/);
    expect(paper().placeMarketOrder({ ...place, sizeUsd: 11500 }).error).toMatch(/Maximum order value/);
    expect(paper().placeMarketOrder(place).ok).toBe(true);
    expect(paper().placeLimitOrder(limit).ok).toBe(true);
    const original = paper().accounts.live;
    usePaperStore.setState({ bookTime: Date.now() - 31_000 });
    expect(paper().placeMarketOrder(place).ok).toBe(false);
    expect(paper().placeLimitOrder(limit).ok).toBe(false);
    expect(paper().closePosition('BTC', 100, 0).ok).toBe(false);
    expect(paper().reversePosition('BTC', 100, 100, 0).ok).toBe(false);
    paper().processMarkTick('live', 'BTC', 50, 0);
    paper().processQuoteTick('live', 'BTC', 99, 100, 1, 1, 0, null, Date.now());
    expect(paper().accounts.live).toBe(original);
  });

  it('does not refill consumed Lighter depth after an unrelated delta or a reload', () => {
    activate('lighter', 'BTC', 1);
    const now = Date.now();
    const order = (timestamp: number, revision: number) =>
      paper().placeMarketOrder({
        ...place,
        executionPrice: 48800,
        executableSize: 0.01,
        sizeUsd: 488,
        quoteTimestamp: timestamp,
        bookTimestamp: timestamp,
        oppositeBookLevels: [{ price: 48800, size: 0.01, revision }],
      });
    expect(order(now, 10).ok).toBe(true);
    paper().reloadFromStorage();
    expect(order(now + 1, 10).ok).toBe(false);
    expect(order(now + 2, -20).ok).toBe(false); // Snapshot at a new nonce, same ask.
    expect(order(now + 3, 21).ok).toBe(true); // Explicit withdrawal followed by reappearance.
  });

  it('preserves the original v2 data and conserves legacy free cash and reservations when splitting it by coin', () => {
    expect(paper().placeMarketOrder(place).ok).toBe(true);
    expect(paper().placeLimitOrder({ ...limit, coin: 'ETH', limitPrice: 1800, executableAsk: 2050 }).ok).toBe(
      true,
    );
    const legacy = paper().accounts.live;
    const backup = localStorage.getItem(PAPER_STORAGE_KEY);
    activate('hyperliquid', 'BTC', 1);
    const btc = paper().accounts.live;
    expect(btc.positions.BTC?.entryPrice).toBe(legacy.positions.BTC?.entryPrice);
    expect(btc.tradeHistory).toEqual(legacy.tradeHistory);
    expect(btc.openOrders).toHaveLength(0);
    activate('hyperliquid', 'ETH', 0);
    expect(btc.cashBalance + paper().cashBalance).toBe(legacy.cashBalance);
    expect(paper().openOrders).toEqual(legacy.openOrders);
    paper().cancelOrder(legacy.openOrders[0]!.id);
    activate('lighter', 'ETH', 0);
    expect(paper().cashBalance).toBe(10000);
    activate('hyperliquid', 'ETH', 0);
    expect(paper().openOrders).toHaveLength(0);
    expect(localStorage.getItem(PAPER_STORAGE_KEY)).toBe(backup);
  });

  it.each([
    { mark: 70, action: 'liquidation' },
    { mark: 94, action: 'sl' },
    { mark: 112, action: 'tp' },
  ])('executes $action only on unconsumed depth and resumes the remainder after reload', ({ mark, action }) => {
    activate('lighter', 'BTC', 1);
    expect(paper().placeMarketOrder({ ...place, executionPrice: 100, leverage: 10, sizeUsd: 1000, slPrice: 95, tpPrice: 110 }).ok).toBe(true);
    const opened = paper().positions.BTC!;
    const t = Date.now();
    const depth = (size: number, revision: number) => ({
      coin: 'BTC', timestamp: t, midPrice: 99.5, spread: 1, spreadPct: 1,
      asks: [{ price: 100, size: 10, revision: -1, total: 10, orders: 1 }],
      bids: [{ price: 99, size, revision, total: size, orders: 1 }],
    });
    usePaperStore.setState({ bookTime: t, depth: depth(0.001, -1) });
    paper().processMarkTick('live', 'BTC', 103, 0, undefined, t);
    paper().processMarkTick('live', 'BTC', mark, 0, undefined, opened.openedAt - 1);
    expect(paper().tradeHistory).toHaveLength(1);
    paper().reloadFromStorage();
    paper().processMarkTick('live', 'BTC', mark, 0, undefined, t - 1);
    expect(paper().tradeHistory).toHaveLength(1);
    paper().processMarkTick('live', 'BTC', mark, 0, undefined, t + 1);
    expect(paper().tradeHistory[0]).toMatchObject({ action, price: 99, sizeCoins: 0.001 });
    expect(paper().positions.BTC).toMatchObject({ sizeCoins: 9.999, pendingExit: action });
    expect(paper().positions.BTC!.margin).toBeCloseTo(opened.margin * 9.999 / 10, 10);
    paper().reloadFromStorage();
    paper().processQuoteTick('live', 'BTC', 99, 100, 0.001, 10, 0, null, t);
    expect(paper().tradeHistory).toHaveLength(2);
    usePaperStore.setState({ depth: depth(12, 2) });
    paper().processQuoteTick('live', 'BTC', 99, 100, 12, 10, 0, null, t);
    expect(paper().positions.BTC).toBeUndefined();
    expect(paper().tradeHistory[0]).toMatchObject({ action, price: 99, sizeCoins: 9.999 });
  });

  it('charges both reverse legs against one ladder and rolls back both on insufficient depth', () => {
    activate('lighter', 'BTC', 1);
    expect(paper().placeMarketOrder({ ...place, executionPrice: 100, sizeUsd: 200 }).ok).toBe(true);
    const t = Date.now();
    const snapshot = (second: number) => ({
      coin: 'BTC', timestamp: t, midPrice: 99.5, spread: 1, spreadPct: 1,
      bids: [{ price: 99, size: 2, total: 2, revision: 1, orders: 1 },
        { price: 98, size: second, total: 2 + second, revision: 1, orders: 1 }],
      asks: [{ price: 100, size: 10, total: 10, revision: 1, orders: 1 }],
    });
    usePaperStore.setState({ depth: snapshot(1), bookTime: t });
    const before = paper().accounts.live;
    expect(paper().reversePosition('BTC', 99, 99, 0).ok).toBe(false);
    expect(paper().accounts.live).toBe(before);
    usePaperStore.setState({ depth: snapshot(2) });
    expect(paper().reversePosition('BTC', 99, 99, 0).ok).toBe(true);
    expect(paper().positions.BTC).toMatchObject({ side: 'short', sizeCoins: 2, entryPrice: 98 });
    expect(paper().accounts.live.consumedQuotes['BTC:bid']!.byPrice).toEqual({ 99: 2, 98: 2 });
  });

  it('keeps the previous native account accessible when Lighter relists the same symbol under another ID', () => {
    activate('lighter', 'BTC', 1);
    expect(paper().placeMarketOrder(place).ok).toBe(true);
    const before = paper().cashBalance;
    const directory = { BTC: { ...instrument, marketId: 99 } };
    expect(savedPaperMarkets('lighter', 'live', directory)).toContain('BTC [#1]');
    activate('lighter', 'BTC', 99);
    expect(paper().cashBalance).toBe(10000);
    expect(savedPaperMarkets('lighter', 'live', directory)).toContain('BTC [#1]');
    paper().selectMarket('lighter', 'BTC [#1]', 'live');
    expect(paper().scope?.storageKey).toBe('perpharbor.paper.v3.lighter.1');
    expect(paper().cashBalance).toBe(before);
    expect(paper().positions.BTC).toBeDefined();
    expect(paper().placeMarketOrder(place).ok).toBe(false);
  });

  it.each(['live', 'demo'] as const)('conserves the original %s wallet across active and archived v2 markets', feed => {
    const raw = JSON.stringify(legacyFixture);
    const original = legacyFixture.accounts[feed];
    localStorage.setItem(PAPER_STORAGE_KEY, raw);
    let cash = 0;
    for (const coin of ['BTC', 'ETH', 'SOL']) {
      paper().selectMarket('hyperliquid', coin, feed);
      const account = paper().accounts[feed];
      cash += account.cashBalance;
      expect(account.openOrders).toEqual(original.openOrders.filter(o => o.coin === coin));
      expect(account.tradeHistory).toEqual(original.tradeHistory.filter(f => f.coin === coin));
      if (coin === 'BTC') expect(account.positions.BTC).toMatchObject(original.positions.BTC);
      expect(account.consumedQuotes).toEqual(Object.fromEntries(
        Object.entries(original.consumedQuotes).filter(([key]) => key.startsWith(coin + ':'))));
    }
    expect(cash).toBeCloseTo(original.cashBalance, 10);
    expect(localStorage.getItem('perpharbor.paper.backup.v2')).toBe(raw);
    expect(localStorage.getItem(PAPER_STORAGE_KEY)).toBe(raw);
  });
  it.each(['lighter', 'hyperliquid'] as const)('checks the displayed version and the mark time after a same-direction add on %s', venue => {
    vi.useFakeTimers();
    try {
      const t = Date.now();
      activate(venue, 'BTC', 1);
      const buy = { ...place, executionPrice: 100, sizeUsd: 100 };
      expect(paper().placeMarketOrder(buy).ok).toBe(true);
      const clicked = paper().positions.BTC!;
      vi.setSystemTime(t + 20);
      expect(paper().placeMarketOrder({ ...buy, slPrice: 95 }).ok).toBe(true);
      paper().reloadFromStorage();
      const position = paper().positions.BTC!;
      expect(position.changedAt).toBe(t + 20);
      expect(position.version).not.toBe(clicked.version);
      expect(position.side).toBe(clicked.side);
      expect(paper().closePosition('BTC', 99, 0, 'close', 'live', clicked).error).toMatch(/position changed/i);
      expect(paper().reversePosition('BTC', 99, 99, 0, 'live', undefined, clicked).error).toMatch(/position changed/i);
      const snapshot = { coin: 'BTC', timestamp: t + 20, spread: 1, spreadPct: 1, midPrice: 99.5,
        bids: [{ price: 99, size: 2, total: 2, orders: 1, revision: -10 }],
        asks: [{ price: 100, size: 3, total: 3, orders: 1, revision: -10 }] };
      usePaperStore.setState({ depth: snapshot, bookTime: snapshot.timestamp });
      for (const markTime of [t + 1, t + 20, NaN]) paper().processMarkTick('live', 'BTC', 93, 0, undefined, markTime);
      expect(paper().positions.BTC).toEqual(position);
      paper().processMarkTick('live', 'BTC', 93, 0, undefined, t + 21);
      expect(paper().positions.BTC).toBeUndefined();
      expect(paper().tradeHistory[0]).toMatchObject({ action: 'sl', price: 99, sizeCoins: 2 });
    } finally { vi.useRealTimers(); }
  });

  it.each(['lighter', 'hyperliquid'] as const)('shares decreased depth between Close, Reverse and resting limits after reload on %s', venue => {
    activate(venue, 'BTC', 1);
    expect(paper().placeMarketOrder({ ...place, executionPrice: 100, sizeUsd: 500 }).ok).toBe(true);
    const t = Date.now();
    const snapshot = (size: number, at: number) => ({
      coin: 'BTC', timestamp: at, midPrice: 99.5, spread: 1, spreadPct: 1,
      bids: [{ price: 99, size, total: size, revision: -10, orders: 1 }],
      asks: [{ price: 100, size: 5, total: 5, revision: -10, orders: 1 }],
    });
    usePaperStore.setState({ depth: snapshot(3, t), bookTime: t });
    expect(paper().closePosition('BTC', 99, 0).filledSize).toBe(3);
    paper().reloadFromStorage();
    usePaperStore.setState({ depth: snapshot(2, t + 1), bookTime: t + 1 });
    expect(paper().closePosition('BTC', 99, 0).ok).toBe(false);
    expect(paper().reversePosition('BTC', 99, 99, 0).ok).toBe(false);
    expect(paper().placeLimitOrder({ ...place, side: 'short', sizeUsd: 99, limitPrice: 99,
      executableBid: 98, executableBidSize: 1, quoteTimestamp: t + 1 }).ok).toBe(true);
    paper().processQuoteTick('live', 'BTC', 99, 100, 2, 5, 0, undefined, t + 2, { bidRevision: -10, askRevision: -10 });
    expect(paper().tradeHistory).toHaveLength(2);
    expect(paper().positions.BTC!.sizeCoins).toBe(2);
    expect(paper().openOrders).toHaveLength(1);
    expect(paper().accounts.live.consumedQuotes['BTC:bid']!.byPrice).toEqual({ 99: 3 });
  });
});
