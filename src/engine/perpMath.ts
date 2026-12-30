export type Side = 'long' | 'short';
export type OrderType = 'market' | 'limit';

/** Hyperliquid default perp taker fee in bps (0.035%) */
export const DEFAULT_EXCHANGE_TAKER_FEE_BPS = 3.5;
/** Hyperliquid default perp maker fee in bps (0.01%) */
export const DEFAULT_EXCHANGE_MAKER_FEE_BPS = 1.0;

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
  executionPrice: number;
  builderFeeBps: number;
  availableEquity: number;
}

export interface OrderPreview {
  entryPrice: number;
  sizeCoins: number;
  notionalUsd: number;
  marginRequired: number;
  estLiquidationPrice: number;
  fees: FeeBreakdown;
  totalCost: number;
  canAfford: boolean;
}

export function clampLeverage(leverage: number, maxLeverage = 50): number {
  if (!Number.isFinite(leverage)) return 1;
  return Math.min(Math.max(Math.round(leverage), 1), maxLeverage);
}

/**
 * Maintenance margin rate is strictly below initial margin rate (1 / leverage)
 * for all leverage in [1, 50]:
 * - 1x..20x: min(2.5%, 0.5 / leverage) -> 2.5%
 * - 25x: 2.0%
 * - 50x: 1.0% (floor 0.5%)
 */
export function calcMaintenanceMarginRate(leverage: number): number {
  const lev = Math.max(1, leverage);
  return Math.max(0.005, Math.min(0.025, 0.5 / lev));
}

export function calcNotional(sizeCoins: number, price: number): number {
  if (!Number.isFinite(sizeCoins) || !Number.isFinite(price) || sizeCoins <= 0 || price <= 0) {
    return 0;
  }
  return sizeCoins * price;
}

export function calcInitialMargin(notionalUsd: number, leverage: number): number {
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) return 0;
  const lev = Math.max(1, leverage);
  return notionalUsd / lev;
}

export function calcLiquidationPrice(
  side: Side,
  entryPrice: number,
  leverage: number,
  mmr?: number,
): number {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) return 0;
  const lev = Math.max(1, leverage);
  const maintRate = mmr ?? calcMaintenanceMarginRate(lev);
  const imr = 1 / lev;
  const buffer = Math.max(0.001, imr - maintRate);

  if (side === 'long') {
    return Math.max(0, entryPrice * (1 - buffer));
  }
  return entryPrice * (1 + buffer);
}

export function calcUnrealizedPnl(
  side: Side,
  sizeCoins: number,
  entryPrice: number,
  markPrice: number,
): number {
  if (
    !Number.isFinite(sizeCoins) ||
    !Number.isFinite(entryPrice) ||
    !Number.isFinite(markPrice) ||
    sizeCoins <= 0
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
  if (!Number.isFinite(unrealizedPnl) || !Number.isFinite(margin) || margin <= 0) {
    return 0;
  }
  return (unrealizedPnl / margin) * 100;
}

export function calcFeeBreakdown(
  notionalUsd: number,
  exchangeFeeBps: number,
  builderFeeBps: number,
): FeeBreakdown {
  const safeNotional = Math.max(0, Number.isFinite(notionalUsd) ? notionalUsd : 0);
  const safeExchangeBps = Math.max(0, Number.isFinite(exchangeFeeBps) ? exchangeFeeBps : 0);
  const safeBuilderBps = Math.max(0, Number.isFinite(builderFeeBps) ? builderFeeBps : 0);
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

export function calcOrderPreview(input: OrderPreviewInput): OrderPreview {
  const leverage = clampLeverage(input.leverage);
  const entryPrice = Math.max(0, input.executionPrice);
  const notionalUsd = Math.max(0, input.sizeUsd);
  const sizeCoins = entryPrice > 0 ? notionalUsd / entryPrice : 0;
  const marginRequired = calcInitialMargin(notionalUsd, leverage);
  const estLiquidationPrice = calcLiquidationPrice(input.side, entryPrice, leverage);
  const exchangeBps =
    input.orderType === 'limit' ? DEFAULT_EXCHANGE_MAKER_FEE_BPS : DEFAULT_EXCHANGE_TAKER_FEE_BPS;
  const fees = calcFeeBreakdown(notionalUsd, exchangeBps, input.builderFeeBps);
  const totalCost = marginRequired + fees.totalFee;

  return {
    entryPrice,
    sizeCoins,
    notionalUsd,
    marginRequired,
    estLiquidationPrice,
    fees,
    totalCost,
    canAfford: notionalUsd > 0 && entryPrice > 0 && totalCost <= input.availableEquity + 1e-6,
  };
}

export function getPricePrecision(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 2;
  if (price >= 10_000) return 1;
  if (price >= 100) return 2;
  if (price >= 1) return 4;
  return 5;
}

export function formatPrice(price: number): string {
  if (!Number.isFinite(price) || price === 0) return '—';
  const digits = getPricePrecision(price);
  return price.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatSize(size: number, price = 100): string {
  if (!Number.isFinite(size)) return '0';
  const digits = price >= 10_000 ? 4 : price >= 100 ? 3 : price >= 1 ? 2 : 1;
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
