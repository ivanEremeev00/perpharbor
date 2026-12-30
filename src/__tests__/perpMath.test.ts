import { describe, expect, it } from 'vitest';
import {
  calcFeeBreakdown,
  calcInitialMargin,
  calcLiquidationPrice,
  calcMaintenanceMarginRate,
  calcNotional,
  calcOrderPreview,
  calcRealizedPnl,
  calcRoePct,
  calcUnrealizedPnl,
  clampLeverage,
  formatCompactUsd,
  formatPct,
  formatPrice,
  formatUsd,
} from '../engine/perpMath';

describe('perpMath', () => {
  it('computes notional and initial margin accurately', () => {
    expect(calcNotional(0.5, 100_000)).toBe(50_000);
    expect(calcInitialMargin(50_000, 10)).toBe(5_000);
    expect(calcInitialMargin(1_000, 20)).toBe(50);
    expect(calcNotional(-1, 100)).toBe(0);
  });

  it('keeps maintenance margin strictly below initial margin for 1x..50x', () => {
    for (const lev of [1, 2, 5, 10, 20, 25, 50]) {
      const mmr = calcMaintenanceMarginRate(lev);
      const imr = 1 / lev;
      expect(mmr).toBeLessThan(imr);
      expect(mmr).toBeGreaterThanOrEqual(0.005);
    }
  });

  it('computes monotonic liquidation prices for long and short', () => {
    const entry = 100_000;
    const long5x = calcLiquidationPrice('long', entry, 5);
    const long20x = calcLiquidationPrice('long', entry, 20);
    const long50x = calcLiquidationPrice('long', entry, 50);

    expect(long5x).toBeLessThan(long20x);
    expect(long20x).toBeLessThan(long50x);
    expect(long50x).toBeLessThan(entry);

    const short5x = calcLiquidationPrice('short', entry, 5);
    const short20x = calcLiquidationPrice('short', entry, 20);
    const short50x = calcLiquidationPrice('short', entry, 50);

    expect(short5x).toBeGreaterThan(short20x);
    expect(short20x).toBeGreaterThan(short50x);
    expect(short50x).toBeGreaterThan(entry);
  });

  it('computes unrealized PnL, realized PnL, and ROE%', () => {
    const longPnl = calcUnrealizedPnl('long', 0.1, 90_000, 95_000);
    expect(longPnl).toBeCloseTo(500, 6);
    expect(calcRoePct(longPnl, 900)).toBeCloseTo((500 / 900) * 100, 4);

    const shortPnl = calcRealizedPnl('short', 2, 3_500, 3_200);
    expect(shortPnl).toBeCloseTo(600, 6);

    const shortLoss = calcUnrealizedPnl('short', 2, 3_500, 3_700);
    expect(shortLoss).toBeCloseTo(-400, 6);
  });

  it('computes exchange + builder fee breakdown in bps', () => {
    const fees = calcFeeBreakdown(10_000, 3.5, 3);
    expect(fees.exchangeFee).toBeCloseTo(3.5, 6);
    expect(fees.builderFee).toBeCloseTo(3.0, 6);
    expect(fees.totalFee).toBeCloseTo(6.5, 6);
    expect(fees.totalBps).toBeCloseTo(6.5, 6);
  });

  it('computes full order preview and affordability', () => {
    const preview = calcOrderPreview({
      side: 'long',
      orderType: 'market',
      sizeUsd: 10_000,
      leverage: 10,
      executionPrice: 100_000,
      builderFeeBps: 3,
      availableEquity: 10_000,
    });
    expect(preview.sizeCoins).toBeCloseTo(0.1, 6);
    expect(preview.marginRequired).toBeCloseTo(1_000, 6);
    expect(preview.fees.builderFee).toBeCloseTo(3.0, 6);
    expect(preview.canAfford).toBe(true);

    const tooLarge = calcOrderPreview({
      side: 'long',
      orderType: 'market',
      sizeUsd: 200_000,
      leverage: 10,
      executionPrice: 100_000,
      builderFeeBps: 3,
      availableEquity: 10_000,
    });
    expect(tooLarge.canAfford).toBe(false);
  });

  it('clamps leverage and formats values cleanly', () => {
    expect(clampLeverage(0)).toBe(1);
    expect(clampLeverage(120, 50)).toBe(50);
    expect(formatPrice(94280.5)).toBe('94,280.5');
    expect(formatCompactUsd(1_840_000_000)).toBe('$1.84B');
    expect(formatUsd(-125.5, true)).toBe('-$125.50');
    expect(formatUsd(125.5, true)).toBe('+$125.50');
    expect(formatPct(4.25)).toBe('+4.25%');
  });
});
