import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_EXCHANGE_MAKER_FEE_BPS,
  DEFAULT_EXCHANGE_TAKER_FEE_BPS,
} from '../engine/perpMath';
import {
  PAPER_STORAGE_KEY,
  STARTING_PAPER_EQUITY,
  usePaperStore,
} from '../engine/paperStore';

describe('paperStore (P1-01, P1-06..P1-10, P1-14, P1-15, P2-03, P2-08)', () => {
  let quoteTime = 0;
  beforeEach(() => {
    quoteTime = Date.now();
    window.localStorage.clear();
    usePaperStore.getState().setLiveExecutionPaused(false);
    usePaperStore.getState().resetAccount('live');
    usePaperStore.getState().resetAccount('demo');
    usePaperStore.getState().setActiveFeed('live');
  });

  it('isolates Live HL and Demo paper accounts so switching feeds never liquidates Live positions (P1-01)', () => {
    const store = usePaperStore.getState();
    const res = store.placeMarketOrder({
      coin: 'BTC',
      side: 'short',
      sizeUsd: 2_000,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 5,
      executionPrice: 49_791,
      builderFeeBps: 0,
      feed: 'live',
    });
    expect(res.ok).toBe(true);

    // Switch active view to Demo and run a 94,280.5 Demo mark tick
    usePaperStore.getState().setActiveFeed('demo');
    usePaperStore.getState().processMarkTick('demo', 'BTC', 94_280.5, 0);

    // Demo account is clean at $10k; Live BTC short @ 49,791 is completely untouched!
    expect(usePaperStore.getState().cashBalance).toBe(STARTING_PAPER_EQUITY);
    expect(usePaperStore.getState().positions.BTC).toBeUndefined();
    expect(usePaperStore.getState().accounts.live.positions.BTC?.side).toBe('short');
    expect(usePaperStore.getState().accounts.live.positions.BTC?.entryPrice).toBe(49_791);
    expect(usePaperStore.getState().accounts.live.tradeHistory).toHaveLength(1);

    // Pausing live execution blocks live ticks and orders during outage
    usePaperStore.getState().setActiveFeed('live');
    usePaperStore.getState().setLiveExecutionPaused(true);
    usePaperStore.getState().processMarkTick('live', 'BTC', 95_000, 0);
    expect(usePaperStore.getState().positions.BTC).toBeDefined();
    const blocked = usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 100,
      leverage: 5,
      executionPrice: 50_000,
      builderFeeBps: 0,
    });
    expect(blocked.ok).toBe(false);
  });

  it('rejects wrong-side SL/TP brackets and fills gap-through SL at observed price (P1-08)', () => {
    // Wrong-side stop on Long (SL 101 > entry 100) must be rejected
    const badSl = usePaperStore.getState().placeMarketOrder({
      coin: 'SOL',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      executionPrice: 100,
      builderFeeBps: 0,
      slPrice: 101,
    });
    expect(badSl.ok).toBe(false);
    expect(usePaperStore.getState().positions.SOL).toBeUndefined();

    // Valid 5x Long @ 100 (liq ~82.05) with SL 95; market gaps through to 90 -> fills at 90 (real gap loss, not invented 95!)
    const good = usePaperStore.getState().placeMarketOrder({
      coin: 'SOL',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 5,
      maxLeverage: 20,
      szDecimals: 2,
      executionPrice: 100,
      builderFeeBps: 0,
      tpPrice: 115,
      slPrice: 95,
    });
    expect(good.ok).toBe(true);

    usePaperStore.getState().processMarkTick('live', 'SOL', 90, 0, { bestBid: 90, bestAsk: 90.1 });
    const s = usePaperStore.getState();
    expect(s.positions.SOL).toBeUndefined();
    expect(s.tradeHistory[0]?.action).toBe('sl');
    expect(s.tradeHistory[0]?.price).toBe(90);
    expect(s.tradeHistory[0]?.realizedPnl).toBeCloseTo(-100, 4);
  });

  it('preflights Reverse atomically and preserves the original position when post-close equity is insufficient (P1-09)', () => {
    // Near-full 40x position: uses almost all $10k margin; closing + opening fees make full-size reverse unaffordable
    const maxNotional = 390_000;
    const open = usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: maxNotional,
      leverage: 40,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 50_000,
      builderFeeBps: 0,
    });
    expect(open.ok).toBe(true);
    const beforePos = usePaperStore.getState().positions.BTC!;
    const beforeCash = usePaperStore.getState().cashBalance;

    // Slight adverse move leaves post-close equity insufficient to open full opposite 40x leg
    const rev = usePaperStore.getState().reversePosition('BTC', 49_900, 49_900, 0);
    expect(rev.ok).toBe(false);
    expect(rev.error).toContain('position kept unchanged');
    expect(usePaperStore.getState().positions.BTC).toEqual(beforePos);
    expect(usePaperStore.getState().cashBalance).toBe(beforeCash);
  });

  it('recovers cleanly from malformed JSON and damaged nested paper records in localStorage (P1-10)', () => {
    window.localStorage.setItem(PAPER_STORAGE_KEY, '{bad json');
    usePaperStore.getState().reloadFromStorage();
    expect(usePaperStore.getState().storageRecovered).toBe(true);
    expect(usePaperStore.getState().cashBalance).toBe(STARTING_PAPER_EQUITY);

    // Valid JSON with null nested position and invalid array entry
    window.localStorage.setItem(
      PAPER_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        accounts: {
          live: {
            cashBalance: 9500,
            positions: { BTC: null, ETH: { coin: 'ETH', side: 'long', sizeCoins: 'bad' } },
            openOrders: [null, { id: 'bad' }],
            tradeHistory: [{ broken: true }],
            orderSeq: 2,
          },
          demo: { cashBalance: 10000, positions: {}, openOrders: [], tradeHistory: [], orderSeq: 0 },
        },
      }),
    );
    usePaperStore.getState().reloadFromStorage();
    const s = usePaperStore.getState();
    expect(s.storageRecovered).toBe(true);
    expect(s.cashBalance).toBe(9500);
    expect(Object.keys(s.positions)).toHaveLength(0);
    expect(s.openOrders).toHaveLength(0);
    expect(s.tradeHistory).toHaveLength(0);
  });

  it('executes marketable limits immediately at executable quote with taker fees (never invented limit maker fills) (P1-14)', () => {
    // Market ask is 100; user places buy limit at 120 for $1,000 (10x) -> must fill at 100 (taker), NOT 120 (maker)!
    const res = usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 120,
      sizeUsd: 1_200, // 10 coins at limit 120
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      builderFeeBps: 0,
      executableBid: 99.9,
      executableAsk: 100,
      oppositeBookLevels: [{ price: 100, size: 100 }],
    });
    expect(res.ok).toBe(true);

    const s = usePaperStore.getState();
    expect(s.openOrders).toHaveLength(0);
    expect(s.positions.SOL?.entryPrice).toBe(100);
    expect(s.tradeHistory[0]?.orderType).toBe('market'); // Crossed spread -> taker
    const expectedFee = (10 * 100 * DEFAULT_EXCHANGE_TAKER_FEE_BPS) / 10_000;
    expect(s.tradeHistory[0]?.feeUsd).toBeCloseTo(expectedFee, 6);

    // Next mark tick at 100 must NOT liquidate the position!
    usePaperStore.getState().processMarkTick('live', 'SOL', 100, 0);
    expect(usePaperStore.getState().positions.SOL).toBeDefined();
  });

  it('produces identical isolated settlement across Close and equal-size opposing market order after a gap (P1-15)', () => {
    // Scenario A: Direct closePosition at 80
    usePaperStore.getState().placeMarketOrder({
      coin: 'SOL',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      executionPrice: 100,
      builderFeeBps: 0,
    });
    usePaperStore.getState().closePosition('SOL', 80, 0);
    const cashAfterDirectClose = usePaperStore.getState().cashBalance;

    // Scenario B: Equal-size opposite Short market order at 80 (10 coins * $80 = $800)
    usePaperStore.getState().resetAccount('live');
    usePaperStore.getState().placeMarketOrder({
      coin: 'SOL',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      executionPrice: 100,
      builderFeeBps: 0,
    });
    usePaperStore.getState().placeMarketOrder({
      coin: 'SOL',
      side: 'short',
      sizeUsd: 800, // exact 10 coins @ 80
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      executionPrice: 80,
      builderFeeBps: 0,
    });
    const cashAfterOpposingOrder = usePaperStore.getState().cashBalance;

    expect(usePaperStore.getState().positions.SOL).toBeUndefined();
    expect(cashAfterOpposingOrder).toBeCloseTo(cashAfterDirectClose, 6);
    // Free cash outside the $100 isolated margin + open fee ($0.45) was NEVER debited!
    expect(cashAfterDirectClose).toBeCloseTo(STARTING_PAPER_EQUITY - 100 - 0.45, 4);
  });

  it('snapshots disclosed fee terms and applies FIFO price-time priority against finite liquidity (P2-08)', () => {
    // Place two resting Long limit orders at $95 with 3 bps builder fee (order 1 first, order 2 second)
    usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 95,
      sizeUsd: 950, // 10 SOL
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      builderFeeBps: 3,
      executableBid: 99,
      executableAsk: 100,
    });
    usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 95,
      sizeUsd: 950, // 10 SOL
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      builderFeeBps: 3,
      executableBid: 99,
      executableAsk: 100,
    });

    const firstId = usePaperStore.getState().openOrders[0]!.id;
    const secondId = usePaperStore.getState().openOrders[1]!.id;

    // Quote crosses at 95 with only 10 SOL available liquidity -> first order fills completely, second stays resting!
    usePaperStore.getState().processQuoteTick('live', 'SOL', 94.9, 95, 20, 10);

    const s = usePaperStore.getState();
    expect(s.openOrders).toHaveLength(1);
    expect(s.openOrders[0]?.id).toBe(secondId);
    expect(s.openOrders[0]?.id).not.toBe(firstId);

    // Charged fee strictly matches snapshotted 1.5 maker + 3 builder = 4.5 bps (NOT a later changed slider value)
    const expectedFee = (950 * (DEFAULT_EXCHANGE_MAKER_FEE_BPS + 3)) / 10_000;
    expect(s.tradeHistory[0]?.feeUsd).toBeCloseTo(expectedFee, 6);
  });

  it('carries symbol-scoped click-to-limit selection and consumes it once (P2-03)', () => {
    usePaperStore.getState().setSelectedLimitPrice('ETH', 3410.5);
    const sel = usePaperStore.getState().pendingLimitSelection;
    expect(sel?.coin).toBe('ETH');
    expect(sel?.price).toBe(3410.5);
    usePaperStore.getState().consumeLimitSelection(sel!.nonce);
    expect(usePaperStore.getState().pendingLimitSelection).toBeNull();
  });

  it('executes triggered Market TP at observed executable quote with taker fee, never inventing TP liquidity (P1-08)', () => {
    usePaperStore.getState().placeMarketOrder({
      coin: 'SOL',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 5,
      maxLeverage: 20,
      szDecimals: 2,
      executionPrice: 100,
      builderFeeBps: 0,
      tpPrice: 110,
    });

    // Mark reaches 111 while executable bestBid is only 108 -> must fill at 108 with taker fee (NOT 110 maker!)
    usePaperStore.getState().processMarkTick('live', 'SOL', 111, 0, { bestBid: 108, bestAsk: 109 });
    const s = usePaperStore.getState();
    expect(s.positions.SOL).toBeUndefined();
    const fill = s.tradeHistory[0]!;
    expect(fill.action).toBe('tp');
    expect(fill.orderType).toBe('market');
    expect(fill.price).toBe(108);
    expect(fill.realizedPnl).toBeCloseTo(80, 4);
    expect(fill.feeUsd).toBeCloseTo((10 * 108 * DEFAULT_EXCHANGE_TAKER_FEE_BPS) / 10_000, 6);
  });

  it('reconciles stale L2 book against newer BBO, respects explicit 0 liquidity, and preserves exact lots (P1-14, P2-02)', () => {
    // Stale L2 book (t=1000) has ask at 100; newer BBO (t=2000) moved market to 109 / 110 with 4 coins available
    const res = usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 120,
      sizeUsd: 1_000, // 8.3333 coins @ 120 at szDecimals=4
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 109,
      executableAsk: 110,
      executableBidSize: 4,
      executableAskSize: 4,
      quoteTimestamp: quoteTime,
      bookTimestamp: quoteTime - 1000,
      oppositeBookLevels: [{ price: 100, size: 50 }],
    });

    expect(res.ok).toBe(true);
    expect(res.message).toContain('residual resting');

    const s = usePaperStore.getState();
    // MUST fill at newer BBO ask 110 (NOT stale L2 100!) for 4 coins, and rest exact 4.3333 coins (NOT 4.3332!)
    expect(s.positions.SOL?.entryPrice).toBe(110);
    expect(s.positions.SOL?.sizeCoins).toBe(4);
    expect(s.openOrders).toHaveLength(1);
    expect(s.openOrders[0]?.sizeCoins).toBe(4.3333);

    // Explicit 0 askSize on resting quote matching MUST fill 0 coins!
    usePaperStore.getState().processQuoteTick('live', 'SOL', 109, 110, 10, 0);
    expect(usePaperStore.getState().openOrders).toHaveLength(1);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(4.3333);
  });

  it('derives marketable-limit message strictly from committed residual orders (P1-14)', () => {
    // Low cash: enough for partial fill at 100 (4 coins @ 1x = $400 + fee) but NOT enough to rest residual at 120 ($520 margin)
    usePaperStore.setState((prev) => ({
      ...prev,
      cashBalance: 450,
      accounts: {
        ...prev.accounts,
        live: { ...prev.accounts.live, cashBalance: 450 },
      },
    }));

    const res = usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 120,
      sizeUsd: 1_000,
      leverage: 1,
      maxLeverage: 20,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 99,
      executableAsk: 100,
      executableAskSize: 4,
      quoteTimestamp: quoteTime,
      bookTimestamp: quoteTime - 1000,
    });

    expect(res.ok).toBe(true);
    expect(usePaperStore.getState().openOrders).toHaveLength(0);
    expect(res.message).not.toContain('residual resting');
  });

  it('enforces single-tier notional limit for larger accounts (P1-07/P2)', () => {
    usePaperStore.setState((prev) => ({
      ...prev,
      cashBalance: 1_000_000,
      accounts: {
        ...prev.accounts,
        live: { ...prev.accounts.live, cashBalance: 1_000_000 },
      },
    }));

    // ARB single-tier upper bound is $3,000,000 -> attempting $4,000,000 notional must be rejected
    const res = usePaperStore.getState().placeMarketOrder({
      coin: 'ARB',
      side: 'long',
      sizeUsd: 4_000_000,
      leverage: 10,
      maxLeverage: 10,
      szDecimals: 1,
      singleTierMaxNotionalUsd: 3_000_000,
      executionPrice: 100,
      builderFeeBps: 0,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('single-tier limit');
  });

  it('sorts buys and sells independently so opposite-side orders never break price priority (P2-08)', () => {
    // Place Buy #1 @ 100 (seq 1), Sell #2 @ 90 (seq 2), Buy #3 @ 110 (seq 3)
    usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 100,
      sizeUsd: 1_000, // 10 coins
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      builderFeeBps: 0,
      executableBid: 115,
      executableAsk: 120,
    });
    usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'short',
      limitPrice: 130,
      sizeUsd: 1_300,
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      builderFeeBps: 0,
      executableBid: 115,
      executableAsk: 120,
    });
    usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 110,
      sizeUsd: 1_100, // 10 coins
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      builderFeeBps: 0,
      executableBid: 115,
      executableAsk: 120,
    });

    const buy100Id = usePaperStore.getState().openOrders[0]!.id;
    const buy110Id = usePaperStore.getState().openOrders[2]!.id;

    // 1 coin available on ask at 99 -> MUST fill 1 coin of the HIGHER 110 bid (leaving 100 bid untouched at 10 coins)!
    usePaperStore.getState().processQuoteTick('live', 'SOL', 98, 99, 0, 1);

    const remaining100 = usePaperStore.getState().openOrders.find((o) => o.id === buy100Id);
    const remaining110 = usePaperStore.getState().openOrders.find((o) => o.id === buy110Id);
    expect(remaining100?.sizeCoins).toBe(10);
    expect(remaining110?.sizeCoins).toBe(9);
    expect(usePaperStore.getState().positions.SOL?.entryPrice).toBe(110);
  });

  it('matches 100% crossing limit sizing cleanly in execution at 40x (P2-05)', () => {
    // 10,000 cash, 40x leverage, crossing limit @ 100 -> solved at 4.5 bps taker fee must execute without rejection
    const maxNotional = Math.floor((10_000 / (1 / 40 + DEFAULT_EXCHANGE_TAKER_FEE_BPS / 10_000)) * 100) / 100;
    const res = usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 100,
      sizeUsd: maxNotional,
      leverage: 40,
      maxLeverage: 40,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 99.9,
      executableAsk: 100,
    });
    expect(res.ok).toBe(true);
    expect(usePaperStore.getState().positions.BTC).toBeDefined();
  });

  it('retains off-screen mark-triggered TP until a real executable quote arrives and fills at that quote with taker fee (P1-08)', () => {
    // Long off-screen BTC @ 100 with TP 110
    usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 1_000,
      leverage: 5,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 100,
      builderFeeBps: 0,
      tpPrice: 110,
    });

    // Mark reaches 111 while off-screen with NO observed executable bid (bestBid = 0)
    usePaperStore.getState().processMarkTick('live', 'BTC', 111, 0, { bestBid: 0, bestAsk: 0 });
    expect(usePaperStore.getState().positions.BTC).toBeDefined();
    expect(usePaperStore.getState().positions.BTC?.pendingTpTriggered).toBe(true);
    expect(usePaperStore.getState().tradeHistory).toHaveLength(1); // Must NOT have filled at mark 111!

    // Persists across storage reload
    usePaperStore.getState().reloadFromStorage();
    expect(usePaperStore.getState().positions.BTC?.pendingTpTriggered).toBe(true);

    // First real executable bid arrives at 109.5 -> executes pending TP immediately at 109.5 with taker fee
    usePaperStore.getState().processQuoteTick('live', 'BTC', 109.5, 110, 50, 50, 0);
    expect(usePaperStore.getState().positions.BTC).toBeUndefined();
    const longFill = usePaperStore.getState().tradeHistory[0]!;
    expect(longFill.action).toBe('tp');
    expect(longFill.orderType).toBe('market');
    expect(longFill.price).toBe(109.5);
    expect(longFill.feeUsd).toBeCloseTo((10 * 109.5 * DEFAULT_EXCHANGE_TAKER_FEE_BPS) / 10_000, 6);

    // Short off-screen ETH @ 100 with TP 90
    usePaperStore.getState().placeMarketOrder({
      coin: 'ETH',
      side: 'short',
      sizeUsd: 1_000,
      leverage: 5,
      maxLeverage: 25,
      szDecimals: 4,
      executionPrice: 100,
      builderFeeBps: 0,
      tpPrice: 90,
    });
    usePaperStore.getState().processMarkTick('live', 'ETH', 89, 0, { bestBid: 0, bestAsk: 0 });
    expect(usePaperStore.getState().positions.ETH?.pendingTpTriggered).toBe(true);

    usePaperStore.getState().processQuoteTick('live', 'ETH', 90, 90.5, 50, 50, 0);
    expect(usePaperStore.getState().positions.ETH).toBeUndefined();
    const shortFill = usePaperStore.getState().tradeHistory[0]!;
    expect(shortFill.action).toBe('tp');
    expect(shortFill.price).toBe(90.5);
    expect(shortFill.feeUsd).toBeCloseTo((10 * 90.5 * DEFAULT_EXCHANGE_TAKER_FEE_BPS) / 10_000, 6);
  });

  it('caps resting fills strictly at observed liquidity and refunds sub-dollar dust instead of overfilling (P1-14)', () => {
    // 1-coin resting buy @ 100 ($100 notional, 10x -> $10 margin + $0.015 fee)
    usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 100,
      sizeUsd: 100,
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 3,
      builderFeeBps: 0,
      executableBid: 104,
      executableAsk: 105,
    });

    // Only 0.995 coins available at ask 100 -> MUST fill strictly 0.995 (NEVER 1.000!), cancel $0.50 dust, and refund its unused reserve
    usePaperStore.getState().processQuoteTick('live', 'SOL', 99.5, 100, 10, 0.995);

    const s = usePaperStore.getState();
    expect(s.openOrders).toHaveLength(0);
    expect(s.positions.SOL?.sizeCoins).toBe(0.995);
    expect(s.tradeHistory[0]?.sizeCoins).toBe(0.995);
    // Exact accounting: 10,000 - (0.995 * 100 / 10) margin - (0.995 * 100 * 1.5 / 10000) fee
    const expectedCash = STARTING_PAPER_EQUITY - 9.95 - (99.5 * DEFAULT_EXCHANGE_MAKER_FEE_BPS) / 10_000;
    expect(s.cashBalance).toBeCloseTo(expectedCash, 6);
  });

  it('carries instrument single-tier cap on resting orders across reload so $4M BTC fills cleanly (P1-07/P2)', () => {
    usePaperStore.setState((prev) => ({
      ...prev,
      cashBalance: 1_000_000,
      accounts: {
        ...prev.accounts,
        live: { ...prev.accounts.live, cashBalance: 1_000_000 },
      },
    }));

    // Passive $4M BTC buy with BTC's $150M first-tier cap
    const placed = usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 100,
      sizeUsd: 4_000_000,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      singleTierMaxNotionalUsd: 150_000_000,
      builderFeeBps: 0,
      executableBid: 105,
      executableAsk: 106,
    });
    expect(placed.ok).toBe(true);

    // Reload from localStorage -> cap must survive reload!
    usePaperStore.getState().reloadFromStorage();
    expect(usePaperStore.getState().openOrders[0]?.singleTierMaxNotionalUsd).toBe(150_000_000);

    // Fill all 40,000 coins at ask 100 (50,000 available) -> MUST fill cleanly, NOT vanish under $3M fallback!
    usePaperStore.getState().processQuoteTick('live', 'BTC', 99.5, 100, 50_000, 50_000);
    expect(usePaperStore.getState().openOrders).toHaveLength(0);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(40_000);
    expect(usePaperStore.getState().positions.BTC?.singleTierMaxNotionalUsd).toBe(150_000_000);

    // Reverse that same funded $4M BTC position after reload -> MUST carry BTC's $150M cap into leg 2!
    usePaperStore.getState().reloadFromStorage();
    const rev = usePaperStore.getState().reversePosition('BTC', 100, 100, 0);
    expect(rev.ok).toBe(true);
    expect(usePaperStore.getState().positions.BTC?.side).toBe('short');
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(40_000);
  });

  it('deduplicates consumed liquidity across equivalent L2 and BBO frames at the same exchange timestamp (P1-14)', () => {
    // 10-coin resting buy @ 100
    usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 100,
      sizeUsd: 1_000,
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      builderFeeBps: 0,
      executableBid: 104,
      executableAsk: 105,
    });

    // BBO at t=1000 shows 4 coins @ ask 100 -> fills 4 coins (6 remaining)
    usePaperStore.getState().processQuoteTick('live', 'SOL', 99, 100, 10, 4, 0, undefined, quoteTime);
    expect(usePaperStore.getState().positions.SOL?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(6);

    // Reload from localStorage between BBO(t=1000) and equivalent L2(t=1000) -> MUST remember 4 consumed! (P1-14)
    usePaperStore.getState().reloadFromStorage();
    usePaperStore.getState().processQuoteTick('live', 'SOL', 99, 100, 10, 4, 0, undefined, quoteTime);
    expect(usePaperStore.getState().positions.SOL?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(6);

    // Newer quote at t=1500 showing fresh 4 coins @ 100 -> fills 4 more (total 8)
    usePaperStore.getState().processQuoteTick('live', 'SOL', 99, 100, 10, 4, 0, undefined, quoteTime + 1);
    expect(usePaperStore.getState().positions.SOL?.sizeCoins).toBe(8);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(2);
  });

  it('rejects any older exchange timestamp after reload regardless of different price (P1-14)', () => {
    // 10-coin BTC buy limit @ 100
    usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 100,
      sizeUsd: 1_000,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 104,
      executableAsk: 105,
    });

    const T = Date.now();
    // Fill 4 @ ask 100, exchange time T -> leaves 6 resting
    usePaperStore.getState().processQuoteTick('live', 'BTC', 99, 100, 10, 4, 0, undefined, T);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(6);

    // Reload from localStorage -> persisted BTC ask record shows consumed at T (price 100)
    usePaperStore.getState().reloadFromStorage();

    // Replaying older frames at DIFFERENT price 99 (T-2, T-1, duplicate T-1) MUST leave 4/6 intact!
    usePaperStore.getState().processQuoteTick('live', 'BTC', 98, 99, 10, 4, 0, undefined, T - 2);
    usePaperStore.getState().processQuoteTick('live', 'BTC', 98, 99, 10, 4, 0, undefined, T - 1);
    usePaperStore.getState().processQuoteTick('live', 'BTC', 98, 99, 10, 4, 0, undefined, T - 1);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(6);

    // Equal-timestamp same-price duplicate at T also stays 4/6
    usePaperStore.getState().processQuoteTick('live', 'BTC', 99, 100, 10, 4, 0, undefined, T);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(6);

    // Genuinely newer eligible 4-coin ask at T+1 advances cleanly to 8 filled / 2 resting
    usePaperStore.getState().processQuoteTick('live', 'BTC', 98, 99, 10, 4, 0, undefined, T + 1);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(8);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(2);
  });

  it('produces zero immediate fills for manual crossing Limit and Market orders against T-1 L2 snapshot after reload (P1-14)', () => {
    // Start at 4 filled / 6 resting at exchange time T
    usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 100,
      sizeUsd: 1_000,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 104,
      executableAsk: 105,
    });

    const T = Date.now();
    usePaperStore.getState().processQuoteTick('live', 'BTC', 99, 100, 10, 4, 0, undefined, T);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(6);

    // Reload from localStorage (persisted BTC:ask timestamp = T)
    usePaperStore.getState().reloadFromStorage();

    // T-1 L2 snapshot with asks (4@98, 4@99): submit two separate $400 crossing buy limits @ 100
    for (let i = 0; i < 2; i++) {
      const limRes = usePaperStore.getState().placeLimitOrder({
        coin: 'BTC',
        side: 'long',
        limitPrice: 100,
        sizeUsd: 400,
        leverage: 10,
        maxLeverage: 40,
        szDecimals: 4,
        builderFeeBps: 0,
        executableBid: 97,
        executableAsk: 98,
        executableAskSize: 4,
        quoteTimestamp: T - 1,
        bookTimestamp: T - 1,
        oppositeBookLevels: [
          { price: 98, size: 4 },
          { price: 99, size: 4 },
        ],
      });
      expect(limRes.ok).toBe(true);
    }
    // Position MUST stay strictly at 4 (zero immediate fills from T-1!)
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(6);

    // Manual $392 Market buy against that same T-1 snapshot MUST reject with zero fill
    const mktRes = usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 392,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 98,
      builderFeeBps: 0,
      quoteTimestamp: T - 1,
    });
    expect(mktRes.ok).toBe(false);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);

    // Genuinely newer T+1 Market buy DOES fill cleanly
    const freshMkt = usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 392,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 98,
      builderFeeBps: 0,
      quoteTimestamp: T + 1,
    });
    expect(freshMkt.ok).toBe(true);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(8);
  });

  it('caps aggregate immediate fills at displayed multi-level depth across sequential crossing limits on both sides (P1-14)', () => {
    const T = Date.now();

    // 1. Fresh two-level ask book (2@100, 2@101): two sequential 4-coin buy limits @ 101 without book update
    const buy1 = usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 101,
      sizeUsd: 404, // 4 coins @ 101
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 99,
      executableAsk: 100,
      executableAskSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 100, size: 2 },
        { price: 101, size: 2 },
      ],
    });
    expect(buy1.ok).toBe(true);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);

    const buy2 = usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 101,
      sizeUsd: 404,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 99,
      executableAsk: 100,
      executableAskSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 100, size: 2 },
        { price: 101, size: 2 },
      ],
    });
    expect(buy2.ok).toBe(true);
    // Aggregate immediate fills MUST stop strictly at 4 (never 6!), with order 2 resting passively
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().openOrders).toHaveLength(1);
    expect(usePaperStore.getState().openOrders[0]?.sizeCoins).toBe(4);

    // Also survives reload cleanly if a third order tries the same snapshot T
    usePaperStore.getState().reloadFromStorage();
    const buy3 = usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 101,
      sizeUsd: 404,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 99,
      executableAsk: 100,
      executableAskSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 100, size: 2 },
        { price: 101, size: 2 },
      ],
    });
    expect(buy3.ok).toBe(true);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);

    // 2. Mirrored sell-side test on fresh ETH bid book (2@100, 2@99): two sequential 4-coin sell limits @ 99
    const sell1 = usePaperStore.getState().placeLimitOrder({
      coin: 'ETH',
      side: 'short',
      limitPrice: 99,
      sizeUsd: 396, // 4 coins @ 99
      leverage: 10,
      maxLeverage: 25,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 100,
      executableAsk: 101,
      executableBidSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 100, size: 2 },
        { price: 99, size: 2 },
      ],
    });
    expect(sell1.ok).toBe(true);
    expect(usePaperStore.getState().positions.ETH?.sizeCoins).toBe(4);

    const sell2 = usePaperStore.getState().placeLimitOrder({
      coin: 'ETH',
      side: 'short',
      limitPrice: 99,
      sizeUsd: 396,
      leverage: 10,
      maxLeverage: 25,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 100,
      executableAsk: 101,
      executableBidSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 100, size: 2 },
        { price: 99, size: 2 },
      ],
    });
    expect(sell2.ok).toBe(true);
    // Aggregate immediate fills MUST stop strictly at 4 on sell side too (never 6!)
    expect(usePaperStore.getState().positions.ETH?.sizeCoins).toBe(4);
  });

  it('rejects manual Market buy/sell after Limit exhausts all observed depth at T, including after reload, and executes on T+1 (P1-14)', () => {
    const T = Date.now();

    // 1. Buy side: ask book (2@100, 2@101) at T -> 4-coin crossing Limit fills all 4
    const buyLimit = usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 101,
      sizeUsd: 404,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 99,
      executableAsk: 100,
      executableAskSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 100, size: 2 },
        { price: 101, size: 2 },
      ],
    });
    expect(buyLimit.ok).toBe(true);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);
    const buyCashBeforeMkt = usePaperStore.getState().cashBalance;
    const buyHistoryBeforeMkt = usePaperStore.getState().tradeHistory.length;

    // Subsequent 2-coin Market buy at SAME timestamp T -> MUST reject with 0 coins, 0 fees, 0 fills!
    const exhaustedBuyMkt = usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 200,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 100,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 100, size: 2 },
        { price: 101, size: 2 },
      ],
    });
    expect(exhaustedBuyMkt.ok).toBe(false);
    expect(usePaperStore.getState().positions.BTC?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().cashBalance).toBe(buyCashBeforeMkt);
    expect(usePaperStore.getState().tradeHistory.length).toBe(buyHistoryBeforeMkt);

    // 2. Sell side after reload: bids (2@101, 2@100) at T -> 4-coin crossing Sell Limit fills all 4
    const sellLimit = usePaperStore.getState().placeLimitOrder({
      coin: 'ETH',
      side: 'short',
      limitPrice: 100,
      sizeUsd: 400,
      leverage: 10,
      maxLeverage: 25,
      szDecimals: 4,
      builderFeeBps: 0,
      executableBid: 101,
      executableAsk: 102,
      executableBidSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 101, size: 2 },
        { price: 100, size: 2 },
      ],
    });
    expect(sellLimit.ok).toBe(true);
    expect(usePaperStore.getState().positions.ETH?.sizeCoins).toBe(4);
    const sellCashBeforeReload = usePaperStore.getState().cashBalance;
    const sellHistoryBeforeReload = usePaperStore.getState().tradeHistory.length;

    // Reload from localStorage & replay identical T snapshot -> 2-coin Market sell MUST reject (0 coins/fees/fills)
    usePaperStore.getState().reloadFromStorage();
    const exhaustedSellMkt = usePaperStore.getState().placeMarketOrder({
      coin: 'ETH',
      side: 'short',
      sizeUsd: 202,
      leverage: 10,
      maxLeverage: 25,
      szDecimals: 4,
      executionPrice: 101,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 101, size: 2 },
        { price: 100, size: 2 },
      ],
    });
    expect(exhaustedSellMkt.ok).toBe(false);
    expect(usePaperStore.getState().positions.ETH?.sizeCoins).toBe(4);
    expect(usePaperStore.getState().cashBalance).toBe(sellCashBeforeReload);
    expect(usePaperStore.getState().tradeHistory.length).toBe(sellHistoryBeforeReload);

    // Replenishment at T+1 executes cleanly!
    const replenishedSellMkt = usePaperStore.getState().placeMarketOrder({
      coin: 'ETH',
      side: 'short',
      sizeUsd: 202,
      leverage: 10,
      maxLeverage: 25,
      szDecimals: 4,
      executionPrice: 101,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T + 1,
      bookTimestamp: T + 1,
      oppositeBookLevels: [
        { price: 101, size: 2 },
        { price: 100, size: 2 },
      ],
    });
    expect(replenishedSellMkt.ok).toBe(true);
    expect(usePaperStore.getState().positions.ETH?.sizeCoins).toBe(6);
  });

  it('gives BBO precedence over conflicting L2 at equal timestamps for price and size on both sides (P1)', () => {
    const T = Date.now();

    // 1. Buy price conflict at equal timestamp T: L2 ask 50,000 replaced by BBO ask 50,002
    const buyConflict = usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 500.02, // 0.01 BTC @ 50,002
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 5,
      executionPrice: 50_002,
      builderFeeBps: 0,
      executableSize: 0.5,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 50_000, size: 1 },
        { price: 50_005, size: 2 },
      ],
    });
    expect(buyConflict.ok).toBe(true);
    expect(usePaperStore.getState().positions.BTC?.entryPrice).toBe(50_002);
    expect(buyConflict.avgFillPrice).toBe(50_002);

    // 2. Sell price conflict at equal timestamp T: L2 bid 50,000 replaced by BBO bid 49,998
    const sellConflict = usePaperStore.getState().placeMarketOrder({
      coin: 'ETH',
      side: 'short',
      sizeUsd: 499.98, // 0.01 ETH @ 49,998
      leverage: 10,
      maxLeverage: 25,
      szDecimals: 4,
      executionPrice: 49_998,
      builderFeeBps: 0,
      executableSize: 0.5,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 50_000, size: 1 },
        { price: 49_995, size: 2 },
      ],
    });
    expect(sellConflict.ok).toBe(true);
    expect(usePaperStore.getState().positions.ETH?.entryPrice).toBe(49_998);
    expect(sellConflict.avgFillPrice).toBe(49_998);

    // 3. Size-only conflict at equal timestamp T: L2 ask 2@100 reduced by BBO to 1@100 (+ deeper 2@101)
    const sizeConflict = usePaperStore.getState().placeMarketOrder({
      coin: 'SOL',
      side: 'long',
      sizeUsd: 200, // 2 SOL
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      executionPrice: 100,
      builderFeeBps: 0,
      executableSize: 1, // BBO reduced size from 2 -> 1!
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 100, size: 2 },
        { price: 101, size: 2 },
      ],
    });
    expect(sizeConflict.ok).toBe(true);
    // MUST fill 1@100 + 1@101 (avg 100.5), NEVER 2@100!
    expect(usePaperStore.getState().positions.SOL?.sizeCoins).toBe(2);
    expect(sizeConflict.avgFillPrice).toBeCloseTo(100.5, 6);
  });

  it('applies $1 minimum to aggregate order notional across sub-$1 DOGE levels (P2-1)', () => {
    const T = Date.now();
    // 5 @ 0.15000 ($0.75) + 5 @ 0.15001 ($0.75005) = $1.50005 aggregate >= $1
    const mkt = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE',
      side: 'long',
      sizeUsd: 1.5,
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      executionPrice: 0.15,
      builderFeeBps: 0,
      executableSize: 5,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 0.15, size: 5 },
        { price: 0.15001, size: 5 },
      ],
    });
    expect(mkt.ok).toBe(true);
    expect(mkt.filledSize).toBe(10);
    expect(mkt.requestedSize).toBe(10);
    expect(usePaperStore.getState().positions.DOGE?.sizeCoins).toBe(10);
    expect(mkt.filledNotionalUsd).toBeCloseTo(1.50005, 6);

    // Same for crossing Limit on a fresh timestamp T+1
    const lim = usePaperStore.getState().placeLimitOrder({
      coin: 'DOGE',
      side: 'long',
      limitPrice: 0.15001,
      sizeUsd: 1.5001,
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      builderFeeBps: 0,
      executableBid: 0.1499,
      executableAsk: 0.15,
      executableAskSize: 5,
      quoteTimestamp: T + 1,
      bookTimestamp: T + 1,
      oppositeBookLevels: [
        { price: 0.15, size: 5 },
        { price: 0.15001, size: 5 },
      ],
    });
    expect(lim.ok).toBe(true);
    expect(usePaperStore.getState().positions.DOGE?.sizeCoins).toBe(20);
  });

  it('returns accurate weighted-average price and distinguishes 4/4, 4/10 partial, and level-2-only Market confirmations (P2-2)', () => {
    const T = Date.now();
    const book = [
      { price: 100, size: 2 },
      { price: 101, size: 2 },
    ];

    // 1. Full 4/4 fill across 2@100 + 2@101 -> avg 100.5, no partial fraction
    const full = usePaperStore.getState().placeMarketOrder({
      coin: 'BTC',
      side: 'long',
      sizeUsd: 400, // 4 coins
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 100,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: book,
    });
    expect(full.ok).toBe(true);
    expect(full.filledSize).toBe(4);
    expect(full.requestedSize).toBe(4);
    expect(full.avgFillPrice).toBeCloseTo(100.5, 6);
    expect(full.message).toContain('Filled LONG BTC');
    expect(full.message).toContain('$100.5');
    expect(full.message).not.toContain('4 / 4');

    // 2. Partial 4/10 fill across 2@100 + 2@101 on T+1 -> reports 4 / 10 @ $100.5
    const partial = usePaperStore.getState().placeMarketOrder({
      coin: 'ETH',
      side: 'long',
      sizeUsd: 1_000, // 10 coins requested, only 4 available
      leverage: 10,
      maxLeverage: 25,
      szDecimals: 4,
      executionPrice: 100,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T + 1,
      bookTimestamp: T + 1,
      oppositeBookLevels: book,
    });
    expect(partial.ok).toBe(true);
    expect(partial.filledSize).toBe(4);
    expect(partial.requestedSize).toBe(10);
    expect(partial.avgFillPrice).toBeCloseTo(100.5, 6);
    expect(partial.message).toContain('4 / 10 ETH');
    expect(partial.message).toContain('$100.5');

    // 3. Level 0 (2@100) consumed by Limit -> subsequent 2-coin Market fills entirely at 101 and confirms $101!
    const consumeTop = usePaperStore.getState().placeLimitOrder({
      coin: 'SOL',
      side: 'long',
      limitPrice: 100,
      sizeUsd: 200,
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      builderFeeBps: 0,
      executableBid: 99,
      executableAsk: 100,
      executableAskSize: 2,
      quoteTimestamp: T + 2,
      bookTimestamp: T + 2,
      oppositeBookLevels: book,
    });
    expect(consumeTop.ok).toBe(true);

    const lvl2Only = usePaperStore.getState().placeMarketOrder({
      coin: 'SOL',
      side: 'long',
      sizeUsd: 200, // 2 coins
      leverage: 10,
      maxLeverage: 20,
      szDecimals: 2,
      executionPrice: 100,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T + 2,
      bookTimestamp: T + 2,
      oppositeBookLevels: book,
    });
    expect(lvl2Only.ok).toBe(true);
    expect(lvl2Only.filledSize).toBe(2);
    expect(lvl2Only.requestedSize).toBe(2);
    expect(lvl2Only.avgFillPrice).toBeCloseTo(101, 6);
    expect(lvl2Only.message).toContain('$101');
    expect(lvl2Only.message).not.toContain('$100');
  });

  it('enforces inclusive $1.00 aggregate Market minimum at exact decimal precision (0.99998 reject, 1.00000 fill, 1.00002 fill) (P2)', () => {
    const T = Date.now();

    // 1. Below minimum: 3 * 0.20042 + 2 * 0.19936 = 0.99998 -> REJECTED with 0 fills & 0 fees
    const belowMin = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE',
      side: 'short',
      sizeUsd: 1.0021, // 5 DOGE @ 0.20042
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      executionPrice: 0.20042,
      builderFeeBps: 0,
      executableSize: 3,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 0.20042, size: 3 },
        { price: 0.19936, size: 2 },
      ],
    });
    expect(belowMin.ok).toBe(false);
    expect(usePaperStore.getState().positions.DOGE).toBeUndefined();
    expect(usePaperStore.getState().tradeHistory).toHaveLength(0);

    // 2. Exact boundary: 3 * 0.20042 + 2 * 0.19937 = 1.00000 (0.9999999999999999 in IEEE-754) -> FILLS cleanly!
    const exactMin = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE',
      side: 'short',
      sizeUsd: 1.0021, // 5 DOGE @ 0.20042
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      executionPrice: 0.20042,
      builderFeeBps: 0,
      executableSize: 3,
      quoteTimestamp: T + 1,
      bookTimestamp: T + 1,
      oppositeBookLevels: [
        { price: 0.20042, size: 3 },
        { price: 0.19937, size: 2 },
      ],
    });
    expect(exactMin.ok).toBe(true);
    expect(exactMin.filledSize).toBe(5);
    expect(usePaperStore.getState().positions.DOGE?.sizeCoins).toBe(5);

    // 3. Above minimum: 3 * 0.20042 + 2 * 0.19938 = 1.00002 -> FILLS cleanly!
    const aboveMin = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE',
      side: 'short',
      sizeUsd: 1.0021, // 5 DOGE @ 0.20042
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      executionPrice: 0.20042,
      builderFeeBps: 0,
      executableSize: 3,
      quoteTimestamp: T + 2,
      bookTimestamp: T + 2,
      oppositeBookLevels: [
        { price: 0.20042, size: 3 },
        { price: 0.19938, size: 2 },
      ],
    });
    expect(aboveMin.ok).toBe(true);
    expect(aboveMin.filledSize).toBe(5);
    expect(usePaperStore.getState().positions.DOGE?.sizeCoins).toBe(10);
  });

  it('rolls back a sub-dollar first fill if the second ask exceeds the remaining margin', () => {
    usePaperStore.setState((s) => ({
      cashBalance: 0.10,
      accounts: { ...s.accounts, live: { ...s.accounts.live, cashBalance: 0.10 } },
    }));
    const before = structuredClone(usePaperStore.getState().accounts.live);
    const persisted = localStorage.getItem(PAPER_STORAGE_KEY);
    const result = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE', side: 'long', leverage: 5, szDecimals: 0, sizeUsd: 1.01, builderFeeBps: 0,
      executionPrice: 0.19937, executableSize: 2, quoteTimestamp: quoteTime, bookTimestamp: quoteTime,
      oppositeBookLevels: [{ price: 0.19937, size: 2 }, { price: 0.20042, size: 3 }],
    });
    expect(result).toMatchObject({ ok: false, error: 'Minimum quantized order size is $1.00' });
    expect(usePaperStore.getState().accounts.live).toEqual(before);
    expect(usePaperStore.getState().tradeHistory).toHaveLength(0);
    expect(localStorage.getItem(PAPER_STORAGE_KEY)).toBe(persisted);
  });

  it('discards all fills when the requested Market take profit is below the final weighted entry', () => {
    const before = structuredClone(usePaperStore.getState().accounts.live);
    const result = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE', side: 'long', leverage: 5, szDecimals: 0, sizeUsd: 1.01, builderFeeBps: 0,
      executionPrice: 0.19937, executableSize: 2, quoteTimestamp: quoteTime, bookTimestamp: quoteTime,
      oppositeBookLevels: [{ price: 0.19937, size: 2 }, { price: 0.20042, size: 3 }], tpPrice: 0.1998,
    });
    expect(result).toMatchObject({ ok: false, error: 'Long Take Profit must be above entry price' });
    expect(usePaperStore.getState().accounts.live).toEqual(before);
  });

  it('commits a partial Market sweep worth exactly one dollar when the next slice fails', () => {
    usePaperStore.setState((s) => ({
      cashBalance: 0.22,
      accounts: { ...s.accounts, live: { ...s.accounts.live, cashBalance: 0.22 } },
    }));
    const result = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE', side: 'long', leverage: 5, szDecimals: 0, sizeUsd: 2.5, builderFeeBps: 0,
      executionPrice: 0.5, executableSize: 2, quoteTimestamp: quoteTime, bookTimestamp: quoteTime,
      oppositeBookLevels: [{ price: 0.5, size: 2 }, { price: 0.55, size: 3 }],
    });
    expect(result).toMatchObject({ ok: true, filledSize: 2, filledNotionalUsd: 1 });
    expect(usePaperStore.getState().tradeHistory).toHaveLength(1);
    expect(usePaperStore.getState().tradeHistory[0]?.feeUsd).toBeCloseTo(0.00045, 10);
  });

  it('excludes an unfilled dust reversal from the Market minimum', () => {
    const { placeMarketOrder } = usePaperStore.getState();
    const base = { coin: 'DOGE', leverage: 5, szDecimals: 0, builderFeeBps: 0 };
    expect(placeMarketOrder({ ...base, side: 'short', sizeUsd: 1.5, executionPrice: 1.5 }).ok).toBe(true);
    const before = structuredClone(usePaperStore.getState().accounts.live);
    // The first coin closes the short for $0.60, the second is too small to open a long.
    expect(placeMarketOrder({ ...base, side: 'long', sizeUsd: 1.2, executionPrice: 0.6 }).ok).toBe(false);
    expect(usePaperStore.getState().accounts.live).toEqual(before);
  });

  it('enforces inclusive $1.00 aggregate Market BUY minimum across two asks (0.99998 reject, 1.00000 fill, 1.00002 fill) (P2)', () => {
    const T = Date.now();

    // 1. Buy 5 DOGE lifting 2 @ 0.19936 + 3 @ 0.20042 = $0.99998 -> REJECTED (0 fills, 0 fees)
    const buyBelow = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE',
      side: 'long',
      sizeUsd: 1.01, // floor(1.01 / 0.19936) = 5 DOGE
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      executionPrice: 0.19936,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T,
      bookTimestamp: T,
      oppositeBookLevels: [
        { price: 0.19936, size: 2 },
        { price: 0.20042, size: 3 },
      ],
    });
    expect(buyBelow.ok).toBe(false);
    expect(usePaperStore.getState().positions.DOGE).toBeUndefined();
    expect(usePaperStore.getState().tradeHistory).toHaveLength(0);

    // 2. Buy 5 DOGE lifting 2 @ 0.19937 + 3 @ 0.20042 = $1.00000 (5*0.19937 = $0.99685 < $1) -> FILLS cleanly!
    const buyExact = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE',
      side: 'long',
      sizeUsd: 1.01, // 5 DOGE
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      executionPrice: 0.19937,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T + 1,
      bookTimestamp: T + 1,
      oppositeBookLevels: [
        { price: 0.19937, size: 2 },
        { price: 0.20042, size: 3 },
      ],
    });
    expect(buyExact.ok).toBe(true);
    expect(buyExact.filledSize).toBe(5);
    expect(buyExact.filledNotionalUsd).toBeCloseTo(1.0, 8);
    expect(usePaperStore.getState().positions.DOGE?.sizeCoins).toBe(5);
    const exactFees = usePaperStore
      .getState()
      .tradeHistory.reduce((acc, f) => acc + f.feeUsd, 0);
    expect(exactFees).toBeCloseTo(0.00045, 9);

    // 3. Buy 5 DOGE lifting 2 @ 0.19938 + 3 @ 0.20042 = $1.00002 -> FILLS cleanly!
    usePaperStore.getState().resetAccount('live');
    const buyAbove = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE',
      side: 'long',
      sizeUsd: 1.01, // 5 DOGE
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      executionPrice: 0.19938,
      builderFeeBps: 0,
      executableSize: 2,
      quoteTimestamp: T + 2,
      bookTimestamp: T + 2,
      oppositeBookLevels: [
        { price: 0.19938, size: 2 },
        { price: 0.20042, size: 3 },
      ],
    });
    expect(buyAbove.ok).toBe(true);
    expect(buyAbove.filledSize).toBe(5);
    expect(buyAbove.filledNotionalUsd).toBeCloseTo(1.00002, 8);
    const aboveFees = usePaperStore
      .getState()
      .tradeHistory.reduce((acc, f) => acc + f.feeUsd, 0);
    expect(aboveFees).toBeCloseTo(0.000450009, 9);
  });
});
