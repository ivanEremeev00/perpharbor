import { beforeEach, describe, expect, it } from 'vitest';
import { STARTING_PAPER_EQUITY, usePaperStore } from '../engine/paperStore';

describe('paperStore', () => {
  beforeEach(() => {
    usePaperStore.getState().resetAccount();
  });

  it('opens, adds to, reduces, and closes a market position with exact equity accounting', () => {
    const store = usePaperStore.getState();

    // Open $1,000 Long BTC @ $100,000 (10x -> $100 margin, 6.5 bps fee = $0.65)
    const openRes = store.placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 10,
      executionPrice: 100_000,
      builderFeeBps: 3,
    });
    expect(openRes.ok).toBe(true);

    let s = usePaperStore.getState();
    expect(s.positions.BTC?.side).toBe('long');
    expect(s.positions.BTC?.sizeCoins).toBeCloseTo(0.01, 8);
    expect(s.cashBalance).toBeCloseTo(STARTING_PAPER_EQUITY - 100 - 0.65, 4);

    // Add $1,000 Long BTC @ $102,000
    const addRes = s.placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 10,
      executionPrice: 102_000,
      builderFeeBps: 3,
    });
    expect(addRes.ok).toBe(true);

    s = usePaperStore.getState();
    expect(s.positions.BTC?.margin).toBeCloseTo(200, 4);
    expect(s.positions.BTC?.entryPrice).toBeGreaterThan(100_000);
    expect(s.positions.BTC?.entryPrice).toBeLessThan(102_000);

    // Partially reduce via opposite side market order ($500 Short @ $105,000)
    const reduceRes = s.placeMarketOrder({
      coin: 'BTC',
      side: 'short',
      sizeUsd: 500,
      leverage: 10,
      executionPrice: 105_000,
      builderFeeBps: 3,
    });
    expect(reduceRes.ok).toBe(true);

    s = usePaperStore.getState();
    expect(s.positions.BTC?.side).toBe('long');
    expect(s.tradeHistory[0]?.action).toBe('reduce');
    expect(s.tradeHistory[0]?.realizedPnl).toBeGreaterThan(0);

    // Close remainder @ $105,000
    const closeRes = s.closePosition('BTC', 105_000, 3);
    expect(closeRes.ok).toBe(true);

    s = usePaperStore.getState();
    expect(s.positions.BTC).toBeUndefined();
    expect(s.cashBalance).toBeGreaterThan(STARTING_PAPER_EQUITY);
    expect(s.tradeHistory[0]?.action).toBe('close');
  });

  it('reverses an existing position cleanly', () => {
    const store = usePaperStore.getState();
    store.placeMarketOrder({
      coin: 'ETH',
      side: 'long',
      sizeUsd: 2_000,
      leverage: 5,
      executionPrice: 3_000,
      builderFeeBps: 3,
    });

    const revRes = usePaperStore.getState().reversePosition('ETH', 3_150, 3);
    expect(revRes.ok).toBe(true);

    const s = usePaperStore.getState();
    expect(s.positions.ETH?.side).toBe('short');
    expect(s.positions.ETH?.entryPrice).toBe(3_150);
    expect(s.tradeHistory[0]?.action).toBe('reverse');
  });

  it('fills resting limit orders when mark price crosses limit level', () => {
    const store = usePaperStore.getState();
    const res = store.placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 190,
      sizeUsd: 1_900,
      leverage: 10,
      builderFeeBps: 3,
      tpPrice: 210,
      slPrice: 180,
    });
    expect(res.ok).toBe(true);
    expect(usePaperStore.getState().openOrders).toHaveLength(1);
    expect(usePaperStore.getState().cashBalance).toBeLessThan(STARTING_PAPER_EQUITY);

    // Tick above limit should NOT fill
    usePaperStore.getState().processPriceTick('SOL', 195, 3);
    expect(usePaperStore.getState().openOrders).toHaveLength(1);
    expect(usePaperStore.getState().positions.SOL).toBeUndefined();

    // Tick at/below limit fills Long limit order at $190 with TP/SL attached
    usePaperStore.getState().processPriceTick('SOL', 189.5, 3);
    const s = usePaperStore.getState();
    expect(s.openOrders).toHaveLength(0);
    expect(s.positions.SOL?.entryPrice).toBe(190);
    expect(s.positions.SOL?.tpPrice).toBe(210);
    expect(s.positions.SOL?.slPrice).toBe(180);
  });

  it('triggers TP and SL automatically on price ticks', () => {
    // Test TP trigger on Long
    usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 10,
      executionPrice: 100_000,
      builderFeeBps: 3,
      tpPrice: 104_000,
      slPrice: 97_000,
    });
    usePaperStore.getState().processPriceTick('BTC', 104_500, 3);
    let s = usePaperStore.getState();
    expect(s.positions.BTC).toBeUndefined();
    expect(s.tradeHistory[0]?.action).toBe('tp');
    expect(s.tradeHistory[0]?.realizedPnl).toBeCloseTo(40, 2);

    // Test SL trigger on Short
    usePaperStore.getState().placeMarketOrder({
      coin: 'ETH',
      side: 'short',
      sizeUsd: 1_000,
      leverage: 10,
      executionPrice: 3_000,
      builderFeeBps: 3,
      tpPrice: 2_800,
      slPrice: 3_150,
    });
    usePaperStore.getState().processPriceTick('ETH', 3_160, 3);
    s = usePaperStore.getState();
    expect(s.positions.ETH).toBeUndefined();
    expect(s.tradeHistory[0]?.action).toBe('sl');
    expect(s.tradeHistory[0]?.realizedPnl).toBeCloseTo(-50, 2);
  });

  it('refunds reserved collateral on cancel and resets account cleanly to $10,000', () => {
    usePaperStore.getState().placeLimitOrder({
      coin: 'HYPE',
      side: 'short',
      limitPrice: 30,
      sizeUsd: 1_500,
      leverage: 5,
      builderFeeBps: 3,
    });
    const orderId = usePaperStore.getState().openOrders[0]!.id;
    usePaperStore.getState().cancelOrder(orderId);
    expect(usePaperStore.getState().cashBalance).toBeCloseTo(STARTING_PAPER_EQUITY, 4);

    usePaperStore.getState().placeMarketOrder({
      coin: 'HYPE',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 5,
      executionPrice: 25,
      builderFeeBps: 3,
    });
    usePaperStore.getState().resetAccount();
    const s = usePaperStore.getState();
    expect(s.cashBalance).toBe(STARTING_PAPER_EQUITY);
    expect(Object.keys(s.positions)).toHaveLength(0);
    expect(s.openOrders).toHaveLength(0);
    expect(s.tradeHistory).toHaveLength(0);
  });
});
