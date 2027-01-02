import { beforeEach, describe, expect, it } from 'vitest';
import type { MarketTicker, VenueId } from '../adapters/types';
import { PAPER_STORAGE_KEY, usePaperStore } from '../engine/paperStore';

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
    expect(paper().placeMarketOrder({ ...place, sizeUsd: 8 }).error).toMatch(/Minimum order value/);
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
    expect(order(now + 2, 20).ok).toBe(true);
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
});
