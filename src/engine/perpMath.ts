import { clampBuilderFeeBps } from '../config/brand.config';

export type Side = 'long' | 'short';
export type OrderType = 'market' | 'limit';

/** Hyperliquid published Tier-0 perpetual taker fee in bps (0.045%) */
export const DEFAULT_EXCHANGE_TAKER_FEE_BPS = 4.5;
/** Hyperliquid published Tier-0 perpetual maker fee in bps (0.015%) */
export const DEFAULT_EXCHANGE_MAKER_FEE_BPS = 1.5;

export interface FeeBreakdown {
  exchangeFee: number;
  builderFee: number;
  totalFee: number;
  exchangeBps: number;
  builderBps: number;
  totalBps: number;
}

export interface OrderPreviewInput {
  side: Side;
  orderType: OrderType;
  sizeUsd: number;
  leverage: number;
  maxLeverage?: number;
  szDecimals?: number;
  executionPrice: number;
  builderFeeBps: number;
  availableEquity: number;
  existingPosition?: {
    side: Side;
    sizeCoins: number;
    entryPrice: number;
    margin: number;
    maxLeverage: number;
  } | null;
}

export interface OrderPreview {
  entryPrice: number;
  sizeCoins: number;
  notionalUsd: number;
  marginRequired: number;
  estLiquidationPrice: number;
  fees: FeeBreakdown;
  totalCost: number;
  isReducingOnly: boolean;
  canAfford: boolean;
}

export interface BracketValidationResult {
  valid: boolean;
  error?: string;
}

export interface IsolatedCloseSettlement {
  realizedPnl: number;
  exitFee: number;
  returnedToCash: number;
}

function isFinitePositive(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isFiniteNonNegative(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

export function clampLeverage(leverage: number, maxLeverage = 50): number {
  const safeMax = isFinitePositive(maxLeverage) ? Math.min(Math.floor(maxLeverage), 50) : 50;
  if (!Number.isFinite(leverage)) return 1;
  return Math.min(Math.max(Math.round(leverage), 1), Math.max(1, safeMax));
}

/**
 * Hyperliquid single-tier maintenance margin rate:
 *   l = 1 / (2 * maxLeverage)
 * Uses the instrument's maximum leverage tier (e.g. 40x -> 1.25%, 50x -> 1.00%),
 * NOT the user's selected leverage.
 */
export function calcMaintenanceMarginRate(maxLeverage: number): number {
  if (!isFinitePositive(maxLeverage)) return 0;
  return 1 / (2 * maxLeverage);
}

/**
 * Quantizes coin size down to the instrument's `szDecimals` lot precision.
 */
export function quantizeSize(sizeCoins: number, szDecimals = 4): number {
  if (!isFinitePositive(sizeCoins)) return 0;
  const decimals = Number.isFinite(szDecimals) ? Math.min(Math.max(Math.floor(szDecimals), 0), 8) : 4;
  const factor = Math.pow(10, decimals);
  return Math.floor(sizeCoins * factor + 1e-12) / factor;
}

/**
 * Derives Hyperliquid-aligned display/tick decimals (up to 5 significant figures
 * and capped at `6 - szDecimals` decimal places for perps).
 */
export function getPricePrecision(price: number, szDecimals?: number): number {
  if (!isFinitePositive(price)) return 2;
  const maxDecimals =
    szDecimals !== undefined && Number.isFinite(szDecimals)
      ? Math.max(0, 6 - Math.min(Math.max(Math.floor(szDecimals), 0), 6))
      : 6;

  if (price >= 1_000) return Math.min(1, maxDecimals);
  const magnitude = Math.floor(Math.log10(price));
  const sigFigDecimals = Math.max(0, 4 - magnitude);
  return Math.min(sigFigDecimals, maxDecimals);
}

export function getPriceTickSize(price: number, szDecimals?: number): number {
  if (!isFinitePositive(price)) return 0.01;
  const decimals = getPricePrecision(price, szDecimals);
  return Math.pow(10, -decimals);
}

export function quantizePrice(price: number, szDecimals?: number): number {
  if (!isFinitePositive(price)) return 0;
  const decimals = getPricePrecision(price, szDecimals);
  const factor = Math.pow(10, decimals);
  return Math.round(price * factor) / factor;
}

export function calcNotional(sizeCoins: number, price: number): number {
  if (!isFinitePositive(sizeCoins) || !isFinitePositive(price)) {
    return 0;
  }
  return sizeCoins * price;
}

export function calcInitialMargin(notionalUsd: number, leverage: number): number {
  if (!isFinitePositive(notionalUsd) || !isFinitePositive(leverage)) return 0;
  return notionalUsd / leverage;
}

/**
 * Hyperliquid documented single-tier isolated liquidation price formula:
 *
 *   l = 1 / (2 * maxLeverage)
 *   sideSign = +1 (long) | -1 (short)
 *   marginAvailable = isolatedMargin - entryPrice * sizeCoins * l
 *   liqPrice = entryPrice - sideSign * (marginAvailable / sizeCoins) / (1 - l * sideSign)
 *            = (entryPrice - sideSign * (isolatedMargin / sizeCoins)) / (1 - l * sideSign)
 *
 * Example (entry 100, 10x isolated, 40x-max asset -> l = 0.0125):
 *   Long:  (100 - 10) / (1 - 0.0125) = 90 / 0.9875 = 91.1392405...
 *   Short: (100 + 10) / (1 + 0.0125) = 110 / 1.0125 = 108.6419753...
 */
export function calcIsolatedLiquidationPrice(params: {
  side: Side;
  entryPrice: number;
  sizeCoins: number;
  isolatedMargin: number;
  maxLeverage: number;
}): number {
  const { side, entryPrice, sizeCoins, isolatedMargin, maxLeverage } = params;
  if (
    !isFinitePositive(entryPrice) ||
    !isFinitePositive(sizeCoins) ||
    !isFiniteNonNegative(isolatedMargin) ||
    !isFinitePositive(maxLeverage)
  ) {
    return 0;
  }

  const l = calcMaintenanceMarginRate(maxLeverage);
  const sideSign = side === 'long' ? 1 : -1;
  const denom = 1 - l * sideSign;
  if (!isFinitePositive(denom)) return 0;

  const marginPerCoin = isolatedMargin / sizeCoins;
  const rawLiq = (entryPrice - sideSign * marginPerCoin) / denom;
  if (!Number.isFinite(rawLiq)) return 0;
  return Math.max(0, rawLiq);
}

/**
 * Convenience wrapper for fresh position liquidation estimate from leverage + asset maxLeverage.
 */
export function calcLiquidationPrice(
  side: Side,
  entryPrice: number,
  leverage: number,
  maxLeverage = 40,
): number {
  if (
    !isFinitePositive(entryPrice) ||
    !isFinitePositive(leverage) ||
    !isFinitePositive(maxLeverage)
  ) {
    return 0;
  }
  const effectiveLev = Math.min(leverage, maxLeverage);
  const isolatedMarginPerCoin = entryPrice / effectiveLev;
  return calcIsolatedLiquidationPrice({
    side,
    entryPrice,
    sizeCoins: 1,
    isolatedMargin: isolatedMarginPerCoin,
    maxLeverage,
  });
}

export function calcUnrealizedPnl(
  side: Side,
  sizeCoins: number,
  entryPrice: number,
  markPrice: number,
): number {
  if (
    !isFinitePositive(sizeCoins) ||
    !isFinitePositive(entryPrice) ||
    !isFinitePositive(markPrice)
  ) {
    return 0;
  }
  const delta = side === 'long' ? markPrice - entryPrice : entryPrice - markPrice;
  return delta * sizeCoins;
}

export function calcRealizedPnl(
  side: Side,
  closedSizeCoins: number,
  entryPrice: number,
  exitPrice: number,
): number {
  return calcUnrealizedPnl(side, closedSizeCoins, entryPrice, exitPrice);
}

export function calcRoePct(unrealizedPnl: number, margin: number): number {
  if (!Number.isFinite(unrealizedPnl) || !isFinitePositive(margin)) {
    return 0;
  }
  return (unrealizedPnl / margin) * 100;
}

export function calcFeeBreakdown(
  notionalUsd: number,
  exchangeFeeBps: number,
  builderFeeBps: number,
): FeeBreakdown {
  const safeNotional = isFinitePositive(notionalUsd) ? notionalUsd : 0;
  const safeExchangeBps = isFiniteNonNegative(exchangeFeeBps) ? exchangeFeeBps : 0;
  const safeBuilderBps = clampBuilderFeeBps(builderFeeBps);
  const exchangeFee = (safeNotional * safeExchangeBps) / 10_000;
  const builderFee = (safeNotional * safeBuilderBps) / 10_000;
  return {
    exchangeFee,
    builderFee,
    totalFee: exchangeFee + builderFee,
    exchangeBps: safeExchangeBps,
    builderBps: safeBuilderBps,
    totalBps: safeExchangeBps + safeBuilderBps,
  };
}

/**
 * Unified isolated settlement rule shared by manual close, partial reduce,
 * opposite-side flip, reverse, TP, SL, and liquidation:
 *
 * Under isolated margin, losses + exit fees on the closed slice are bounded
 * by that slice's isolated collateral (`marginReleased`), so closing a gapped
 * isolated position can never debit unrelated free cash.
 */
export function settleIsolatedClose(params: {
  side: Side;
  closedSizeCoins: number;
  entryPrice: number;
  exitPrice: number;
  marginReleased: number;
  exchangeFeeBps: number;
  builderFeeBps: number;
}): IsolatedCloseSettlement {
  const { side, closedSizeCoins, entryPrice, exitPrice, marginReleased, exchangeFeeBps, builderFeeBps } =
    params;
  const realizedPnl = calcRealizedPnl(side, closedSizeCoins, entryPrice, exitPrice);
  const notional = calcNotional(closedSizeCoins, exitPrice);
  const fees = calcFeeBreakdown(notional, exchangeFeeBps, builderFeeBps);
  const safeMargin = isFiniteNonNegative(marginReleased) ? marginReleased : 0;
  const returnedToCash = Math.max(0, safeMargin + realizedPnl - fees.totalFee);
  return {
    realizedPnl,
    exitFee: fees.totalFee,
    returnedToCash,
  };
}

/**
 * Validates TP/SL bracket prices strictly against position direction & effective entry.
 */
export function validateBracketPrices(
  side: Side,
  effectiveEntry: number,
  tpPrice: number | null,
  slPrice: number | null,
): BracketValidationResult {
  if (!isFinitePositive(effectiveEntry)) {
    return { valid: false, error: 'Waiting for valid reference price' };
  }

  if (tpPrice !== null) {
    if (!isFinitePositive(tpPrice)) {
      return { valid: false, error: 'Take Profit must be a positive price' };
    }
    if (side === 'long' && tpPrice <= effectiveEntry) {
      return { valid: false, error: 'Long Take Profit must be above entry price' };
    }
    if (side === 'short' && tpPrice >= effectiveEntry) {
      return { valid: false, error: 'Short Take Profit must be below entry price' };
    }
  }

  if (slPrice !== null) {
    if (!isFinitePositive(slPrice)) {
      return { valid: false, error: 'Stop Loss must be a positive price' };
    }
    if (side === 'long' && slPrice >= effectiveEntry) {
      return { valid: false, error: 'Long Stop Loss must be below entry price' };
    }
    if (side === 'short' && slPrice <= effectiveEntry) {
      return { valid: false, error: 'Short Stop Loss must be above entry price' };
    }
  }

  return { valid: true };
}

/**
 * Exact solver for maximum affordable order size (in USD and coins) given
 * available equity, leverage, fee bps, and instrument `szDecimals`.
 * Guarantees clicking 100% produces an order that passes preflight even at 40x/50x.
 */
export function solveMaxAffordableOrder(params: {
  availableEquity: number;
  leverage: number;
  executionPrice: number;
  exchangeFeeBps: number;
  builderFeeBps: number;
  szDecimals: number;
}): { sizeCoins: number; notionalUsd: number } {
  const { availableEquity, leverage, executionPrice, exchangeFeeBps, builderFeeBps, szDecimals } = params;
  if (!isFinitePositive(availableEquity) || !isFinitePositive(leverage) || !isFinitePositive(executionPrice)) {
    return { sizeCoins: 0, notionalUsd: 0 };
  }

  const totalFeeRate =
    (Math.max(0, exchangeFeeBps) + clampBuilderFeeBps(builderFeeBps)) / 10_000;
  const costPerDollarNotional = 1 / leverage + totalFeeRate;
  if (!isFinitePositive(costPerDollarNotional)) {
    return { sizeCoins: 0, notionalUsd: 0 };
  }

  // Slight epsilon safety margin (1e-6) against IEEE-754 rounding
  const rawMaxNotional = (availableEquity / costPerDollarNotional) * (1 - 1e-6);
  const rawCoins = rawMaxNotional / executionPrice;
  const sizeCoins = quantizeSize(rawCoins, szDecimals);
  const notionalUsd = sizeCoins * executionPrice;
  return { sizeCoins, notionalUsd };
}

export function calcOrderPreview(input: OrderPreviewInput): OrderPreview {
  const maxLeverage = isFinitePositive(input.maxLeverage ?? 40) ? (input.maxLeverage ?? 40) : 40;
  const leverage = clampLeverage(input.leverage, maxLeverage);
  const szDecimals = input.szDecimals ?? 4;
  const entryPrice = isFinitePositive(input.executionPrice) ? input.executionPrice : 0;
  const rawSizeUsd = isFinitePositive(input.sizeUsd) ? input.sizeUsd : 0;
  const sizeCoins = entryPrice > 0 ? quantizeSize(rawSizeUsd / entryPrice, szDecimals) : 0;
  const notionalUsd = sizeCoins * entryPrice;

  const exchangeBps =
    input.orderType === 'limit' ? DEFAULT_EXCHANGE_MAKER_FEE_BPS : DEFAULT_EXCHANGE_TAKER_FEE_BPS;
  const fees = calcFeeBreakdown(notionalUsd, exchangeBps, input.builderFeeBps);
  const available = isFiniteNonNegative(input.availableEquity) ? input.availableEquity : 0;

  const existing = input.existingPosition ?? null;

  // Position-aware preflight for market orders (and resting limits always reserve full margin)
  if (input.orderType === 'market' && existing && existing.side !== input.side && sizeCoins > 0) {
    const closeCoins = Math.min(existing.sizeCoins, sizeCoins);
    const flipCoins = Math.max(0, sizeCoins - closeCoins);
    const closeRatio = closeCoins / existing.sizeCoins;
    const releasedMargin = existing.margin * closeRatio;
    const settlement = settleIsolatedClose({
      side: existing.side,
      closedSizeCoins: closeCoins,
      entryPrice: existing.entryPrice,
      exitPrice: entryPrice,
      marginReleased: releasedMargin,
      exchangeFeeBps: exchangeBps,
      builderFeeBps: input.builderFeeBps,
    });

    if (flipCoins <= 1e-12) {
      // Pure risk-reducing order: requires zero fresh free cash!
      const remainingCoins = Math.max(0, existing.sizeCoins - closeCoins);
      const remainingMargin = Math.max(0, existing.margin - releasedMargin);
      const estLiq =
        remainingCoins > 1e-12
          ? calcIsolatedLiquidationPrice({
              side: existing.side,
              entryPrice: existing.entryPrice,
              sizeCoins: remainingCoins,
              isolatedMargin: remainingMargin,
              maxLeverage: existing.maxLeverage,
            })
          : 0;
      return {
        entryPrice,
        sizeCoins,
        notionalUsd,
        marginRequired: 0,
        estLiquidationPrice: estLiq,
        fees,
        totalCost: 0,
        isReducingOnly: true,
        canAfford: notionalUsd >= 1 && entryPrice > 0,
      };
    }

    // Flipping into opposite side: check post-close cash against flip leg
    const flipNotional = flipCoins * entryPrice;
    const flipMargin = calcInitialMargin(flipNotional, leverage);
    const flipFees = calcFeeBreakdown(flipNotional, exchangeBps, input.builderFeeBps);
    const postCloseCash = available + settlement.returnedToCash;
    const estLiq = calcIsolatedLiquidationPrice({
      side: input.side,
      entryPrice,
      sizeCoins: flipCoins,
      isolatedMargin: flipMargin,
      maxLeverage,
    });
    return {
      entryPrice,
      sizeCoins,
      notionalUsd,
      marginRequired: flipMargin,
      estLiquidationPrice: estLiq,
      fees,
      totalCost: flipMargin + flipFees.totalFee,
      isReducingOnly: false,
      canAfford:
        notionalUsd >= 1 &&
        entryPrice > 0 &&
        flipMargin + flipFees.totalFee <= postCloseCash + 1e-6,
    };
  }

  const marginRequired = calcInitialMargin(notionalUsd, leverage);
  const totalCost = marginRequired + fees.totalFee;
  const estLiquidationPrice =
    sizeCoins > 0 && entryPrice > 0
      ? calcIsolatedLiquidationPrice({
          side: input.side,
          entryPrice,
          sizeCoins,
          isolatedMargin: marginRequired,
          maxLeverage,
        })
      : 0;

  return {
    entryPrice,
    sizeCoins,
    notionalUsd,
    marginRequired,
    estLiquidationPrice,
    fees,
    totalCost,
    isReducingOnly: false,
    canAfford: notionalUsd >= 1 && entryPrice > 0 && totalCost <= available + 1e-6,
  };
}

export function formatPrice(price: number, szDecimals?: number): string {
  if (!isFinitePositive(price)) return '—';
  const digits = getPricePrecision(price, szDecimals);
  return price.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatSize(size: number, price = 100, szDecimals?: number): string {
  if (!Number.isFinite(size)) return '0';
  const digits =
    szDecimals !== undefined && Number.isFinite(szDecimals)
      ? Math.min(Math.max(Math.floor(szDecimals), 0), 6)
      : price >= 10_000
        ? 4
        : price >= 100
          ? 3
          : price >= 1
            ? 2
            : 1;
  return size.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatUsd(value: number, signed = false): string {
  if (!Number.isFinite(value)) return '$0.00';
  const sign = signed ? (value > 0 ? '+' : value < 0 ? '-' : '') : value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '$0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

export function formatPct(pct: number, signed = true, decimals = 2): string {
  if (!Number.isFinite(pct)) return '0.00%';
  const prefix = signed && pct > 0 ? '+' : '';
  return `${prefix}${pct.toFixed(decimals)}%`;
}

export function formatFundingRate(hourlyDecimal: number): string {
  if (!Number.isFinite(hourlyDecimal)) return '0.0000%';
  const pct = hourlyDecimal * 100;
  const prefix = pct > 0 ? '+' : '';
  return `${prefix}${pct.toFixed(4)}%`;
}
