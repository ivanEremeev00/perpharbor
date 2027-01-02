import type { InstrumentRules } from '../adapters/types';
import { clampBuilderFeeBps } from '../config/brand.config';

export type Side = 'long' | 'short';
export type OrderType = 'market' | 'limit';

/** Hyperliquid published Tier-0 perpetual taker fee in bps (0.045%) */
export const DEFAULT_EXCHANGE_TAKER_FEE_BPS = 4.5;
/** Hyperliquid published Tier-0 perpetual maker fee in bps (0.015%) */
export const DEFAULT_EXCHANGE_MAKER_FEE_BPS = 1.5;
/** Conservative fallback single-tier notional limit when an exchange margin table is unavailable */
export const DEFAULT_SINGLE_TIER_MAX_NOTIONAL_USD = 3_000_000;

export interface FeeBreakdown {
  exchangeFee: number;
  builderFee: number;
  totalFee: number;
  exchangeBps: number;
  builderBps: number;
  totalBps: number;
}

const MIN_NOTIONAL_SCALE = 1e8; // 8-decimal fixed scale: 1e8 === $1.00 exact

function toScaledNotional(notionalUsd: number): number {
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) return 0;
  return Math.round(notionalUsd * MIN_NOTIONAL_SCALE);
}

export function isAtLeastMinNotionalUsd(notionalUsd: number): boolean {
  return toScaledNotional(notionalUsd) >= MIN_NOTIONAL_SCALE;
}

export function instrumentOrderError(rules: InstrumentRules | undefined, size: number, price: number, maker = true): string | null {
  if (!rules) return null;
  if (maker && size < rules.minBase) return `Minimum base size is ${rules.minBase}`;
  if (maker && size * price + 1e-9 < rules.minQuote) return `Minimum order value is ${rules.minQuote} USDC`;
  if (size * price > rules.maxOrderQuote + 1e-9) return `Maximum order value is ${rules.maxOrderQuote} USDC`;
  return null;
}

export interface OrderPreviewInput {
  rules?: InstrumentRules;
  side: Side;
  orderType: OrderType;
  sizeUsd: number;
  leverage: number;
  maxLeverage?: number;
  szDecimals?: number;
  executionPrice: number;
  /** Executable quotes for unified limit marketability classification (P2-05) */
  executableBid?: number;
  executableAsk?: number;
  /** Reconciled opposite-side executable depth for multi-level Market preview & $1 min (P2) */
  executableLevels?: readonly { price: number; size: number }[];
  builderFeeBps: number;
  availableEquity: number;
  singleTierMaxNotionalUsd?: number | null;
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
  isMarketableLimit: boolean;
  isReducingOnly: boolean;
  exceedsSingleTierLimit: boolean;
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

function isFinitePositive(n: number | undefined | null): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isFiniteNonNegative(n: number | undefined | null): n is number {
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

function lotFactor(szDecimals = 4): number {
  const decimals = Number.isFinite(szDecimals) ? Math.min(Math.max(Math.floor(szDecimals), 0), 8) : 4;
  return Math.pow(10, decimals);
}

/**
 * Converts coin quantity into integer lots (truncating down to valid lot boundary) (P2-02).
 */
export function toLots(sizeCoins: number, szDecimals = 4): number {
  if (!isFinitePositive(sizeCoins)) return 0;
  const factor = lotFactor(szDecimals);
  return Math.floor(sizeCoins * factor + 1e-9);
}

/**
 * Converts integer lots back to exact decimal coin quantity (P2-02).
 */
export function fromLots(lots: number, szDecimals = 4): number {
  if (!Number.isFinite(lots) || lots <= 0) return 0;
  const factor = lotFactor(szDecimals);
  return Math.round(lots) / factor;
}

/**
 * Exact lot-preserving subtraction (e.g. 8.3333 - 4 = 4.3333 at szDecimals=4, never 4.3332) (P2-02).
 */
export function subtractSizeCoins(a: number, b: number, szDecimals = 4): number {
  if (!isFinitePositive(a)) return 0;
  if (!isFinitePositive(b)) return quantizeSize(a, szDecimals);
  const factor = lotFactor(szDecimals);
  const lotsA = Math.round(a * factor);
  const lotsB = Math.round(b * factor);
  return fromLots(Math.max(0, lotsA - lotsB), szDecimals);
}

/**
 * Exact lot-preserving addition (P2-02).
 */
export function addSizeCoins(a: number, b: number, szDecimals = 4): number {
  const factor = lotFactor(szDecimals);
  const lotsA = isFinitePositive(a) ? Math.round(a * factor) : 0;
  const lotsB = isFinitePositive(b) ? Math.round(b * factor) : 0;
  return fromLots(lotsA + lotsB, szDecimals);
}

/**
 * Quantizes coin size down to the instrument's `szDecimals` lot precision.
 */
export function quantizeSize(sizeCoins: number, szDecimals = 4): number {
  if (!isFinitePositive(sizeCoins)) return 0;
  return fromLots(toLots(sizeCoins, szDecimals), szDecimals);
}

/**
 * Hyperliquid execution tick precision (strictly <= 5 significant figures AND <= 6 - szDecimals) (P2-02).
 * Example: BTC @ 49,805 (szDecimals=5) -> magnitude 4 -> 4-4 = 0 decimals (integer tick 1).
 * Example: ETH @ 3,412.4 (szDecimals=4) -> magnitude 3 -> 4-3 = 1 decimal (tick 0.1).
 * Example: DOGE @ 0.14825 (szDecimals=0) -> magnitude -1 -> 5 decimals (tick 0.00001).
 * Example: DOGE @ 0.04669 (szDecimals=0) -> magnitude -2 -> 6 decimals (tick 0.000001).
 */
export function getExecutionPricePrecision(price: number, szDecimals?: number): number {
  if (!isFinitePositive(price)) return 2;
  const maxDecimals =
    szDecimals !== undefined && Number.isFinite(szDecimals)
      ? Math.max(0, 6 - Math.min(Math.max(Math.floor(szDecimals), 0), 6))
      : 6;

  const magnitude = Math.floor(Math.log10(price));
  const sigFigDecimals = Math.max(0, 4 - magnitude);
  return Math.min(sigFigDecimals, maxDecimals);
}

export function getExecutionTickSize(price: number, szDecimals?: number): number {
  if (!isFinitePositive(price)) return 0.01;
  return Math.pow(10, -getExecutionPricePrecision(price, szDecimals));
}

/**
 * Quantizes limit and trigger prices to a valid Hyperliquid 5-sig-fig execution tick (P2-02).
 */
export function quantizePrice(price: number, szDecimals?: number, priceDecimals?: number): number {
  if (!isFinitePositive(price)) return 0;
  const decimals = priceDecimals ?? getExecutionPricePrecision(price, szDecimals);
  const factor = Math.pow(10, decimals);
  return Math.round(price * factor) / factor;
}

/**
 * Display precision for mark/mid prices and chart axis (permits 0.5 mid display on >=1000 assets
 * when maxDecimals allows, while preserving full low-price precision on DOGE/ARB).
 */
export function getPricePrecision(price: number, szDecimals?: number): number {
  if (!isFinitePositive(price)) return 2;
  const maxDecimals =
    szDecimals !== undefined && Number.isFinite(szDecimals)
      ? Math.max(0, 6 - Math.min(Math.max(Math.floor(szDecimals), 0), 6))
      : 6;

  if (price >= 1_000) return Math.min(1, maxDecimals);
  return getExecutionPricePrecision(price, szDecimals);
}

export function getPriceTickSize(price: number, szDecimals?: number): number {
  if (!isFinitePositive(price)) return 0.01;
  const decimals = getPricePrecision(price, szDecimals);
  return Math.pow(10, -decimals);
}

/**
 * Single source of truth for whether a limit order immediately crosses the spread
 * (used identically by 100% sizing, OrderTicket preview, and paperStore execution) (P2-05).
 */
export function isLimitOrderMarketable(
  side: Side,
  limitPrice: number,
  executableBid?: number,
  executableAsk?: number,
): boolean {
  if (!isFinitePositive(limitPrice)) return false;
  if (side === 'long') {
    return isFinitePositive(executableAsk) && limitPrice >= executableAsk;
  }
  return isFinitePositive(executableBid) && limitPrice <= executableBid;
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
 *   liqPrice = (entryPrice - sideSign * (isolatedMargin / sizeCoins)) / (1 - l * sideSign)
 */
export function calcIsolatedLiquidationPrice(params: {
  maintenanceRate?: number;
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

  const l = params.maintenanceRate ?? calcMaintenanceMarginRate(maxLeverage);
  const sideSign = side === 'long' ? 1 : -1;
  const denom = 1 - l * sideSign;
  if (!isFinitePositive(denom)) return 0;

  const marginPerCoin = isolatedMargin / sizeCoins;
  const rawLiq = (entryPrice - sideSign * marginPerCoin) / denom;
  if (!Number.isFinite(rawLiq)) return 0;
  return Math.max(0, rawLiq);
}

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

export function validateBracketPrices(
  side: Side,
  effectiveEntry: number,
  tpPrice: number | null,
  slPrice: number | null,
): BracketValidationResult {
  if (!isFinitePositive(effectiveEntry)) {
    return { valid: false, error: 'Waiting for valid reference price' };
  }

  // A weighted decimal entry can land a few floating-point units either side
  // of the exact trigger. Equality must still fail the strict bracket check.
  const rounding = 4 * Number.EPSILON * effectiveEntry;
  if (tpPrice !== null) {
    if (!isFinitePositive(tpPrice)) {
      return { valid: false, error: 'Take Profit must be a positive price' };
    }
    if (side === 'long' && tpPrice - effectiveEntry <= rounding) {
      return { valid: false, error: 'Long Take Profit must be above entry price' };
    }
    if (side === 'short' && effectiveEntry - tpPrice <= rounding) {
      return { valid: false, error: 'Short Take Profit must be below entry price' };
    }
  }

  if (slPrice !== null) {
    if (!isFinitePositive(slPrice)) {
      return { valid: false, error: 'Stop Loss must be a positive price' };
    }
    if (side === 'long' && effectiveEntry - slPrice <= rounding) {
      return { valid: false, error: 'Long Stop Loss must be below entry price' };
    }
    if (side === 'short' && slPrice - effectiveEntry <= rounding) {
      return { valid: false, error: 'Short Stop Loss must be above entry price' };
    }
  }

  return { valid: true };
}

export function solveMaxAffordableOrder(params: {
  availableEquity: number;
  leverage: number;
  executionPrice: number;
  exchangeFeeBps: number;
  builderFeeBps: number;
  szDecimals: number;
  maxNotionalCapUsd?: number | null;
}): { sizeCoins: number; notionalUsd: number } {
  const {
    availableEquity,
    leverage,
    executionPrice,
    exchangeFeeBps,
    builderFeeBps,
    szDecimals,
    maxNotionalCapUsd,
  } = params;
  if (!isFinitePositive(availableEquity) || !isFinitePositive(leverage) || !isFinitePositive(executionPrice)) {
    return { sizeCoins: 0, notionalUsd: 0 };
  }

  const totalFeeRate =
    (Math.max(0, exchangeFeeBps) + clampBuilderFeeBps(builderFeeBps)) / 10_000;
  const costPerDollarNotional = 1 / leverage + totalFeeRate;
  if (!isFinitePositive(costPerDollarNotional)) {
    return { sizeCoins: 0, notionalUsd: 0 };
  }

  let rawMaxNotional = (availableEquity / costPerDollarNotional) * (1 - 1e-6);
  if (isFinitePositive(maxNotionalCapUsd)) {
    rawMaxNotional = Math.min(rawMaxNotional, maxNotionalCapUsd);
  }
  const rawCoins = rawMaxNotional / executionPrice;
  const sizeCoins = quantizeSize(rawCoins, szDecimals);
  const notionalUsd = sizeCoins * executionPrice;
  return { sizeCoins, notionalUsd };
}

/** Plan quantized fills from remaining depth, rounding each fill exactly as the ledger does. */
export function planMarketSweep(
  levels: readonly { price: number; size: number }[],
  requestedCoins: number,
  szDecimals: number,
) {
  const fills: { price: number; coins: number }[] = [];
  let remaining = requestedCoins;
  let notionalUsd = 0;
  let scaledNotional = 0;
  for (const { price, size } of levels) {
    if (remaining <= 0) break;
    if (!isFinitePositive(price) || !isFinitePositive(size)) continue;
    const coins = quantizeSize(Math.min(remaining, size), szDecimals);
    if (coins <= 0) continue;
    fills.push({ price, coins });
    remaining = subtractSizeCoins(remaining, coins, szDecimals);
    notionalUsd += price * coins;
    scaledNotional += toScaledNotional(price * coins);
  }
  return {
    fills, notionalUsd,
    sizeCoins: subtractSizeCoins(requestedCoins, remaining, szDecimals),
    meetsMinimum: scaledNotional >= MIN_NOTIONAL_SCALE,
  };
}

export function calcOrderPreview(input: OrderPreviewInput): OrderPreview {
  const maxLeverage = isFinitePositive(input.maxLeverage ?? 40) ? (input.maxLeverage ?? 40) : 40;
  const leverage = clampLeverage(input.leverage, maxLeverage);
  const szDecimals = input.szDecimals ?? 4;

  const rawExec = isFinitePositive(input.executionPrice) ? input.executionPrice : 0;
  const quantizedLimit = input.orderType === 'limit' ? quantizePrice(rawExec, szDecimals, input.rules?.priceDecimals) : rawExec;
  const isMarketableLimit =
    input.orderType === 'limit' &&
    isLimitOrderMarketable(input.side, quantizedLimit, input.executableBid, input.executableAsk);

  // Unified fee & reference price across preview, 100% solver, and execution (P2-05)
  const effectivePrice = isMarketableLimit
    ? (input.side === 'long' ? (input.executableAsk ?? quantizedLimit) : (input.executableBid ?? quantizedLimit))
    : quantizedLimit;

  const rawSizeUsd = isFinitePositive(input.sizeUsd) ? input.sizeUsd : 0;
  // For limit orders, requested coins derive from limitPrice just like placeLimitOrder
  const coinRefPrice = input.orderType === 'limit' ? quantizedLimit : effectivePrice;
  const requestedCoins = coinRefPrice > 0 ? quantizeSize(rawSizeUsd / coinRefPrice, szDecimals) : 0;

  const sweep = input.orderType === 'market' && input.executableLevels
    ? planMarketSweep(input.executableLevels, requestedCoins, szDecimals)
    : undefined;
  const sizeCoins = sweep?.sizeCoins ?? requestedCoins;
  const notionalUsd = sweep?.notionalUsd ?? sizeCoins * effectivePrice;
  const previewExecPrice = sweep && sizeCoins > 0 ? notionalUsd / sizeCoins : effectivePrice;
  const meetsMinNotional = (sweep?.meetsMinimum ?? isAtLeastMinNotionalUsd(notionalUsd)) &&
    !instrumentOrderError(input.rules, requestedCoins, coinRefPrice, input.orderType === 'limit' && !isMarketableLimit);

  const exchangeBps =
    input.orderType === 'limit' && !isMarketableLimit
      ? (input.rules?.makerFeeBps ?? DEFAULT_EXCHANGE_MAKER_FEE_BPS)
      : (input.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS);
  const fees = calcFeeBreakdown(notionalUsd, exchangeBps, input.builderFeeBps);
  const available = isFiniteNonNegative(input.availableEquity) ? input.availableEquity : 0;
  const existing = input.existingPosition ?? null;

  // Check single-tier notional cap (P1-07/P2)
  const tierCap =
    input.singleTierMaxNotionalUsd === null
      ? Infinity
      : isFinitePositive(input.singleTierMaxNotionalUsd)
        ? input.singleTierMaxNotionalUsd
        : DEFAULT_SINGLE_TIER_MAX_NOTIONAL_USD;

  const isImmediateExecution = input.orderType === 'market' || isMarketableLimit;

  if (isImmediateExecution && existing && existing.side !== input.side && sizeCoins > 0) {
    const closeCoins = Math.min(existing.sizeCoins, sizeCoins);
    const flipCoins = subtractSizeCoins(sizeCoins, closeCoins, szDecimals);
    const closeRatio = closeCoins / existing.sizeCoins;
    const releasedMargin = existing.margin * closeRatio;
    const settlement = settleIsolatedClose({
      side: existing.side,
      closedSizeCoins: closeCoins,
      entryPrice: existing.entryPrice,
      exitPrice: previewExecPrice,
      marginReleased: releasedMargin,
      exchangeFeeBps: exchangeBps,
      builderFeeBps: input.builderFeeBps,
    });

    if (flipCoins <= 0) {
      const remainingCoins = subtractSizeCoins(existing.sizeCoins, closeCoins, szDecimals);
      const remainingMargin = Math.max(0, existing.margin - releasedMargin);
      const estLiq =
        remainingCoins > 0
          ? calcIsolatedLiquidationPrice({
              maintenanceRate: input.rules?.maintenanceRate,
              side: existing.side,
              entryPrice: existing.entryPrice,
              sizeCoins: remainingCoins,
              isolatedMargin: remainingMargin,
              maxLeverage: existing.maxLeverage,
            })
          : 0;
      return {
        entryPrice: previewExecPrice,
        sizeCoins,
        notionalUsd,
        marginRequired: 0,
        estLiquidationPrice: estLiq,
        fees,
        totalCost: 0,
        isMarketableLimit,
        isReducingOnly: true,
        exceedsSingleTierLimit: false,
        canAfford: meetsMinNotional && previewExecPrice > 0,
      };
    }

    const flipNotional = flipCoins * previewExecPrice;
    const exceedsTier = flipNotional > tierCap + 1e-6;
    const flipMargin = calcInitialMargin(flipNotional, leverage);
    const flipFees = calcFeeBreakdown(flipNotional, exchangeBps, input.builderFeeBps);
    const postCloseCash = available + settlement.returnedToCash;
    const estLiq = calcIsolatedLiquidationPrice({
      maintenanceRate: input.rules?.maintenanceRate,
      side: input.side,
      entryPrice: previewExecPrice,
      sizeCoins: flipCoins,
      isolatedMargin: flipMargin,
      maxLeverage,
    });
    return {
      entryPrice: previewExecPrice,
      sizeCoins,
      notionalUsd,
      marginRequired: flipMargin,
      estLiquidationPrice: estLiq,
      fees,
      totalCost: flipMargin + flipFees.totalFee,
      isMarketableLimit,
      isReducingOnly: false,
      exceedsSingleTierLimit: exceedsTier,
      canAfford:
        !exceedsTier &&
        meetsMinNotional &&
        previewExecPrice > 0 &&
        flipMargin + flipFees.totalFee <= postCloseCash + 1e-6,
    };
  }

  const sameSideExistingNotional =
    existing && existing.side === input.side ? existing.sizeCoins * previewExecPrice : 0;
  const projectedNotional = sameSideExistingNotional + notionalUsd;
  const exceedsTier = projectedNotional > tierCap + 1e-6;

  const marginRequired = calcInitialMargin(notionalUsd, leverage);
  const totalCost = marginRequired + fees.totalFee;
  const estLiquidationPrice =
    sizeCoins > 0 && previewExecPrice > 0
      ? calcIsolatedLiquidationPrice({
          maintenanceRate: input.rules?.maintenanceRate,
          side: input.side,
          entryPrice: previewExecPrice,
          sizeCoins,
          isolatedMargin: marginRequired,
          maxLeverage,
        })
      : 0;

  return {
    entryPrice: previewExecPrice,
    sizeCoins,
    notionalUsd,
    marginRequired,
    estLiquidationPrice,
    fees,
    totalCost,
    isMarketableLimit,
    isReducingOnly: false,
    exceedsSingleTierLimit: exceedsTier,
    canAfford: !exceedsTier && meetsMinNotional && previewExecPrice > 0 && totalCost <= available + 1e-6,
  };
}

export function formatPrice(price: number, szDecimals?: number, priceDecimals?: number): string {
  if (!isFinitePositive(price)) return '—';
  const digits = priceDecimals ?? getPricePrecision(price, szDecimals);
  return price.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatSize(size: number, price = 100, szDecimals?: number): string {
  if (!Number.isFinite(size)) return '0';
  const digits =
    szDecimals !== undefined && Number.isFinite(szDecimals)
      ? Math.min(Math.max(Math.floor(szDecimals), 0), 8)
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
