import { create } from 'zustand';
import type { FeedMode } from '../adapters/types';
import { clampBuilderFeeBps } from '../config/brand.config';
import {
  calcFeeBreakdown,
  calcInitialMargin,
  calcIsolatedLiquidationPrice,
  clampLeverage,
  DEFAULT_EXCHANGE_MAKER_FEE_BPS,
  DEFAULT_EXCHANGE_TAKER_FEE_BPS,
  quantizePrice,
  quantizeSize,
  settleIsolatedClose,
  validateBracketPrices,
  type OrderType,
  type Side,
} from './perpMath';

export const STARTING_PAPER_EQUITY = 10_000;
export const PAPER_STORAGE_KEY = 'perpharbor.paper.v2';
const PAPER_SCHEMA_VERSION = 2;

export interface PaperPosition {
  coin: string;
  side: Side;
  sizeCoins: number;
  entryPrice: number;
  leverage: number;
  maxLeverage: number;
  szDecimals: number;
  margin: number;
  liqPrice: number;
  tpPrice: number | null;
  slPrice: number | null;
  openedAt: number;
}

export interface PaperLimitOrder {
  id: string;
  seq: number;
  coin: string;
  side: Side;
  limitPrice: number;
  sizeUsd: number;
  sizeCoins: number;
  leverage: number;
  maxLeverage: number;
  szDecimals: number;
  /** Disclosed fee schedule snapshotted at order placement (P2-08) */
  exchangeMakerFeeBps: number;
  builderFeeBps: number;
  reservedMargin: number;
  reservedFee: number;
  tpPrice: number | null;
  slPrice: number | null;
  createdAt: number;
}

export type FillAction =
  | 'open'
  | 'add'
  | 'reduce'
  | 'close'
  | 'reverse'
  | 'tp'
  | 'sl'
  | 'liquidation';

export interface PaperFill {
  id: string;
  coin: string;
  side: Side;
  action: FillAction;
  orderType: OrderType;
  price: number;
  sizeCoins: number;
  notionalUsd: number;
  feeUsd: number;
  builderFeeUsd: number;
  realizedPnl: number;
  timestamp: number;
}

export interface PaperAccountLedger {
  cashBalance: number;
  positions: Record<string, PaperPosition>;
  openOrders: PaperLimitOrder[];
  tradeHistory: PaperFill[];
  orderSeq: number;
}

export interface BookLiquidityLevel {
  price: number;
  size: number;
}

export interface PlaceMarketOrderInput {
  coin: string;
  side: Side;
  sizeUsd: number;
  leverage: number;
  maxLeverage?: number;
  szDecimals?: number;
  executionPrice: number;
  builderFeeBps: number;
  tpPrice?: number | null;
  slPrice?: number | null;
  feed?: FeedMode;
}

export interface PlaceLimitOrderInput {
  coin: string;
  side: Side;
  limitPrice: number;
  sizeUsd: number;
  leverage: number;
  maxLeverage?: number;
  szDecimals?: number;
  builderFeeBps: number;
  tpPrice?: number | null;
  slPrice?: number | null;
  /** Current executable opposite-side quote for marketable limit detection (P1-14) */
  executableBid?: number;
  executableAsk?: number;
  /** Optional L2 depth levels on the opposite side for realistic marketable-limit sweeps */
  oppositeBookLevels?: readonly BookLiquidityLevel[];
  feed?: FeedMode;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  message?: string;
}

export interface PendingLimitSelection {
  coin: string;
  price: number;
  nonce: number;
}

interface PersistedPaperEnvelope {
  version: number;
  accounts: Record<FeedMode, PaperAccountLedger>;
}

const VALID_SIDES = new Set<string>(['long', 'short']);
const VALID_ORDER_TYPES = new Set<string>(['market', 'limit']);
const VALID_ACTIONS = new Set<string>([
  'open',
  'add',
  'reduce',
  'close',
  'reverse',
  'tp',
  'sl',
  'liquidation',
]);

function makeEmptyLedger(): PaperAccountLedger {
  return {
    cashBalance: STARTING_PAPER_EQUITY,
    positions: {},
    openOrders: [],
    tradeHistory: [],
    orderSeq: 0,
  };
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function isFinitePositive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isFiniteNonNegative(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function sanitizeNullablePrice(v: unknown): number | null {
  return isFinitePositive(v) ? v : null;
}

function validatePosition(key: string, raw: unknown): PaperPosition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.coin !== 'string' || !r.coin.trim() || r.coin !== key) return null;
  if (typeof r.side !== 'string' || !VALID_SIDES.has(r.side)) return null;
  if (
    !isFinitePositive(r.sizeCoins) ||
    !isFinitePositive(r.entryPrice) ||
    !isFinitePositive(r.leverage) ||
    !isFinitePositive(r.margin)
  ) {
    return null;
  }

  const maxLeverage = isFinitePositive(r.maxLeverage) ? Math.min(r.maxLeverage, 50) : 40;
  const szDecimals = isFiniteNonNegative(r.szDecimals) ? Math.min(Math.floor(r.szDecimals), 8) : 4;
  const side = r.side as Side;
  const liqPrice = calcIsolatedLiquidationPrice({
    side,
    entryPrice: r.entryPrice,
    sizeCoins: r.sizeCoins,
    isolatedMargin: r.margin,
    maxLeverage,
  });

  const rawTp = sanitizeNullablePrice(r.tpPrice);
  const rawSl = sanitizeNullablePrice(r.slPrice);
  const tpValid = rawTp !== null && validateBracketPrices(side, r.entryPrice, rawTp, null).valid;
  const slValid = rawSl !== null && validateBracketPrices(side, r.entryPrice, null, rawSl).valid;

  return {
    coin: r.coin,
    side,
    sizeCoins: r.sizeCoins,
    entryPrice: r.entryPrice,
    leverage: r.leverage,
    maxLeverage,
    szDecimals,
    margin: r.margin,
    liqPrice,
    tpPrice: tpValid ? rawTp : null,
    slPrice: slValid ? rawSl : null,
    openedAt: isFinitePositive(r.openedAt) ? r.openedAt : Date.now(),
  };
}

function validateOrder(raw: unknown, fallbackSeq: number): PaperLimitOrder | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  if (typeof r.coin !== 'string' || !r.coin.trim()) return null;
  if (typeof r.side !== 'string' || !VALID_SIDES.has(r.side)) return null;
  if (
    !isFinitePositive(r.limitPrice) ||
    !isFinitePositive(r.sizeUsd) ||
    !isFinitePositive(r.leverage) ||
    !isFinitePositive(r.reservedMargin) ||
    !isFiniteNonNegative(r.reservedFee)
  ) {
    return null;
  }

  const side = r.side as Side;
  const maxLeverage = isFinitePositive(r.maxLeverage) ? Math.min(r.maxLeverage, 50) : 40;
  const szDecimals = isFiniteNonNegative(r.szDecimals) ? Math.min(Math.floor(r.szDecimals), 8) : 4;
  const sizeCoins = isFinitePositive(r.sizeCoins)
    ? r.sizeCoins
    : quantizeSize(r.sizeUsd / r.limitPrice, szDecimals);
  if (sizeCoins <= 0) return null;

  const rawTp = sanitizeNullablePrice(r.tpPrice);
  const rawSl = sanitizeNullablePrice(r.slPrice);
  const tpValid = rawTp !== null && validateBracketPrices(side, r.limitPrice, rawTp, null).valid;
  const slValid = rawSl !== null && validateBracketPrices(side, r.limitPrice, null, rawSl).valid;

  return {
    id: r.id,
    seq: isFiniteNonNegative(r.seq) ? Math.floor(r.seq) : fallbackSeq,
    coin: r.coin,
    side,
    limitPrice: r.limitPrice,
    sizeUsd: r.sizeUsd,
    sizeCoins,
    leverage: clampLeverage(r.leverage, maxLeverage),
    maxLeverage,
    szDecimals,
    exchangeMakerFeeBps: isFiniteNonNegative(r.exchangeMakerFeeBps)
      ? r.exchangeMakerFeeBps
      : DEFAULT_EXCHANGE_MAKER_FEE_BPS,
    builderFeeBps: isFiniteNonNegative(r.builderFeeBps) ? clampBuilderFeeBps(r.builderFeeBps) : 0,
    reservedMargin: r.reservedMargin,
    reservedFee: r.reservedFee,
    tpPrice: tpValid ? rawTp : null,
    slPrice: slValid ? rawSl : null,
    createdAt: isFinitePositive(r.createdAt) ? r.createdAt : Date.now(),
  };
}

function validateFill(raw: unknown): PaperFill | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  if (typeof r.coin !== 'string' || !r.coin.trim()) return null;
  if (typeof r.side !== 'string' || !VALID_SIDES.has(r.side)) return null;
  if (typeof r.action !== 'string' || !VALID_ACTIONS.has(r.action)) return null;
  if (typeof r.orderType !== 'string' || !VALID_ORDER_TYPES.has(r.orderType)) return null;
  if (
    !isFinitePositive(r.price) ||
    !isFinitePositive(r.sizeCoins) ||
    !isFinitePositive(r.notionalUsd) ||
    !isFiniteNonNegative(r.feeUsd) ||
    !isFiniteNonNegative(r.builderFeeUsd) ||
    typeof r.realizedPnl !== 'number' ||
    !Number.isFinite(r.realizedPnl)
  ) {
    return null;
  }

  return {
    id: r.id,
    coin: r.coin,
    side: r.side as Side,
    action: r.action as FillAction,
    orderType: r.orderType as OrderType,
    price: r.price,
    sizeCoins: r.sizeCoins,
    notionalUsd: r.notionalUsd,
    feeUsd: r.feeUsd,
    builderFeeUsd: r.builderFeeUsd,
    realizedPnl: r.realizedPnl,
    timestamp: isFinitePositive(r.timestamp) ? r.timestamp : Date.now(),
  };
}

function validateLedger(raw: unknown): { ledger: PaperAccountLedger; recovered: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ledger: makeEmptyLedger(), recovered: true };
  }
  const obj = raw as Record<string, unknown>;
  let recovered = false;

  const cashBalance = isFiniteNonNegative(obj.cashBalance)
    ? obj.cashBalance
    : ((recovered = true), STARTING_PAPER_EQUITY);

  const positions: Record<string, PaperPosition> = {};
  if (obj.positions && typeof obj.positions === 'object' && !Array.isArray(obj.positions)) {
    for (const [k, v] of Object.entries(obj.positions as Record<string, unknown>)) {
      const validPos = validatePosition(k, v);
      if (validPos) {
        positions[k] = validPos;
      } else {
        recovered = true;
      }
    }
  } else if (obj.positions !== undefined) {
    recovered = true;
  }

  const openOrders: PaperLimitOrder[] = [];
  let maxSeq = isFiniteNonNegative(obj.orderSeq) ? Math.floor(obj.orderSeq) : 0;
  if (Array.isArray(obj.openOrders)) {
    obj.openOrders.forEach((row, idx) => {
      const validOrd = validateOrder(row, idx + 1);
      if (validOrd) {
        openOrders.push(validOrd);
        if (validOrd.seq > maxSeq) maxSeq = validOrd.seq;
      } else {
        recovered = true;
      }
    });
  } else if (obj.openOrders !== undefined) {
    recovered = true;
  }

  const tradeHistory: PaperFill[] = [];
  if (Array.isArray(obj.tradeHistory)) {
    for (const row of obj.tradeHistory) {
      const validFill = validateFill(row);
      if (validFill) {
        tradeHistory.push(validFill);
      } else {
        recovered = true;
      }
    }
  } else if (obj.tradeHistory !== undefined) {
    recovered = true;
  }

  return {
    ledger: {
      cashBalance,
      positions,
      openOrders,
      tradeHistory: tradeHistory.slice(0, 200),
      orderSeq: maxSeq,
    },
    recovered,
  };
}

export function loadPaperAccountsFromStorage(): {
  accounts: Record<FeedMode, PaperAccountLedger>;
  storageRecovered: boolean;
} {
  const defaults: Record<FeedMode, PaperAccountLedger> = {
    live: makeEmptyLedger(),
    demo: makeEmptyLedger(),
  };

  if (typeof window === 'undefined') {
    return { accounts: defaults, storageRecovered: false };
  }

  try {
    const raw = window.localStorage.getItem(PAPER_STORAGE_KEY);
    if (!raw) {
      return { accounts: defaults, storageRecovered: false };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { accounts: defaults, storageRecovered: true };
    }
    const env = parsed as Record<string, unknown>;
    if (env.version !== PAPER_SCHEMA_VERSION || !env.accounts || typeof env.accounts !== 'object') {
      return { accounts: defaults, storageRecovered: true };
    }

    const rawAccounts = env.accounts as Record<string, unknown>;
    const liveRes = validateLedger(rawAccounts.live);
    const demoRes = validateLedger(rawAccounts.demo);

    return {
      accounts: {
        live: liveRes.ledger,
        demo: demoRes.ledger,
      },
      storageRecovered: liveRes.recovered || demoRes.recovered,
    };
  } catch {
    return { accounts: defaults, storageRecovered: true };
  }
}

function savePaperAccounts(accounts: Record<FeedMode, PaperAccountLedger>): void {
  if (typeof window === 'undefined') return;
  try {
    const envelope: PersistedPaperEnvelope = {
      version: PAPER_SCHEMA_VERSION,
      accounts,
    };
    window.localStorage.setItem(PAPER_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // ignore storage quota errors
  }
}

function executeFillOnLedger(
  ledger: PaperAccountLedger,
  params: {
    coin: string;
    side: Side;
    sizeCoins: number;
    leverage: number;
    maxLeverage: number;
    szDecimals: number;
    executionPrice: number;
    orderType: OrderType;
    exchangeFeeBps: number;
    builderFeeBps: number;
    tpPrice: number | null;
    slPrice: number | null;
    prefundedAmount?: number;
    explicitAction?: FillAction;
  },
): { next: PaperAccountLedger; result: ActionResult } {
  const {
    coin,
    side,
    maxLeverage,
    szDecimals,
    executionPrice,
    orderType,
    exchangeFeeBps,
    builderFeeBps,
    tpPrice,
    slPrice,
  } = params;

  const leverage = clampLeverage(params.leverage, maxLeverage);
  const quantizedCoins = quantizeSize(params.sizeCoins, szDecimals);
  const sizeUsd = quantizedCoins * executionPrice;

  if (!isFinitePositive(executionPrice)) {
    return { next: ledger, result: { ok: false, error: 'Waiting for live market price' } };
  }
  if (quantizedCoins <= 0 || sizeUsd < 1) {
    return { next: ledger, result: { ok: false, error: 'Minimum quantized order size is $1.00' } };
  }

  const fees = calcFeeBreakdown(sizeUsd, exchangeFeeBps, builderFeeBps);
  const existing = ledger.positions[coin];
  const cashPool = ledger.cashBalance + (params.prefundedAmount ?? 0);
  const nextPositions = { ...ledger.positions };
  let nextCash = cashPool;
  const fills: PaperFill[] = [];

  if (!existing) {
    // Validate brackets strictly against entry price (P1-08)
    const bracketCheck = validateBracketPrices(side, executionPrice, tpPrice, slPrice);
    if (!bracketCheck.valid) {
      return { next: ledger, result: { ok: false, error: bracketCheck.error } };
    }

    const margin = calcInitialMargin(sizeUsd, leverage);
    const needed = margin + fees.totalFee;
    if (needed > cashPool + 1e-6) {
      return { next: ledger, result: { ok: false, error: 'Insufficient available equity' } };
    }
    nextCash = Math.max(0, cashPool - needed);
    nextPositions[coin] = {
      coin,
      side,
      sizeCoins: quantizedCoins,
      entryPrice: executionPrice,
      leverage,
      maxLeverage,
      szDecimals,
      margin,
      liqPrice: calcIsolatedLiquidationPrice({
        side,
        entryPrice: executionPrice,
        sizeCoins: quantizedCoins,
        isolatedMargin: margin,
        maxLeverage,
      }),
      tpPrice,
      slPrice,
      openedAt: Date.now(),
    };
    fills.push({
      id: makeId('fill'),
      coin,
      side,
      action: params.explicitAction ?? 'open',
      orderType,
      price: executionPrice,
      sizeCoins: quantizedCoins,
      notionalUsd: sizeUsd,
      feeUsd: fees.totalFee,
      builderFeeUsd: fees.builderFee,
      realizedPnl: 0,
      timestamp: Date.now(),
    });
  } else if (existing.side === side) {
    const addedMargin = calcInitialMargin(sizeUsd, leverage);
    const needed = addedMargin + fees.totalFee;
    if (needed > cashPool + 1e-6) {
      return { next: ledger, result: { ok: false, error: 'Insufficient available equity' } };
    }

    const totalSize = existing.sizeCoins + quantizedCoins;
    const weightedEntry =
      (existing.entryPrice * existing.sizeCoins + executionPrice * quantizedCoins) / totalSize;
    const mergedTp = tpPrice ?? existing.tpPrice;
    const mergedSl = slPrice ?? existing.slPrice;

    // Validate new/updated brackets against the new weighted entry (P1-08)
    const bracketCheck = validateBracketPrices(
      side,
      weightedEntry,
      tpPrice !== null ? tpPrice : null,
      slPrice !== null ? slPrice : null,
    );
    if (!bracketCheck.valid) {
      return { next: ledger, result: { ok: false, error: bracketCheck.error } };
    }

    nextCash = Math.max(0, cashPool - needed);
    const totalMargin = existing.margin + addedMargin;
    const effectiveLeverage = Math.max(1, (totalSize * weightedEntry) / Math.max(totalMargin, 1e-6));
    const effectiveMaxLev = Math.min(existing.maxLeverage, maxLeverage);

    nextPositions[coin] = {
      ...existing,
      sizeCoins: totalSize,
      entryPrice: weightedEntry,
      margin: totalMargin,
      leverage: Math.round(effectiveLeverage * 10) / 10,
      maxLeverage: effectiveMaxLev,
      liqPrice: calcIsolatedLiquidationPrice({
        side,
        entryPrice: weightedEntry,
        sizeCoins: totalSize,
        isolatedMargin: totalMargin,
        maxLeverage: effectiveMaxLev,
      }),
      tpPrice: mergedTp !== null && validateBracketPrices(side, weightedEntry, mergedTp, null).valid ? mergedTp : null,
      slPrice: mergedSl !== null && validateBracketPrices(side, weightedEntry, null, mergedSl).valid ? mergedSl : null,
    };
    fills.push({
      id: makeId('fill'),
      coin,
      side,
      action: params.explicitAction ?? 'add',
      orderType,
      price: executionPrice,
      sizeCoins: quantizedCoins,
      notionalUsd: sizeUsd,
      feeUsd: fees.totalFee,
      builderFeeUsd: fees.builderFee,
      realizedPnl: 0,
      timestamp: Date.now(),
    });
  } else {
    // Opposite side: reduce, close, or flip — uses unified isolated settlement (P1-15)
    const closeCoins = Math.min(existing.sizeCoins, quantizedCoins);
    const closeRatio = closeCoins / existing.sizeCoins;
    const releasedMargin = existing.margin * closeRatio;
    const closeNotional = closeCoins * executionPrice;
    const closeFees = calcFeeBreakdown(closeNotional, exchangeFeeBps, builderFeeBps);
    const settlement = settleIsolatedClose({
      side: existing.side,
      closedSizeCoins: closeCoins,
      entryPrice: existing.entryPrice,
      exitPrice: executionPrice,
      marginReleased: releasedMargin,
      exchangeFeeBps,
      builderFeeBps,
    });

    nextCash = cashPool + settlement.returnedToCash;
    const remainingOldCoins = existing.sizeCoins - closeCoins;
    const flipCoins = quantizeSize(quantizedCoins - closeCoins, szDecimals);

    if (remainingOldCoins > 1e-9) {
      const remainingMargin = Math.max(0, existing.margin - releasedMargin);
      nextPositions[coin] = {
        ...existing,
        sizeCoins: remainingOldCoins,
        margin: remainingMargin,
        liqPrice: calcIsolatedLiquidationPrice({
          side: existing.side,
          entryPrice: existing.entryPrice,
          sizeCoins: remainingOldCoins,
          isolatedMargin: remainingMargin,
          maxLeverage: existing.maxLeverage,
        }),
      };
      fills.push({
        id: makeId('fill'),
        coin,
        side,
        action: 'reduce',
        orderType,
        price: executionPrice,
        sizeCoins: closeCoins,
        notionalUsd: closeNotional,
        feeUsd: closeFees.totalFee,
        builderFeeUsd: closeFees.builderFee,
        realizedPnl: settlement.realizedPnl,
        timestamp: Date.now(),
      });
    } else if (flipCoins > 1e-9 && flipCoins * executionPrice >= 1) {
      const bracketCheck = validateBracketPrices(side, executionPrice, tpPrice, slPrice);
      if (!bracketCheck.valid) {
        return { next: ledger, result: { ok: false, error: bracketCheck.error } };
      }

      const flipNotional = flipCoins * executionPrice;
      const flipMargin = calcInitialMargin(flipNotional, leverage);
      const flipFees = calcFeeBreakdown(flipNotional, exchangeFeeBps, builderFeeBps);
      if (flipMargin + flipFees.totalFee > nextCash + 1e-6) {
        return {
          next: ledger,
          result: { ok: false, error: 'Insufficient equity to flip into opposite position' },
        };
      }

      nextCash = Math.max(0, nextCash - flipMargin - flipFees.totalFee);
      nextPositions[coin] = {
        coin,
        side,
        sizeCoins: flipCoins,
        entryPrice: executionPrice,
        leverage,
        maxLeverage,
        szDecimals,
        margin: flipMargin,
        liqPrice: calcIsolatedLiquidationPrice({
          side,
          entryPrice: executionPrice,
          sizeCoins: flipCoins,
          isolatedMargin: flipMargin,
          maxLeverage,
        }),
        tpPrice,
        slPrice,
        openedAt: Date.now(),
      };
      fills.push({
        id: makeId('fill'),
        coin,
        side,
        action: 'reverse',
        orderType,
        price: executionPrice,
        sizeCoins: quantizedCoins,
        notionalUsd: closeNotional + flipNotional,
        feeUsd: closeFees.totalFee + flipFees.totalFee,
        builderFeeUsd: closeFees.builderFee + flipFees.builderFee,
        realizedPnl: settlement.realizedPnl,
        timestamp: Date.now(),
      });
    } else {
      delete nextPositions[coin];
      fills.push({
        id: makeId('fill'),
        coin,
        side: existing.side,
        action: 'close',
        orderType,
        price: executionPrice,
        sizeCoins: closeCoins,
        notionalUsd: closeNotional,
        feeUsd: closeFees.totalFee,
        builderFeeUsd: closeFees.builderFee,
        realizedPnl: settlement.realizedPnl,
        timestamp: Date.now(),
      });
    }
  }

  return {
    next: {
      cashBalance: nextCash,
      positions: nextPositions,
      openOrders: ledger.openOrders,
      tradeHistory: [...fills, ...ledger.tradeHistory].slice(0, 200),
      orderSeq: ledger.orderSeq,
    },
    result: { ok: true },
  };
}

function closePositionOnLedger(
  ledger: PaperAccountLedger,
  params: {
    coin: string;
    exitPrice: number;
    exchangeFeeBps: number;
    builderFeeBps: number;
    action: FillAction;
  },
): { next: PaperAccountLedger; result: ActionResult } {
  const { coin, exitPrice, exchangeFeeBps, builderFeeBps, action } = params;
  const pos = ledger.positions[coin];
  if (!pos) return { next: ledger, result: { ok: false, error: 'No open position' } };
  if (!isFinitePositive(exitPrice)) {
    return { next: ledger, result: { ok: false, error: 'Invalid exit price' } };
  }

  const notional = pos.sizeCoins * exitPrice;
  const fees = calcFeeBreakdown(notional, exchangeFeeBps, builderFeeBps);
  const settlement = settleIsolatedClose({
    side: pos.side,
    closedSizeCoins: pos.sizeCoins,
    entryPrice: pos.entryPrice,
    exitPrice,
    marginReleased: pos.margin,
    exchangeFeeBps,
    builderFeeBps,
  });

  const nextPositions = { ...ledger.positions };
  delete nextPositions[coin];

  const fill: PaperFill = {
    id: makeId('fill'),
    coin,
    side: pos.side,
    action,
    orderType: action === 'tp' ? 'limit' : 'market',
    price: exitPrice,
    sizeCoins: pos.sizeCoins,
    notionalUsd: notional,
    feeUsd: fees.totalFee,
    builderFeeUsd: fees.builderFee,
    realizedPnl: settlement.realizedPnl,
    timestamp: Date.now(),
  };

  return {
    next: {
      cashBalance: ledger.cashBalance + settlement.returnedToCash,
      positions: nextPositions,
      openOrders: ledger.openOrders,
      tradeHistory: [fill, ...ledger.tradeHistory].slice(0, 200),
      orderSeq: ledger.orderSeq,
    },
    result: { ok: true },
  };
}

export interface PaperState {
  activeFeed: FeedMode;
  liveExecutionPaused: boolean;
  storageRecovered: boolean;
  accounts: Record<FeedMode, PaperAccountLedger>;

  // Convenience mirrors of accounts[activeFeed] for crisp component selectors
  cashBalance: number;
  positions: Record<string, PaperPosition>;
  openOrders: PaperLimitOrder[];
  tradeHistory: PaperFill[];

  pendingLimitSelection: PendingLimitSelection | null;
  setActiveFeed: (feed: FeedMode) => void;
  setLiveExecutionPaused: (paused: boolean) => void;
  dismissStorageRecovered: () => void;
  setSelectedLimitPrice: (coin: string, price: number) => void;
  consumeLimitSelection: (nonce: number) => void;

  placeMarketOrder: (input: PlaceMarketOrderInput) => ActionResult;
  placeLimitOrder: (input: PlaceLimitOrderInput) => ActionResult;
  cancelOrder: (orderId: string, feed?: FeedMode) => void;
  closePosition: (
    coin: string,
    exitPrice: number,
    builderFeeBps: number,
    action?: FillAction,
    feed?: FeedMode,
  ) => ActionResult;
  reversePosition: (
    coin: string,
    closePrice: number,
    openPrice: number,
    builderFeeBps: number,
    feed?: FeedMode,
  ) => ActionResult;
  /** Strictly mark-driven liquidation & TP/SL evaluation (P1-06, P1-08) */
  processMarkTick: (
    feed: FeedMode,
    coin: string,
    markPrice: number,
    builderFeeBps: number,
    execQuote?: { bestBid?: number; bestAsk?: number },
  ) => void;
  /** Executable quote matching for passive resting limit orders (P1-14, P2-08) */
  processQuoteTick: (
    feed: FeedMode,
    coin: string,
    bestBid: number,
    bestAsk: number,
    bidSize?: number,
    askSize?: number,
  ) => void;
  resetAccount: (feed?: FeedMode) => void;
  reloadFromStorage: () => void;
}

function projectActive(activeFeed: FeedMode, accounts: Record<FeedMode, PaperAccountLedger>) {
  const active = accounts[activeFeed];
  return {
    accounts,
    cashBalance: active.cashBalance,
    positions: active.positions,
    openOrders: active.openOrders,
    tradeHistory: active.tradeHistory,
  };
}

const bootData = loadPaperAccountsFromStorage();

export const usePaperStore = create<PaperState>((set, get) => ({
  activeFeed: 'live',
  liveExecutionPaused: false,
  storageRecovered: bootData.storageRecovered,
  ...projectActive('live', bootData.accounts),
  pendingLimitSelection: null,

  setActiveFeed: (feed) => {
    const s = get();
    set({
      activeFeed: feed,
      ...projectActive(feed, s.accounts),
    });
  },

  setLiveExecutionPaused: (paused) => {
    set({ liveExecutionPaused: paused });
  },

  dismissStorageRecovered: () => {
    set({ storageRecovered: false });
  },

  setSelectedLimitPrice: (coin, price) => {
    if (!coin || !isFinitePositive(price)) return;
    set((s) => ({
      pendingLimitSelection: {
        coin,
        price,
        nonce: (s.pendingLimitSelection?.nonce ?? 0) + 1,
      },
    }));
  },

  consumeLimitSelection: (nonce) => {
    const cur = get().pendingLimitSelection;
    if (cur && cur.nonce === nonce) {
      set({ pendingLimitSelection: null });
    }
  },

  placeMarketOrder: (input) => {
    const s = get();
    const feed = input.feed ?? s.activeFeed;
    if (feed === 'live' && s.liveExecutionPaused) {
      return { ok: false, error: 'Live paper execution paused while Live HL feed is unavailable' };
    }

    const maxLeverage = isFinitePositive(input.maxLeverage) ? input.maxLeverage : 40;
    const szDecimals = isFiniteNonNegative(input.szDecimals) ? Math.floor(input.szDecimals) : 4;
    const tp = sanitizeNullablePrice(input.tpPrice);
    const sl = sanitizeNullablePrice(input.slPrice);
    const sizeCoins = isFinitePositive(input.executionPrice)
      ? quantizeSize(input.sizeUsd / input.executionPrice, szDecimals)
      : 0;

    const ledger = s.accounts[feed];
    const { next, result } = executeFillOnLedger(ledger, {
      coin: input.coin,
      side: input.side,
      sizeCoins,
      leverage: input.leverage,
      maxLeverage,
      szDecimals,
      executionPrice: input.executionPrice,
      orderType: 'market',
      exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
      builderFeeBps: clampBuilderFeeBps(input.builderFeeBps),
      tpPrice: tp !== null ? quantizePrice(tp, szDecimals) : null,
      slPrice: sl !== null ? quantizePrice(sl, szDecimals) : null,
    });

    if (result.ok) {
      const nextAccounts = { ...s.accounts, [feed]: next };
      set(projectActive(s.activeFeed, nextAccounts));
      savePaperAccounts(nextAccounts);
    }
    return result;
  },

  placeLimitOrder: (input) => {
    const s = get();
    const feed = input.feed ?? s.activeFeed;
    if (feed === 'live' && s.liveExecutionPaused) {
      return { ok: false, error: 'Live paper execution paused while Live HL feed is unavailable' };
    }

    const maxLeverage = isFinitePositive(input.maxLeverage) ? input.maxLeverage : 40;
    const szDecimals = isFiniteNonNegative(input.szDecimals) ? Math.floor(input.szDecimals) : 4;
    const leverage = clampLeverage(input.leverage, maxLeverage);
    const limitPrice = quantizePrice(input.limitPrice, szDecimals);
    const builderFeeBps = clampBuilderFeeBps(input.builderFeeBps);

    if (!isFinitePositive(limitPrice)) {
      return { ok: false, error: 'Enter a valid limit price' };
    }
    const requestedCoins = quantizeSize(input.sizeUsd / limitPrice, szDecimals);
    if (requestedCoins <= 0 || requestedCoins * limitPrice < 1) {
      return { ok: false, error: 'Minimum quantized order size is $1.00' };
    }

    const tp = sanitizeNullablePrice(input.tpPrice);
    const sl = sanitizeNullablePrice(input.slPrice);
    const quantizedTp = tp !== null ? quantizePrice(tp, szDecimals) : null;
    const quantizedSl = sl !== null ? quantizePrice(sl, szDecimals) : null;

    // Detect whether this limit order is immediately marketable against current executable quote (P1-14)
    const execPrice =
      input.side === 'long'
        ? (isFinitePositive(input.executableAsk) ? input.executableAsk : 0)
        : (isFinitePositive(input.executableBid) ? input.executableBid : 0);

    const isMarketable =
      execPrice > 0 &&
      (input.side === 'long' ? limitPrice >= execPrice : limitPrice <= execPrice);

    let working = s.accounts[feed];

    if (isMarketable) {
      // Build executable slices within limitPrice from L2 levels if provided, else top-of-book
      const eligibleLevels: BookLiquidityLevel[] =
        input.oppositeBookLevels && input.oppositeBookLevels.length > 0
          ? input.oppositeBookLevels.filter((lvl) =>
              input.side === 'long' ? lvl.price <= limitPrice : lvl.price >= limitPrice,
            )
          : [{ price: execPrice, size: requestedCoins }];

      // Validate brackets against the worst marketable execution price (best quote)
      const firstFillPx = eligibleLevels[0]?.price ?? execPrice;
      const bracketCheck = validateBracketPrices(input.side, firstFillPx, quantizedTp, quantizedSl);
      if (!bracketCheck.valid) {
        return { ok: false, error: bracketCheck.error };
      }

      let remainingCoins = requestedCoins;
      let filledCoinsTotal = 0;

      for (const level of eligibleLevels) {
        if (remainingCoins <= 0) break;
        const fillCoins = quantizeSize(Math.min(remainingCoins, level.size), szDecimals);
        if (fillCoins <= 0 || fillCoins * level.price < 1) continue;

        const { next, result } = executeFillOnLedger(working, {
          coin: input.coin,
          side: input.side,
          sizeCoins: fillCoins,
          leverage,
          maxLeverage,
          szDecimals,
          executionPrice: level.price,
          orderType: 'market', // Marketable limit crosses the spread -> taker fee!
          exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
          builderFeeBps,
          tpPrice: quantizedTp,
          slPrice: quantizedSl,
        });
        if (!result.ok) {
          if (filledCoinsTotal === 0) return result;
          break;
        }
        working = next;
        remainingCoins = quantizeSize(remainingCoins - fillCoins, szDecimals);
        filledCoinsTotal += fillCoins;
      }

      // If residual coins remain after exhausting book liquidity inside limit, rest residual as maker limit
      if (remainingCoins > 0 && remainingCoins * limitPrice >= 1) {
        const resBracket = validateBracketPrices(input.side, limitPrice, quantizedTp, quantizedSl);
        if (resBracket.valid) {
          const residualUsd = remainingCoins * limitPrice;
          const reservedMargin = calcInitialMargin(residualUsd, leverage);
          const makerFees = calcFeeBreakdown(residualUsd, DEFAULT_EXCHANGE_MAKER_FEE_BPS, builderFeeBps);
          const totalReserve = reservedMargin + makerFees.totalFee;
          if (totalReserve <= working.cashBalance + 1e-6) {
            const nextSeq = working.orderSeq + 1;
            const residualOrder: PaperLimitOrder = {
              id: makeId('ord'),
              seq: nextSeq,
              coin: input.coin,
              side: input.side,
              limitPrice,
              sizeUsd: residualUsd,
              sizeCoins: remainingCoins,
              leverage,
              maxLeverage,
              szDecimals,
              exchangeMakerFeeBps: DEFAULT_EXCHANGE_MAKER_FEE_BPS,
              builderFeeBps,
              reservedMargin,
              reservedFee: makerFees.totalFee,
              tpPrice: quantizedTp,
              slPrice: quantizedSl,
              createdAt: Date.now(),
            };
            working = {
              ...working,
              cashBalance: Math.max(0, working.cashBalance - totalReserve),
              openOrders: [...working.openOrders, residualOrder],
              orderSeq: nextSeq,
            };
          }
        }
      }

      const nextAccounts = { ...s.accounts, [feed]: working };
      set(projectActive(s.activeFeed, nextAccounts));
      savePaperAccounts(nextAccounts);
      return {
        ok: true,
        message:
          remainingCoins > 0 && remainingCoins * limitPrice >= 1
            ? 'Marketable limit partially filled at quote; residual resting on book'
            : 'Marketable limit filled immediately at executable quote (taker)',
      };
    }

    // Strictly passive resting maker limit order
    const bracketCheck = validateBracketPrices(input.side, limitPrice, quantizedTp, quantizedSl);
    if (!bracketCheck.valid) {
      return { ok: false, error: bracketCheck.error };
    }

    const quantizedNotional = requestedCoins * limitPrice;
    const reservedMargin = calcInitialMargin(quantizedNotional, leverage);
    const makerFees = calcFeeBreakdown(quantizedNotional, DEFAULT_EXCHANGE_MAKER_FEE_BPS, builderFeeBps);
    const totalReserve = reservedMargin + makerFees.totalFee;

    if (totalReserve > working.cashBalance + 1e-6) {
      return { ok: false, error: 'Insufficient available equity for limit order' };
    }

    const nextSeq = working.orderSeq + 1;
    const order: PaperLimitOrder = {
      id: makeId('ord'),
      seq: nextSeq,
      coin: input.coin,
      side: input.side,
      limitPrice,
      sizeUsd: quantizedNotional,
      sizeCoins: requestedCoins,
      leverage,
      maxLeverage,
      szDecimals,
      exchangeMakerFeeBps: DEFAULT_EXCHANGE_MAKER_FEE_BPS,
      builderFeeBps,
      reservedMargin,
      reservedFee: makerFees.totalFee,
      tpPrice: quantizedTp,
      slPrice: quantizedSl,
      createdAt: Date.now(),
    };

    const nextLedger: PaperAccountLedger = {
      ...working,
      cashBalance: Math.max(0, working.cashBalance - totalReserve),
      openOrders: [...working.openOrders, order],
      orderSeq: nextSeq,
    };

    const nextAccounts = { ...s.accounts, [feed]: nextLedger };
    set(projectActive(s.activeFeed, nextAccounts));
    savePaperAccounts(nextAccounts);
    return { ok: true };
  },

  cancelOrder: (orderId, feedArg) => {
    const s = get();
    const feed = feedArg ?? s.activeFeed;
    const ledger = s.accounts[feed];
    const target = ledger.openOrders.find((o) => o.id === orderId);
    if (!target) return;

    const nextLedger: PaperAccountLedger = {
      ...ledger,
      cashBalance: ledger.cashBalance + target.reservedMargin + target.reservedFee,
      openOrders: ledger.openOrders.filter((o) => o.id !== orderId),
    };
    const nextAccounts = { ...s.accounts, [feed]: nextLedger };
    set(projectActive(s.activeFeed, nextAccounts));
    savePaperAccounts(nextAccounts);
  },

  closePosition: (coin, exitPrice, builderFeeBps, action = 'close', feedArg) => {
    const s = get();
    const feed = feedArg ?? s.activeFeed;
    if (feed === 'live' && s.liveExecutionPaused) {
      return { ok: false, error: 'Live paper execution paused while Live HL feed is unavailable' };
    }

    const ledger = s.accounts[feed];
    const exchangeFeeBps =
      action === 'tp' ? DEFAULT_EXCHANGE_MAKER_FEE_BPS : DEFAULT_EXCHANGE_TAKER_FEE_BPS;
    const { next, result } = closePositionOnLedger(ledger, {
      coin,
      exitPrice,
      exchangeFeeBps,
      builderFeeBps: clampBuilderFeeBps(builderFeeBps),
      action,
    });

    if (result.ok) {
      const nextAccounts = { ...s.accounts, [feed]: next };
      set(projectActive(s.activeFeed, nextAccounts));
      savePaperAccounts(nextAccounts);
    }
    return result;
  },

  reversePosition: (coin, closePrice, openPrice, builderFeeBps, feedArg) => {
    const s = get();
    const feed = feedArg ?? s.activeFeed;
    if (feed === 'live' && s.liveExecutionPaused) {
      return { ok: false, error: 'Live paper execution paused while Live HL feed is unavailable' };
    }

    const ledger = s.accounts[feed];
    const pos = ledger.positions[coin];
    if (!pos) return { ok: false, error: 'No open position to reverse' };
    if (!isFinitePositive(closePrice) || !isFinitePositive(openPrice)) {
      return { ok: false, error: 'Waiting for executable market quote to reverse' };
    }

    const safeBuilderBps = clampBuilderFeeBps(builderFeeBps);
    const oppositeSide: Side = pos.side === 'long' ? 'short' : 'long';

    // Atomic two-leg preflight on an isolated candidate ledger (P1-09):
    // If leg 2 fails affordability, ZERO state is committed and original position remains intact!
    const leg1 = closePositionOnLedger(ledger, {
      coin,
      exitPrice: closePrice,
      exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
      builderFeeBps: safeBuilderBps,
      action: 'close',
    });
    if (!leg1.result.ok) return leg1.result;

    const leg2 = executeFillOnLedger(leg1.next, {
      coin,
      side: oppositeSide,
      sizeCoins: pos.sizeCoins,
      leverage: pos.leverage,
      maxLeverage: pos.maxLeverage,
      szDecimals: pos.szDecimals,
      executionPrice: openPrice,
      orderType: 'market',
      exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
      builderFeeBps: safeBuilderBps,
      tpPrice: null,
      slPrice: null,
      explicitAction: 'reverse',
    });

    if (!leg2.result.ok) {
      return {
        ok: false,
        error: 'Cannot reverse: insufficient post-close equity for opposite leg (position kept unchanged)',
      };
    }

    const nextAccounts = { ...s.accounts, [feed]: leg2.next };
    set(projectActive(s.activeFeed, nextAccounts));
    savePaperAccounts(nextAccounts);
    return { ok: true, message: `Reversed ${coin} to ${oppositeSide.toUpperCase()}` };
  },

  processMarkTick: (feed, coin, markPrice, builderFeeBps, execQuote) => {
    const s = get();
    if (feed === 'live' && s.liveExecutionPaused) return;
    if (!isFinitePositive(markPrice)) return;

    const ledger = s.accounts[feed];
    const pos = ledger.positions[coin];
    if (!pos) return;

    const safeBuilderBps = clampBuilderFeeBps(builderFeeBps);
    const executableExit =
      pos.side === 'long'
        ? isFinitePositive(execQuote?.bestBid)
          ? execQuote.bestBid
          : markPrice
        : isFinitePositive(execQuote?.bestAsk)
          ? execQuote.bestAsk
          : markPrice;

    // 1. Mark-driven liquidation (fills at observed exit price; isolated settlement bounds loss)
    const isLiquidated =
      pos.side === 'long' ? markPrice <= pos.liqPrice : markPrice >= pos.liqPrice;
    if (isLiquidated) {
      const liqFillPrice =
        pos.side === 'long'
          ? Math.min(markPrice, executableExit)
          : Math.max(markPrice, executableExit);
      const { next, result } = closePositionOnLedger(ledger, {
        coin,
        exitPrice: liqFillPrice,
        exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
        builderFeeBps: safeBuilderBps,
        action: 'liquidation',
      });
      if (result.ok) {
        const nextAccounts = { ...get().accounts, [feed]: next };
        set(projectActive(get().activeFeed, nextAccounts));
        savePaperAccounts(nextAccounts);
      }
      return;
    }

    // 2. Mark-driven Stop Loss (stop-market: gap-through fills at observed worse price, never threshold windfall!)
    if (pos.slPrice !== null) {
      const slHit = pos.side === 'long' ? markPrice <= pos.slPrice : markPrice >= pos.slPrice;
      if (slHit) {
        const slFillPrice =
          pos.side === 'long'
            ? Math.min(pos.slPrice, markPrice, executableExit)
            : Math.max(pos.slPrice, markPrice, executableExit);
        const { next, result } = closePositionOnLedger(ledger, {
          coin,
          exitPrice: slFillPrice,
          exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
          builderFeeBps: safeBuilderBps,
          action: 'sl',
        });
        if (result.ok) {
          const nextAccounts = { ...get().accounts, [feed]: next };
          set(projectActive(get().activeFeed, nextAccounts));
          savePaperAccounts(nextAccounts);
        }
        return;
      }
    }

    // 3. Mark-driven Take Profit (limit TP fills at validated TP level)
    if (pos.tpPrice !== null) {
      const tpHit = pos.side === 'long' ? markPrice >= pos.tpPrice : markPrice <= pos.tpPrice;
      if (tpHit) {
        const { next, result } = closePositionOnLedger(ledger, {
          coin,
          exitPrice: pos.tpPrice,
          exchangeFeeBps: DEFAULT_EXCHANGE_MAKER_FEE_BPS,
          builderFeeBps: safeBuilderBps,
          action: 'tp',
        });
        if (result.ok) {
          const nextAccounts = { ...get().accounts, [feed]: next };
          set(projectActive(get().activeFeed, nextAccounts));
          savePaperAccounts(nextAccounts);
        }
      }
    }
  },

  processQuoteTick: (feed, coin, bestBid, bestAsk, bidSize, askSize) => {
    const s = get();
    if (feed === 'live' && s.liveExecutionPaused) return;
    if (!isFinitePositive(bestBid) && !isFinitePositive(bestAsk)) return;

    const ledger = s.accounts[feed];
    const matching = ledger.openOrders.filter((o) => {
      if (o.coin !== coin) return false;
      if (o.side === 'long') return isFinitePositive(bestAsk) && bestAsk <= o.limitPrice;
      return isFinitePositive(bestBid) && bestBid >= o.limitPrice;
    });

    if (matching.length === 0) return;

    // Price-time priority: best limit price first, then earliest sequence number (FIFO) (P2-08)
    const prioritized = [...matching].sort((a, b) => {
      if (a.side === b.side) {
        if (a.limitPrice !== b.limitPrice) {
          return a.side === 'long' ? b.limitPrice - a.limitPrice : a.limitPrice - b.limitPrice;
        }
      }
      return a.seq - b.seq;
    });

    let remainingAskLiquidity = isFinitePositive(askSize) ? askSize : Infinity;
    let remainingBidLiquidity = isFinitePositive(bidSize) ? bidSize : Infinity;

    const updatedOrdersById = new Map<string, PaperLimitOrder | null>();
    let working: PaperAccountLedger = { ...ledger };

    for (const order of prioritized) {
      const availableLiq = order.side === 'long' ? remainingAskLiquidity : remainingBidLiquidity;
      if (availableLiq <= 0) continue;

      const fillCoins =
        availableLiq === Infinity
          ? order.sizeCoins
          : quantizeSize(Math.min(order.sizeCoins, availableLiq), order.szDecimals);
      if (fillCoins <= 0 || fillCoins * order.limitPrice < 1) continue;

      const fillRatio = Math.min(1, fillCoins / order.sizeCoins);
      const isFullFill = fillCoins >= order.sizeCoins - 1e-12 || (order.sizeCoins - fillCoins) * order.limitPrice < 1;
      const actualFillCoins = isFullFill ? order.sizeCoins : fillCoins;
      const usedMargin = isFullFill ? order.reservedMargin : order.reservedMargin * fillRatio;
      const usedFee = isFullFill ? order.reservedFee : order.reservedFee * fillRatio;

      // Fill at limitPrice using the order's SNAPSHOTTED maker + builder fee terms (P2-08)
      const { next, result } = executeFillOnLedger(working, {
        coin: order.coin,
        side: order.side,
        sizeCoins: actualFillCoins,
        leverage: order.leverage,
        maxLeverage: order.maxLeverage,
        szDecimals: order.szDecimals,
        executionPrice: order.limitPrice,
        orderType: 'limit',
        exchangeFeeBps: order.exchangeMakerFeeBps,
        builderFeeBps: order.builderFeeBps,
        tpPrice: order.tpPrice,
        slPrice: order.slPrice,
        prefundedAmount: usedMargin + usedFee,
      });

      if (result.ok) {
        working = next;
        if (order.side === 'long' && remainingAskLiquidity !== Infinity) {
          remainingAskLiquidity = Math.max(0, remainingAskLiquidity - actualFillCoins);
        } else if (order.side === 'short' && remainingBidLiquidity !== Infinity) {
          remainingBidLiquidity = Math.max(0, remainingBidLiquidity - actualFillCoins);
        }

        if (isFullFill) {
          updatedOrdersById.set(order.id, null);
        } else {
          const leftCoins = quantizeSize(order.sizeCoins - actualFillCoins, order.szDecimals);
          updatedOrdersById.set(order.id, {
            ...order,
            sizeCoins: leftCoins,
            sizeUsd: leftCoins * order.limitPrice,
            reservedMargin: Math.max(0, order.reservedMargin - usedMargin),
            reservedFee: Math.max(0, order.reservedFee - usedFee),
          });
        }
      } else {
        // Refund full reservation if fill cannot complete
        working = {
          ...working,
          cashBalance: working.cashBalance + order.reservedMargin + order.reservedFee,
        };
        updatedOrdersById.set(order.id, null);
      }
    }

    if (updatedOrdersById.size === 0) return;

    const finalOrders: PaperLimitOrder[] = [];
    for (const o of ledger.openOrders) {
      if (!updatedOrdersById.has(o.id)) {
        finalOrders.push(o);
      } else {
        const replacement = updatedOrdersById.get(o.id);
        if (replacement) finalOrders.push(replacement);
      }
    }

    working = { ...working, openOrders: finalOrders };
    const nextAccounts = { ...get().accounts, [feed]: working };
    set(projectActive(get().activeFeed, nextAccounts));
    savePaperAccounts(nextAccounts);
  },

  resetAccount: (feedArg) => {
    const s = get();
    const feed = feedArg ?? s.activeFeed;
    const nextAccounts = { ...s.accounts, [feed]: makeEmptyLedger() };
    set(projectActive(s.activeFeed, nextAccounts));
    savePaperAccounts(nextAccounts);
  },

  reloadFromStorage: () => {
    const loaded = loadPaperAccountsFromStorage();
    const activeFeed = get().activeFeed;
    set({
      storageRecovered: loaded.storageRecovered,
      ...projectActive(activeFeed, loaded.accounts),
    });
  },
}));
