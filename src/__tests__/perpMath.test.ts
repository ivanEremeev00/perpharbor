import { describe, expect, it } from 'vitest';
import {
  addSizeCoins,
  calcFeeBreakdown,
  calcInitialMargin,
  calcIsolatedLiquidationPrice,
  calcLiquidationPrice,
  calcMaintenanceMarginRate,
  calcNotional,
  calcOrderPreview,
  calcRealizedPnl,
  calcRoePct,
  calcUnrealizedPnl,
  clampLeverage,
  DEFAULT_EXCHANGE_MAKER_FEE_BPS,
  DEFAULT_EXCHANGE_TAKER_FEE_BPS,
  formatCompactUsd,
  formatPct,
  formatPrice,
  formatUsd,
  getExecutionPricePrecision,
  getExecutionTickSize,
  getPricePrecision,
  getPriceTickSize,
  isLimitOrderMarketable,
  quantizePrice,
  quantizeSize,
  settleIsolatedClose,
  solveMaxAffordableOrder,
  subtractSizeCoins,
  validateBracketPrices,
} from '../engine/perpMath';

describe('perpMath (P1-07, P1-08, P1-15, P2-01, P2-02, P2-05, P2-06)', () => {
  it('matches Hyperliquid single-tier isolated liquidation formula (P1-07)', () => {
    // Entry 100, 10x isolated on a 40x-max asset (l = 1 / 80 = 0.0125)
    expect(calcMaintenanceMarginRate(40)).toBeCloseTo(0.0125, 8);
    expect(calcLiquidationPrice('long', 100, 10, 40)).toBeCloseTo(91.13924, 5);
    expect(calcLiquidationPrice('short', 100, 10, 40)).toBeCloseTo(108.64198, 5);

    // 40x on 40x-max asset
    expect(calcLiquidationPrice('long', 100, 40, 40)).toBeCloseTo(98.73418, 5);
    expect(calcLiquidationPrice('short', 100, 40, 40)).toBeCloseTo(101.23457, 5);

    // Synthetic 50x on 50x-max asset (l = 1 / 100 = 0.01)
    expect(calcLiquidationPrice('long', 100, 50, 50)).toBeCloseTo(98.9899, 4);
    expect(calcLiquidationPrice('short', 100, 50, 50)).toBeCloseTo(100.9901, 4);

    // Direct actual isolated collateral check
    const customCollateralLiq = calcIsolatedLiquidationPrice({
      side: 'long',
      entryPrice: 100,
      sizeCoins: 10,
      isolatedMargin: 200, // $20/coin collateral -> 5x effective on 40x-max
      maxLeverage: 40,
    });
    expect(customCollateralLiq).toBeCloseTo(80 / 0.9875, 5);
  });

  it('uses Hyperliquid Tier-0 fee defaults (4.5/1.5 bps) and caps builder fees at 10 bps (P2-01)', () => {
    expect(DEFAULT_EXCHANGE_TAKER_FEE_BPS).toBe(4.5);
    expect(DEFAULT_EXCHANGE_MAKER_FEE_BPS).toBe(1.5);

    const fees = calcFeeBreakdown(10_000, DEFAULT_EXCHANGE_TAKER_FEE_BPS, 25);
    expect(fees.exchangeFee).toBeCloseTo(4.5, 6);
    expect(fees.builderBps).toBe(10);
    expect(fees.builderFee).toBeCloseTo(10.0, 6);
    expect(fees.totalFee).toBeCloseTo(14.5, 6);
  });

  it('validates TP/SL brackets strictly against side and entry (P1-08)', () => {
    expect(validateBracketPrices('long', 100, 110, 95).valid).toBe(true);
    expect(validateBracketPrices('long', 100, null, 101).valid).toBe(false);
    expect(validateBracketPrices('long', 100, 99, null).valid).toBe(false);
    expect(validateBracketPrices('short', 100, 90, 105).valid).toBe(true);
    expect(validateBracketPrices('short', 100, 101, null).valid).toBe(false);
    expect(validateBracketPrices('short', 100, null, 99).valid).toBe(false);
  });

  it('unifies isolated close settlement so losses never debit free cash (P1-15)', () => {
    // $1,000 long @ 100 (10x -> $100 margin) gapped to 80 (-$200 PnL)
    const settled = settleIsolatedClose({
      side: 'long',
      closedSizeCoins: 10,
      entryPrice: 100,
      exitPrice: 80,
      marginReleased: 100,
      exchangeFeeBps: 4.5,
      builderFeeBps: 0,
    });
    expect(settled.realizedPnl).toBeCloseTo(-200, 6);
    expect(settled.returnedToCash).toBe(0);
  });

  it('derives accurate precision and quantization for low-priced DOGE and high-priced BTC (P2-02)', () => {
    // DOGE near 0.04669 and 0.15123 (szDecimals = 0)
    expect(getPricePrecision(0.04669, 0)).toBe(6);
    expect(getPriceTickSize(0.04669, 0)).toBeCloseTo(0.000001, 9);
    expect(getPricePrecision(0.15123, 0)).toBe(5);
    expect(getPriceTickSize(0.15123, 0)).toBeCloseTo(0.00001, 8);
    expect(quantizePrice(0.1512349, 0)).toBeCloseTo(0.15123, 6);
    expect(quantizeSize(123.789, 0)).toBe(123);

    // BTC near 50,000: display precision keeps 1 decimal (49,750.5),
    // while 5-sig-fig execution tick is integer 1 (49,805.4 -> 49,805) (P2-02)
    expect(getPricePrecision(49750.5, 5)).toBe(1);
    expect(getExecutionPricePrecision(49805.4, 5)).toBe(0);
    expect(getExecutionTickSize(49805.4, 5)).toBe(1);
    expect(quantizePrice(49805.4, 5)).toBe(49805);
    expect(quantizeSize(0.0502349, 5)).toBe(0.05023);

    // Integer-lot subtraction preserves exact lot count (8.3333 - 4 = 4.3333, never 4.3332) (P2-02)
    expect(subtractSizeCoins(8.3333, 4, 4)).toBe(4.3333);
    expect(addSizeCoins(4, 4.3333, 4)).toBe(8.3333);
  });

  it('uses unified marketability across crossing limit preview and 100% sizing (P2-05)', () => {
    expect(isLimitOrderMarketable('long', 100, 99.5, 100)).toBe(true);
    expect(isLimitOrderMarketable('long', 99.5, 99.5, 100)).toBe(false);
    expect(isLimitOrderMarketable('short', 99.5, 99.5, 100)).toBe(true);

    // 100% crossing buy limit @ 100 with 40x leverage and 0 builder fee MUST use 4.5 bps taker fee
    const solved = solveMaxAffordableOrder({
      availableEquity: 10_000,
      leverage: 40,
      executionPrice: 100,
      exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
      builderFeeBps: 0,
      szDecimals: 4,
    });
    const preview = calcOrderPreview({
      side: 'long',
      orderType: 'limit',
      sizeUsd: solved.notionalUsd,
      leverage: 40,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 100,
      executableBid: 99.9,
      executableAsk: 100,
      builderFeeBps: 0,
      availableEquity: 10_000,
    });
    expect(preview.isMarketableLimit).toBe(true);
    expect(preview.fees.exchangeBps).toBe(DEFAULT_EXCHANGE_TAKER_FEE_BPS);
    expect(preview.canAfford).toBe(true);
  });

  it('solves exact 100% affordable order at 40x/50x and allows low-cash risk reductions (P2-05)', () => {
    for (const lev of [10, 40, 50]) {
      const solved = solveMaxAffordableOrder({
        availableEquity: 10_000,
        leverage: lev,
        executionPrice: 50_000,
        exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
        builderFeeBps: 10,
        szDecimals: 5,
      });
      const preview = calcOrderPreview({
        side: 'long',
        orderType: 'market',
        sizeUsd: solved.notionalUsd,
        leverage: lev,
        maxLeverage: 50,
        szDecimals: 5,
        executionPrice: 50_000,
        builderFeeBps: 10,
        availableEquity: 10_000,
      });
      expect(solved.sizeCoins).toBeGreaterThan(0);
      expect(preview.canAfford).toBe(true);
    }

    // Risk-reducing order with $0 available cash is still allowed!
    const reducePreview = calcOrderPreview({
      side: 'short',
      orderType: 'market',
      sizeUsd: 500,
      leverage: 10,
      maxLeverage: 40,
      szDecimals: 4,
      executionPrice: 100,
      builderFeeBps: 0,
      availableEquity: 0,
      existingPosition: {
        side: 'long',
        sizeCoins: 10,
        entryPrice: 100,
        margin: 100,
        maxLeverage: 40,
      },
    });
    expect(reducePreview.isReducingOnly).toBe(true);
    expect(reducePreview.marginRequired).toBe(0);
    expect(reducePreview.canAfford).toBe(true);
  });

  it('guards all public math helpers against NaN, Infinity, and non-positive prices (P2-06)', () => {
    expect(calcInitialMargin(100, Number.NaN)).toBe(0);
    expect(calcInitialMargin(100, 0)).toBe(0);
    expect(calcLiquidationPrice('long', 100, Number.NaN, 40)).toBe(0);
    expect(calcLiquidationPrice('long', -50, 10, 40)).toBe(0);
    expect(calcUnrealizedPnl('long', 1, 100, -1)).toBe(0);
    expect(calcRealizedPnl('short', 1, 100, 0)).toBe(0);
    expect(calcRoePct(Number.NaN, 100)).toBe(0);
    expect(calcRoePct(50, -10)).toBe(0);
    expect(calcNotional(Number.POSITIVE_INFINITY, 100)).toBe(0);
    expect(clampLeverage(Number.NaN, 40)).toBe(1);
    expect(formatPrice(49750.5, 5)).toBe('49,750.5');
    expect(formatCompactUsd(1_840_000_000)).toBe('$1.84B');
    expect(formatUsd(-125.5, true)).toBe('-$125.50');
    expect(formatPct(4.25)).toBe('+4.25%');
  });
});
