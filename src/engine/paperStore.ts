import { create } from 'zustand';
import type { FeedMode } from '../adapters/types';
import { clampBuilderFeeBps } from '../config/brand.config';
import {
  addSizeCoins,
  calcFeeBreakdown,
  calcInitialMargin,
  calcIsolatedLiquidationPrice,
  clampLeverage,
  DEFAULT_EXCHANGE_MAKER_FEE_BPS,
  DEFAULT_EXCHANGE_TAKER_FEE_BPS,
  DEFAULT_SINGLE_TIER_MAX_NOTIONAL_USD,
  formatPrice,
  isLimitOrderMarketable,
  quantizePrice,
  quantizeSize,
  settleIsolatedClose,
  subtractSizeCoins,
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
  /** Instrument single-tier notional cap persisted with the position for Reverse/add (null = uncapped) (P1-07/P2) */
  singleTierMaxNotionalUsd: number | null;
  margin: number;
  liqPrice: number;
  tpPrice: number | null;
  slPrice: number | null;
  /** True when exchange markPrice crossed tpPrice while no fresh executable quote was available (P1-08) */
  pendingTpTriggered?: boolean;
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
  /** Instrument single-tier notional limit persisted with the order (null = uncapped single tier) (P1-07/P2) */
  singleTierMaxNotionalUsd: number | null;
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

export interface ConsumedQuoteEntry {
  timestamp: number;
  byPrice: Record<string, number>;
}

export interface PaperAccountLedger {
  cashBalance: number;
  positions: Record<string, PaperPosition>;
  openOrders: PaperLimitOrder[];
  tradeHistory: PaperFill[];
  orderSeq: number;
  /** Persisted per-(coin, side) consumed liquidity at last exchange timestamp (P1-14) */
  consumedQuotes: Record<string, ConsumedQuoteEntry>;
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
  singleTierMaxNotionalUsd?: number | null;
  executionPrice: number;
  builderFeeBps: number;
  tpPrice?: number | null;
  slPrice?: number | null;
  /** Explicit top-of-book available size on the executed side (0 means zero liquidity) (P1-14) */
  executableSize?: number;
  /** Exchange observation timestamp of the executable quote (P1-08, P1-14) */
  quoteTimestamp?: number;
  /** Local receipt timestamp of the executable quote side (P1-08) */
  quoteReceivedAt?: number;
  /** Timestamp of oppositeBookLevels L2 snapshot (P1-14) */
  bookTimestamp?: number;
  /** Optional L2 depth levels on the opposite side for remaining-liquidity market sweeps (P1-14) */
  oppositeBookLevels?: readonly BookLiquidityLevel[];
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
  singleTierMaxNotionalUsd?: number | null;
  builderFeeBps: number;
  tpPrice?: number | null;
  slPrice?: number | null;
  /** Current executable opposite-side quote for marketable limit detection (P1-14) */
  executableBid?: number;
  executableAsk?: number;
  /** Explicit top-of-book available sizes (0 means zero liquidity, never unlimited) (P1-14) */
  executableBidSize?: number;
  executableAskSize?: number;
  /** Timestamp of executable BBO quote */
  quoteTimestamp?: number;
  /** Local receipt timestamp of the executable quote side (P1-08) */
  quoteReceivedAt?: number;
  /** Timestamp of oppositeBookLevels L2 snapshot */
  bookTimestamp?: number;
  /** Optional L2 depth levels on the opposite side for realistic marketable-limit sweeps */
  oppositeBookLevels?: readonly BookLiquidityLevel[];
  feed?: FeedMode;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  message?: string;
  filledSize?: number;
  requestedSize?: number;
  filledNotionalUsd?: number;
  avgFillPrice?: number;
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

const MIN_NOTIONAL_SCALE = 1e8; // 8-decimal fixed scale: 1e8 === $1.00 exact

function toScaledNotional(notionalUsd: number): number {
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) return 0;
  return Math.round(notionalUsd * MIN_NOTIONAL_SCALE);
}

function isAtLeastMinNotionalUsd(notionalUsd: number): boolean {
  return toScaledNotional(notionalUsd) >= MIN_NOTIONAL_SCALE;
}

function makeEmptyLedger(): PaperAccountLedger {
  return {
    cashBalance: STARTING_PAPER_EQUITY,
    positions: {},
    openOrders: [],
    tradeHistory: [],
    orderSeq: 0,
    consumedQuotes: {},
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
  const singleTierMaxNotionalUsd =
    r.singleTierMaxNotionalUsd === null
      ? null
      : isFinitePositive(r.singleTierMaxNotionalUsd)
        ? r.singleTierMaxNotionalUsd
        : DEFAULT_SINGLE_TIER_MAX_NOTIONAL_USD;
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
    singleTierMaxNotionalUsd,
    margin: r.margin,
    liqPrice,
    tpPrice: tpValid ? rawTp : null,
    slPrice: slValid ? rawSl : null,
    pendingTpTriggered: Boolean(r.pendingTpTriggered) && tpValid,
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
  const singleTierMaxNotionalUsd =
    r.singleTierMaxNotionalUsd === null
      ? null
      : isFinitePositive(r.singleTierMaxNotionalUsd)
        ? r.singleTierMaxNotionalUsd
        : DEFAULT_SINGLE_TIER_MAX_NOTIONAL_USD;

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
    singleTierMaxNotionalUsd,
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

  const consumedQuotes: Record<string, ConsumedQuoteEntry> = {};
  if (obj.consumedQuotes && typeof obj.consumedQuotes === 'object' && !Array.isArray(obj.consumedQuotes)) {
    const entries = Object.entries(obj.consumedQuotes as Record<string, unknown>);
    for (const [k, rawEntry] of entries.slice(-100)) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        recovered = true;
        continue;
      }
      const e = rawEntry as Record<string, unknown>;
      // New schema: { timestamp, byPrice: Record<string, number> } (P1-14)
      if (
        isFinitePositive(e.timestamp) &&
        e.byPrice &&
        typeof e.byPrice === 'object' &&
        !Array.isArray(e.byPrice)
      ) {
        const cleanByPrice: Record<string, number> = {};
        let entryHadBadPrice = false;
        for (const [pKey, qty] of Object.entries(e.byPrice as Record<string, unknown>).slice(-64)) {
          const parsedPx = Number(pKey);
          if (isFinitePositive(parsedPx) && isFinitePositive(qty)) {
            cleanByPrice[priceKey(parsedPx)] = qty;
          } else {
            entryHadBadPrice = true;
          }
        }
        if (entryHadBadPrice) recovered = true;
        consumedQuotes[k] = {
          timestamp: e.timestamp,
          byPrice: cleanByPrice,
        };
      } else if (
        // Legacy migration: { exchangeTs, price, consumedCoins }
        isFinitePositive(e.exchangeTs) &&
        isFinitePositive(e.price) &&
        isFinitePositive(e.consumedCoins)
      ) {
        consumedQuotes[k] = {
          timestamp: e.exchangeTs,
          byPrice: { [priceKey(e.price)]: e.consumedCoins },
        };
      } else {
        recovered = true;
      }
    }
  } else if (obj.consumedQuotes !== undefined) {
    recovered = true;
  }

  return {
    ledger: {
      cashBalance,
      positions,
      openOrders,
      tradeHistory: tradeHistory.slice(0, 200),
      orderSeq: maxSeq,
      consumedQuotes,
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
    singleTierMaxNotionalUsd?: number | null;
    executionPrice: number;
    orderType: OrderType;
    exchangeFeeBps: number;
    builderFeeBps: number;
    tpPrice: number | null;
    slPrice: number | null;
    prefundedAmount?: number;
    explicitAction?: FillAction;
    /** Skip per-fill $1 minimum when aggregate multi-level order notional already passed >= $1 (P2-1) */
    skipMinNotionalCheck?: boolean;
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
  if (quantizedCoins <= 0 || (!params.skipMinNotionalCheck && !isAtLeastMinNotionalUsd(sizeUsd))) {
    return { next: ledger, result: { ok: false, error: 'Minimum quantized order size is $1.00' } };
  }

  const fees = calcFeeBreakdown(sizeUsd, exchangeFeeBps, builderFeeBps);
  const existing = ledger.positions[coin];
  const cashPool = ledger.cashBalance + (params.prefundedAmount ?? 0);
  const nextPositions = { ...ledger.positions };
  let nextCash = cashPool;
  const fills: PaperFill[] = [];

  const storedTierCap: number | null =
    params.singleTierMaxNotionalUsd === null
      ? null
      : isFinitePositive(params.singleTierMaxNotionalUsd)
        ? params.singleTierMaxNotionalUsd
        : DEFAULT_SINGLE_TIER_MAX_NOTIONAL_USD;

  const tierCap = storedTierCap === null ? Infinity : storedTierCap;

  if (!existing) {
    if (sizeUsd > tierCap + 1e-6) {
      return {
        next: ledger,
        result: {
          ok: false,
          error: `Position notional exceeds single-tier limit ($${tierCap.toLocaleString('en-US')}) for ${coin}`,
        },
      };
    }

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
      singleTierMaxNotionalUsd: storedTierCap,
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
    const totalSize = addSizeCoins(existing.sizeCoins, quantizedCoins, szDecimals);
    const projectedNotional = totalSize * executionPrice;
    if (projectedNotional > tierCap + 1e-6) {
      return {
        next: ledger,
        result: {
          ok: false,
          error: `Combined position notional exceeds single-tier limit ($${tierCap.toLocaleString('en-US')}) for ${coin}`,
        },
      };
    }

    const addedMargin = calcInitialMargin(sizeUsd, leverage);
    const needed = addedMargin + fees.totalFee;
    if (needed > cashPool + 1e-6) {
      return { next: ledger, result: { ok: false, error: 'Insufficient available equity' } };
    }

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
      singleTierMaxNotionalUsd:
        params.singleTierMaxNotionalUsd !== undefined
          ? storedTierCap
          : existing.singleTierMaxNotionalUsd,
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
    const remainingOldCoins = subtractSizeCoins(existing.sizeCoins, closeCoins, szDecimals);
    const flipCoins = subtractSizeCoins(quantizedCoins, closeCoins, szDecimals);

    if (remainingOldCoins > 0) {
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
    } else if (flipCoins > 0 && flipCoins * executionPrice >= 1) {
      const flipNotional = flipCoins * executionPrice;
      if (flipNotional > tierCap + 1e-6) {
        return {
          next: ledger,
          result: {
            ok: false,
            error: `Flipped position notional exceeds single-tier limit ($${tierCap.toLocaleString('en-US')}) for ${coin}`,
          },
        };
      }
      const bracketCheck = validateBracketPrices(side, executionPrice, tpPrice, slPrice);
      if (!bracketCheck.valid) {
        return { next: ledger, result: { ok: false, error: bracketCheck.error } };
      }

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
        singleTierMaxNotionalUsd: storedTierCap,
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
      consumedQuotes: ledger.consumedQuotes,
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
    orderType: 'market',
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
      consumedQuotes: ledger.consumedQuotes,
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
    marketSingleTierCap?: number | null,
  ) => ActionResult;
  /** Strictly mark-driven liquidation & TP/SL evaluation (P1-06, P1-08) */
  processMarkTick: (
    feed: FeedMode,
    coin: string,
    markPrice: number,
    builderFeeBps: number,
    execQuote?: { bestBid?: number; bestAsk?: number },
  ) => void;
  /** Executable quote matching for passive resting limit orders & pending TP triggers (P1-08, P1-14, P2-08) */
  processQuoteTick: (
    feed: FeedMode,
    coin: string,
    bestBid: number,
    bestAsk: number,
    bidSize?: number,
    askSize?: number,
    builderFeeBps?: number,
    marketSingleTierCap?: number | null,
    quoteTimestamp?: number,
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

const QUOTE_EXCHANGE_FRESHNESS_MS = 30_000;

function isQuoteTimestampFreshForExecution(exchangeTs: number | undefined, nowMs = Date.now()): boolean {
  if (typeof exchangeTs !== 'number' || !Number.isFinite(exchangeTs) || exchangeTs <= 0) {
    return true;
  }
  if (nowMs >= 1_000_000_000_000 && exchangeTs < 100_000_000_000) {
    return true;
  }
  return nowMs - exchangeTs <= QUOTE_EXCHANGE_FRESHNESS_MS;
}

function consumedKey(coin: string, quoteSide: 'bid' | 'ask'): string {
  return `${coin}:${quoteSide}`;
}

function priceKey(price: number): string {
  return String(Number(price.toPrecision(12)));
}

function isSnapshotStaleForSide(
  consumedQuotes: Record<string, ConsumedQuoteEntry>,
  coin: string,
  quoteSide: 'bid' | 'ask',
  snapshotTs: number | undefined,
): boolean {
  if (typeof snapshotTs !== 'number' || !Number.isFinite(snapshotTs) || snapshotTs <= 0) {
    return false;
  }
  const prior = consumedQuotes[consumedKey(coin, quoteSide)];
  return prior !== undefined && snapshotTs < prior.timestamp;
}

/**
 * Reconciles top-of-book BBO vs L2 book levels before sweeping (P1):
 * - BBO newer than L2: use only the BBO top level.
 * - BBO === L2 timestamp: give BBO precedence if price or size differs from levels[0],
 *   keeping only deeper L2 levels strictly worse than BBO price (or replacing levels[0] size).
 * - Identical BBO & L2: preserve the full multi-level ladder.
 */
function reconcileObservedLevels(params: {
  side: Side;
  topQuotePrice: number;
  topQuoteSize?: number;
  quoteTimestamp?: number;
  bookTimestamp?: number;
  oppositeBookLevels?: readonly BookLiquidityLevel[];
  requestedCoins: number;
}): { levels: BookLiquidityLevel[]; effectiveQuoteTs: number | undefined } {
  const {
    side,
    topQuotePrice,
    topQuoteSize,
    quoteTimestamp,
    bookTimestamp,
    oppositeBookLevels,
    requestedCoins,
  } = params;

  const hasQuoteTs = typeof quoteTimestamp === 'number' && Number.isFinite(quoteTimestamp) && quoteTimestamp > 0;
  const hasBookTs = typeof bookTimestamp === 'number' && Number.isFinite(bookTimestamp) && bookTimestamp > 0;
  const bboIsNewerThanBook = hasQuoteTs && hasBookTs && quoteTimestamp > bookTimestamp;
  const equalTs = hasQuoteTs && hasBookTs && quoteTimestamp === bookTimestamp;
  const effectiveQuoteTs = bboIsNewerThanBook
    ? quoteTimestamp
    : (bookTimestamp ?? quoteTimestamp);

  if (bboIsNewerThanBook || oppositeBookLevels === undefined) {
    if (!isFinitePositive(topQuotePrice)) {
      return { levels: [], effectiveQuoteTs };
    }
    if (typeof topQuoteSize === 'number') {
      return {
        levels: topQuoteSize > 0 ? [{ price: topQuotePrice, size: topQuoteSize }] : [],
        effectiveQuoteTs,
      };
    }
    return {
      levels: [{ price: topQuotePrice, size: requestedCoins }],
      effectiveQuoteTs,
    };
  }

  const cleanBook = oppositeBookLevels.filter((lvl) => isFinitePositive(lvl.price) && lvl.size > 0);

  if (equalTs && isFinitePositive(topQuotePrice)) {
    const first = cleanBook[0];
    if (first && first.price === topQuotePrice) {
      if (typeof topQuoteSize === 'number' && topQuoteSize !== first.size) {
        const rest = cleanBook.slice(1);
        const reconciled = topQuoteSize > 0 ? [{ price: topQuotePrice, size: topQuoteSize }, ...rest] : rest;
        return { levels: reconciled, effectiveQuoteTs };
      }
      return { levels: cleanBook, effectiveQuoteTs };
    }

    // Equal timestamp with price disagreement: BBO takes precedence; never book a replaced better L2 price!
    const topSize = typeof topQuoteSize === 'number' ? topQuoteSize : requestedCoins;
    const strictlyWorse = cleanBook.filter((lvl) =>
      side === 'long' ? lvl.price > topQuotePrice : lvl.price < topQuotePrice,
    );
    const reconciled =
      topSize > 0 ? [{ price: topQuotePrice, size: topSize }, ...strictlyWorse] : strictlyWorse;
    return { levels: reconciled, effectiveQuoteTs };
  }

  return { levels: cleanBook, effectiveQuoteTs };
}

function getRemainingObservedLiquidity(
  consumedQuotes: Record<string, ConsumedQuoteEntry>,
  coin: string,
  quoteSide: 'bid' | 'ask',
  snapshotTs: number | undefined,
  price: number,
  reportedSize: number,
  szDecimals: number,
): number {
  if (!Number.isFinite(reportedSize) || reportedSize <= 0) return 0;
  if (typeof snapshotTs !== 'number' || !Number.isFinite(snapshotTs) || snapshotTs <= 0) {
    return reportedSize;
  }
  const prior = consumedQuotes[consumedKey(coin, quoteSide)];
  if (!prior) return reportedSize;
  // Reject ANY older exchange timestamp below the persisted side's timestamp regardless of price (P1-14)
  if (snapshotTs < prior.timestamp) {
    return 0;
  }
  // Newer exchange timestamp resets liquidity for this side
  if (snapshotTs > prior.timestamp) {
    return reportedSize;
  }
  // Equal timestamp: subtract already-consumed quantity at this exact price level (P1-14)
  const alreadyConsumed = prior.byPrice[priceKey(price)] ?? 0;
  if (alreadyConsumed <= 0) return reportedSize;
  return subtractSizeCoins(reportedSize, alreadyConsumed, szDecimals);
}

function withRecordedConsumedLiquidity(
  consumedQuotes: Record<string, ConsumedQuoteEntry>,
  coin: string,
  quoteSide: 'bid' | 'ask',
  snapshotTs: number | undefined,
  price: number,
  filledCoins: number,
  szDecimals: number,
): Record<string, ConsumedQuoteEntry> {
  if (
    typeof snapshotTs !== 'number' ||
    !Number.isFinite(snapshotTs) ||
    snapshotTs <= 0 ||
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(filledCoins) ||
    filledCoins <= 0
  ) {
    return consumedQuotes;
  }
  const key = consumedKey(coin, quoteSide);
  const prior = consumedQuotes[key];
  if (prior && snapshotTs < prior.timestamp) {
    return consumedQuotes;
  }

  const pKey = priceKey(price);
  const baseByPrice: Record<string, number> =
    prior && snapshotTs === prior.timestamp ? { ...prior.byPrice } : {};
  const prevAtPrice = baseByPrice[pKey] ?? 0;
  baseByPrice[pKey] =
    prevAtPrice > 0 ? addSizeCoins(prevAtPrice, filledCoins, szDecimals) : filledCoins;

  const pKeys = Object.keys(baseByPrice);
  if (pKeys.length > 64) {
    const oldestPrice = pKeys[0];
    if (oldestPrice) delete baseByPrice[oldestPrice];
  }

  const nextMap: Record<string, ConsumedQuoteEntry> = {
    ...consumedQuotes,
    [key]: { timestamp: snapshotTs, byPrice: baseByPrice },
  };
  const keys = Object.keys(nextMap);
  if (keys.length > 100) {
    const oldestKey = keys[0];
    if (oldestKey) delete nextMap[oldestKey];
  }
  return nextMap;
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
    const quantizedTp = tp !== null ? quantizePrice(tp, szDecimals) : null;
    const quantizedSl = sl !== null ? quantizePrice(sl, szDecimals) : null;
    const requestedCoins = isFinitePositive(input.executionPrice)
      ? quantizeSize(input.sizeUsd / input.executionPrice, szDecimals)
      : 0;

    // Reconcile BBO quote vs L2 book snapshot (including equal-timestamp conflicts) (P1, P1-14)
    const { levels: reconciledLevels, effectiveQuoteTs } = reconcileObservedLevels({
      side: input.side,
      topQuotePrice: input.executionPrice,
      topQuoteSize: input.executableSize,
      quoteTimestamp: input.quoteTimestamp,
      bookTimestamp: input.bookTimestamp,
      oppositeBookLevels: input.oppositeBookLevels,
      requestedCoins,
    });

    // Re-validate quote exchange observation age and receipt age at submission time (P1-08)
    const nowMs = Date.now();
    if (!isQuoteTimestampFreshForExecution(effectiveQuoteTs, nowMs)) {
      return { ok: false, error: 'Executable quote expired — waiting for fresh quote' };
    }
    if (
      input.quoteReceivedAt !== undefined &&
      (!Number.isFinite(input.quoteReceivedAt) ||
        input.quoteReceivedAt <= 0 ||
        nowMs - input.quoteReceivedAt > QUOTE_EXCHANGE_FRESHNESS_MS)
    ) {
      return { ok: false, error: 'Executable quote expired — waiting for fresh quote' };
    }

    if (
      !isFinitePositive(input.executionPrice) ||
      requestedCoins <= 0 ||
      !isAtLeastMinNotionalUsd(requestedCoins * input.executionPrice)
    ) {
      return { ok: false, error: 'Minimum quantized order size is $1.00' };
    }

    let working = s.accounts[feed];
    const quoteSide: 'bid' | 'ask' = input.side === 'long' ? 'ask' : 'bid';

    // Reject manual Market order against any snapshot older than the persisted side timestamp (P1-14)
    if (isSnapshotStaleForSide(working.consumedQuotes, input.coin, quoteSide, effectiveQuoteTs)) {
      return { ok: false, error: 'Executable quote is older than last filled snapshot — waiting for newer quote' };
    }

    // Apply the shared remaining per-price liquidity filter to every reconciled level (P1-14)
    const eligibleLevels = reconciledLevels
      .map((lvl) => ({
        ...lvl,
        size: getRemainingObservedLiquidity(
          working.consumedQuotes,
          input.coin,
          quoteSide,
          effectiveQuoteTs,
          lvl.price,
          lvl.size,
          szDecimals,
        ),
      }))
      .filter((lvl) => lvl.size > 0);

    if (eligibleLevels.length === 0) {
      return { ok: false, error: 'No remaining executable liquidity at current snapshot — waiting for newer quote' };
    }

    // Plan constituent lot fills and enforce the inclusive $1.00 minimum at 8-decimal integer precision (P2-1, P2)
    const plannedFills: { price: number; coins: number }[] = [];
    let planRemaining = requestedCoins;
    let plannedNotionalScaled = 0;
    for (const level of eligibleLevels) {
      if (planRemaining <= 0) break;
      const sliceCoins = quantizeSize(Math.min(planRemaining, level.size), szDecimals);
      if (sliceCoins <= 0) continue;
      plannedFills.push({ price: level.price, coins: sliceCoins });
      plannedNotionalScaled += toScaledNotional(sliceCoins * level.price);
      planRemaining = subtractSizeCoins(planRemaining, sliceCoins, szDecimals);
    }

    if (plannedFills.length === 0) {
      return { ok: false, error: 'No remaining executable liquidity at current snapshot — waiting for newer quote' };
    }
    if (plannedNotionalScaled < MIN_NOTIONAL_SCALE) {
      return { ok: false, error: 'Minimum quantized order size is $1.00' };
    }

    const safeBuilderBps = clampBuilderFeeBps(input.builderFeeBps);
    let remainingCoins = requestedCoins;
    let filledCoinsTotal = 0;
    let filledNotionalTotal = 0;
    let lastError: string | undefined;

    for (const slice of plannedFills) {
      const { next, result } = executeFillOnLedger(working, {
        coin: input.coin,
        side: input.side,
        sizeCoins: slice.coins,
        leverage: input.leverage,
        maxLeverage,
        szDecimals,
        singleTierMaxNotionalUsd: input.singleTierMaxNotionalUsd,
        executionPrice: slice.price,
        orderType: 'market',
        exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
        builderFeeBps: safeBuilderBps,
        tpPrice: quantizedTp,
        slPrice: quantizedSl,
        skipMinNotionalCheck: true,
      });

      if (!result.ok) {
        lastError = result.error;
        if (filledCoinsTotal === 0) return result;
        break;
      }

      working = {
        ...next,
        consumedQuotes: withRecordedConsumedLiquidity(
          next.consumedQuotes,
          input.coin,
          quoteSide,
          effectiveQuoteTs,
          slice.price,
          slice.coins,
          szDecimals,
        ),
      };
      remainingCoins = subtractSizeCoins(remainingCoins, slice.coins, szDecimals);
      filledCoinsTotal = addSizeCoins(filledCoinsTotal, slice.coins, szDecimals);
      filledNotionalTotal += slice.coins * slice.price;
    }

    if (filledCoinsTotal === 0) {
      return {
        ok: false,
        error: lastError ?? 'No remaining executable liquidity at current snapshot — waiting for newer quote',
      };
    }

    const avgFillPrice = filledNotionalTotal / filledCoinsTotal;
    const isPartial = remainingCoins > 0;
    const message = isPartial
      ? `Filled ${filledCoinsTotal} / ${requestedCoins} ${input.coin} @ $${formatPrice(avgFillPrice, szDecimals)}`
      : `Filled ${input.side.toUpperCase()} ${input.coin} @ $${formatPrice(avgFillPrice, szDecimals)}`;

    const nextAccounts = { ...s.accounts, [feed]: working };
    set(projectActive(s.activeFeed, nextAccounts));
    savePaperAccounts(nextAccounts);
    return {
      ok: true,
      message,
      filledSize: filledCoinsTotal,
      requestedSize: requestedCoins,
      filledNotionalUsd: filledNotionalTotal,
      avgFillPrice,
    };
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
    if (requestedCoins <= 0 || !isAtLeastMinNotionalUsd(requestedCoins * limitPrice)) {
      return { ok: false, error: 'Minimum quantized order size is $1.00' };
    }

    const tp = sanitizeNullablePrice(input.tpPrice);
    const sl = sanitizeNullablePrice(input.slPrice);
    const quantizedTp = tp !== null ? quantizePrice(tp, szDecimals) : null;
    const quantizedSl = sl !== null ? quantizePrice(sl, szDecimals) : null;

    // Detect whether this limit order is immediately marketable using unified helper (P1-14, P2-05)
    // AND re-validate quote observation/receipt freshness at submission time (P1-08):
    // expired executable quotes MUST produce zero immediate fills!
    const nowMs = Date.now();
    const quoteTsToCheck =
      typeof input.quoteTimestamp === 'number' && typeof input.bookTimestamp === 'number'
        ? Math.max(input.quoteTimestamp, input.bookTimestamp)
        : (input.quoteTimestamp ?? input.bookTimestamp);
    const quoteExchFresh = isQuoteTimestampFreshForExecution(quoteTsToCheck, nowMs);
    const quoteRecvFresh =
      input.quoteReceivedAt === undefined ||
      (Number.isFinite(input.quoteReceivedAt) &&
        input.quoteReceivedAt > 0 &&
        nowMs - input.quoteReceivedAt <= QUOTE_EXCHANGE_FRESHNESS_MS);
    const quoteFreshForImmediateFill = quoteExchFresh && quoteRecvFresh;

    const freshExecutableBid = quoteFreshForImmediateFill ? input.executableBid : 0;
    const freshExecutableAsk = quoteFreshForImmediateFill ? input.executableAsk : 0;

    const execPrice =
      input.side === 'long'
        ? (isFinitePositive(freshExecutableAsk) ? freshExecutableAsk : 0)
        : (isFinitePositive(freshExecutableBid) ? freshExecutableBid : 0);

    const isMarketable = isLimitOrderMarketable(
      input.side,
      limitPrice,
      freshExecutableBid,
      freshExecutableAsk,
    );

    const storedTierCap: number | null =
      input.singleTierMaxNotionalUsd === null
        ? null
        : isFinitePositive(input.singleTierMaxNotionalUsd)
          ? input.singleTierMaxNotionalUsd
          : DEFAULT_SINGLE_TIER_MAX_NOTIONAL_USD;

    const tierCap = storedTierCap === null ? Infinity : storedTierCap;

    let working = s.accounts[feed];

    if (isMarketable) {
      // Reconcile L2 book snapshot vs BBO quote (including equal-timestamp conflicts) (P1, P1-14)
      const explicitTopSize =
        input.side === 'long' ? input.executableAskSize : input.executableBidSize;
      const { levels: reconciledLevels, effectiveQuoteTs } = reconcileObservedLevels({
        side: input.side,
        topQuotePrice: execPrice,
        topQuoteSize: explicitTopSize,
        quoteTimestamp: input.quoteTimestamp,
        bookTimestamp: input.bookTimestamp,
        oppositeBookLevels: input.oppositeBookLevels,
        requestedCoins,
      });
      const quoteSide: 'bid' | 'ask' = input.side === 'long' ? 'ask' : 'bid';

      let eligibleLevels: BookLiquidityLevel[];
      if (isSnapshotStaleForSide(working.consumedQuotes, input.coin, quoteSide, effectiveQuoteTs)) {
        // Stale snapshot (< persisted side timestamp): ZERO immediate fills across EVERY depth level (P1-14)
        eligibleLevels = [];
      } else {
        // Filter reconciled levels by limit price & apply unified per-price consumed liquidity guard (P1-14)
        eligibleLevels = reconciledLevels
          .filter(
            (lvl) =>
              lvl.size > 0 &&
              (input.side === 'long' ? lvl.price <= limitPrice : lvl.price >= limitPrice),
          )
          .map((lvl) => ({
            ...lvl,
            size: getRemainingObservedLiquidity(
              working.consumedQuotes,
              input.coin,
              quoteSide,
              effectiveQuoteTs,
              lvl.price,
              lvl.size,
              szDecimals,
            ),
          }))
          .filter((lvl) => lvl.size > 0);
      }

      // Validate brackets against the worst marketable execution price (best quote)
      const firstFillPx = eligibleLevels[0]?.price ?? execPrice;
      const bracketCheck = validateBracketPrices(input.side, firstFillPx, quantizedTp, quantizedSl);
      if (!bracketCheck.valid) {
        return { ok: false, error: bracketCheck.error };
      }

      // Plan constituent lot fills so aggregate >= $1 orders can sweep sub-$1 level slices cleanly (P2-1)
      const plannedFills: { price: number; coins: number }[] = [];
      let planRemaining = requestedCoins;
      for (const level of eligibleLevels) {
        if (planRemaining <= 0) break;
        const sliceCoins = quantizeSize(Math.min(planRemaining, level.size), szDecimals);
        if (sliceCoins <= 0) continue;
        plannedFills.push({ price: level.price, coins: sliceCoins });
        planRemaining = subtractSizeCoins(planRemaining, sliceCoins, szDecimals);
      }

      let remainingCoins = requestedCoins;
      let filledCoinsTotal = 0;

      for (const slice of plannedFills) {
        const { next, result } = executeFillOnLedger(working, {
          coin: input.coin,
          side: input.side,
          sizeCoins: slice.coins,
          leverage,
          maxLeverage,
          szDecimals,
          singleTierMaxNotionalUsd: input.singleTierMaxNotionalUsd,
          executionPrice: slice.price,
          orderType: 'market', // Marketable limit crosses the spread -> taker fee!
          exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
          builderFeeBps,
          tpPrice: quantizedTp,
          slPrice: quantizedSl,
          skipMinNotionalCheck: true,
        });
        if (!result.ok) {
          if (filledCoinsTotal === 0) return result;
          break;
        }
        working = next;
        // Record consumed liquidity at EVERY filled price level onto persisted ledger (P1-14)
        working = {
          ...working,
          consumedQuotes: withRecordedConsumedLiquidity(
            working.consumedQuotes,
            input.coin,
            quoteSide,
            effectiveQuoteTs,
            slice.price,
            slice.coins,
            szDecimals,
          ),
        };
        // Integer-lot subtraction preserves exact lot count (8.3333 - 4 = 4.3333) (P2-02)
        remainingCoins = subtractSizeCoins(remainingCoins, slice.coins, szDecimals);
        filledCoinsTotal = addSizeCoins(filledCoinsTotal, slice.coins, szDecimals);
      }

      // Rest any unfilled residual on the book ONLY if it passes margin, bracket, and tier checks
      let residualCommitted = false;
      if (remainingCoins > 0 && isAtLeastMinNotionalUsd(remainingCoins * limitPrice)) {
        const resBracket = validateBracketPrices(input.side, limitPrice, quantizedTp, quantizedSl);
        const residualUsd = remainingCoins * limitPrice;
        if (resBracket.valid && residualUsd <= tierCap + 1e-6) {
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
              singleTierMaxNotionalUsd: storedTierCap,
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
            residualCommitted = true;
          }
        }
      }

      if (filledCoinsTotal === 0 && !residualCommitted) {
        return { ok: false, error: 'No executable liquidity or margin available at limit price' };
      }

      const nextAccounts = { ...s.accounts, [feed]: working };
      set(projectActive(s.activeFeed, nextAccounts));
      savePaperAccounts(nextAccounts);

      // Derive message strictly from committed outcome (P1-14)
      let message = 'Marketable limit filled immediately at executable quote (taker)';
      if (filledCoinsTotal === 0 && residualCommitted) {
        message = 'No immediate liquidity at quote; resting as passive limit order';
      } else if (residualCommitted) {
        message = 'Marketable limit partially filled at quote; residual resting on book';
      } else if (remainingCoins > 0) {
        message = 'Marketable limit partially filled at available liquidity (unfilled remainder cancelled)';
      }

      return { ok: true, message };
    }

    // Strictly passive resting maker limit order
    const bracketCheck = validateBracketPrices(input.side, limitPrice, quantizedTp, quantizedSl);
    if (!bracketCheck.valid) {
      return { ok: false, error: bracketCheck.error };
    }

    const quantizedNotional = requestedCoins * limitPrice;
    if (quantizedNotional > tierCap + 1e-6) {
      return {
        ok: false,
        error: `Limit order notional exceeds single-tier limit ($${tierCap.toLocaleString('en-US')}) for ${input.coin}`,
      };
    }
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
      singleTierMaxNotionalUsd: storedTierCap,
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
    const { next, result } = closePositionOnLedger(ledger, {
      coin,
      exitPrice,
      exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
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

  reversePosition: (coin, closePrice, openPrice, builderFeeBps, feedArg, marketSingleTierCap) => {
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
    const effectiveTierCap =
      marketSingleTierCap !== undefined ? marketSingleTierCap : pos.singleTierMaxNotionalUsd;

    // Atomic two-leg preflight on an isolated candidate ledger (P1-09, P1-07/P2):
    // Carries instrument's single-tier cap into leg 2; commits ZERO state on rejection!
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
      singleTierMaxNotionalUsd: effectiveTierCap,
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
        error:
          leg2.result.error && leg2.result.error.includes('single-tier')
            ? `${leg2.result.error} (position kept unchanged)`
            : 'Cannot reverse: insufficient post-close equity for opposite leg (position kept unchanged)',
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

    // 3. Mark-driven Take Profit (Market TP):
    // Requires a REAL observed executable exit quote (bestBid for Long, bestAsk for Short) —
    // NEVER substitutes markPrice! If off-screen with no executable quote yet, retain
    // `pendingTpTriggered: true` and fill on the first eligible quote tick (P1-08).
    if (pos.tpPrice !== null) {
      const tpHit = pos.side === 'long' ? markPrice >= pos.tpPrice : markPrice <= pos.tpPrice;
      if (tpHit) {
        const observedExitQuote =
          pos.side === 'long'
            ? isFinitePositive(execQuote?.bestBid)
              ? execQuote.bestBid
              : 0
            : isFinitePositive(execQuote?.bestAsk)
              ? execQuote.bestAsk
              : 0;

        if (observedExitQuote > 0) {
          const { next, result } = closePositionOnLedger(ledger, {
            coin,
            exitPrice: observedExitQuote,
            exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
            builderFeeBps: safeBuilderBps,
            action: 'tp',
          });
          if (result.ok) {
            const nextAccounts = { ...get().accounts, [feed]: next };
            set(projectActive(get().activeFeed, nextAccounts));
            savePaperAccounts(nextAccounts);
          }
        } else if (!pos.pendingTpTriggered) {
          const updatedPos: PaperPosition = { ...pos, pendingTpTriggered: true };
          const nextLedger: PaperAccountLedger = {
            ...ledger,
            positions: { ...ledger.positions, [coin]: updatedPos },
          };
          const nextAccounts = { ...get().accounts, [feed]: nextLedger };
          set(projectActive(get().activeFeed, nextAccounts));
          savePaperAccounts(nextAccounts);
        }
      }
    }
  },

  processQuoteTick: (
    feed,
    coin,
    bestBid,
    bestAsk,
    bidSize,
    askSize,
    builderFeeBps = 0,
    marketSingleTierCap,
    quoteTimestamp,
  ) => {
    const s = get();
    if (feed === 'live' && s.liveExecutionPaused) return;
    if (!isFinitePositive(bestBid) && !isFinitePositive(bestAsk)) return;
    // Reject delayed quotes whose exchange observation timestamp exceeds QUOTE_FRESHNESS_MS (P1-08)
    if (!isQuoteTimestampFreshForExecution(quoteTimestamp)) return;

    let working: PaperAccountLedger = { ...s.accounts[feed] };
    let mutated = false;

    // 1. Execute any off-screen position whose TP was already triggered by markPx once a fresh
    // executable quote arrives on the required side (P1-08)
    const pendingPos = working.positions[coin];
    if (pendingPos?.pendingTpTriggered) {
      const exitPx = pendingPos.side === 'long' ? bestBid : bestAsk;
      const exitSize = pendingPos.side === 'long' ? bidSize : askSize;
      const hasLiquidity = typeof exitSize === 'number' ? Number.isFinite(exitSize) && exitSize > 0 : true;
      if (isFinitePositive(exitPx) && hasLiquidity) {
        const { next, result } = closePositionOnLedger(working, {
          coin,
          exitPrice: exitPx,
          exchangeFeeBps: DEFAULT_EXCHANGE_TAKER_FEE_BPS,
          builderFeeBps: clampBuilderFeeBps(builderFeeBps),
          action: 'tp',
        });
        if (result.ok) {
          working = next;
          mutated = true;
        }
      }
    }

    // 2. Partition buys and sells independently so opposite-side orders NEVER distort price priority (P2-08)
    const matchingLongs = working.openOrders
      .filter((o) => o.coin === coin && o.side === 'long' && isFinitePositive(bestAsk) && bestAsk <= o.limitPrice)
      .sort((a, b) => b.limitPrice - a.limitPrice || a.seq - b.seq);

    const matchingShorts = working.openOrders
      .filter((o) => o.coin === coin && o.side === 'short' && isFinitePositive(bestBid) && bestBid >= o.limitPrice)
      .sort((a, b) => a.limitPrice - b.limitPrice || a.seq - b.seq);

    if (matchingLongs.length === 0 && matchingShorts.length === 0) {
      if (mutated) {
        const nextAccounts = { ...get().accounts, [feed]: working };
        set(projectActive(get().activeFeed, nextAccounts));
        savePaperAccounts(nextAccounts);
      }
      return;
    }

    // Explicit numeric 0 size means ZERO liquidity (never fall back to Infinity!) AND
    // deduplicate consumed liquidity across equivalent L2/BBO timestamps (P1-14 Fix B)
    const askDec = matchingLongs[0]?.szDecimals ?? 4;
    const bidDec = matchingShorts[0]?.szDecimals ?? 4;
    let remainingAskLiquidity =
      typeof askSize === 'number'
        ? getRemainingObservedLiquidity(working.consumedQuotes, coin, 'ask', quoteTimestamp, bestAsk, askSize, askDec)
        : Infinity;
    let remainingBidLiquidity =
      typeof bidSize === 'number'
        ? getRemainingObservedLiquidity(working.consumedQuotes, coin, 'bid', quoteTimestamp, bestBid, bidSize, bidDec)
        : Infinity;

    const updatedOrdersById = new Map<string, PaperLimitOrder | null>();

    const processSideOrders = (orders: readonly PaperLimitOrder[], isLongSide: boolean) => {
      for (const order of orders) {
        const availableLiq = isLongSide ? remainingAskLiquidity : remainingBidLiquidity;
        if (availableLiq <= 0) break;

        // Strictly cap every fill at observed available liquidity — NEVER overfill dust (P1-14)
        const fillCoins =
          availableLiq === Infinity
            ? order.sizeCoins
            : quantizeSize(Math.min(order.sizeCoins, availableLiq), order.szDecimals);
        if (fillCoins <= 0 || !isAtLeastMinNotionalUsd(fillCoins * order.limitPrice)) continue;

        const leftAfterFill = subtractSizeCoins(order.sizeCoins, fillCoins, order.szDecimals);
        const isExactFullFill = leftAfterFill <= 0;
        const isUnrestableDust = !isExactFullFill && !isAtLeastMinNotionalUsd(leftAfterFill * order.limitPrice);

        const fillRatio = isExactFullFill ? 1 : Math.min(1, fillCoins / order.sizeCoins);
        const usedMargin = isExactFullFill ? order.reservedMargin : order.reservedMargin * fillRatio;
        const usedFee = isExactFullFill ? order.reservedFee : order.reservedFee * fillRatio;

        // Carry instrument's single-tier cap across delayed fills & reloads (P1-07/P2)
        const effectiveTierCap =
          marketSingleTierCap !== undefined ? marketSingleTierCap : order.singleTierMaxNotionalUsd;

        // Fill at limitPrice using the order's SNAPSHOTTED maker + builder fee terms (P2-08)
        const { next, result } = executeFillOnLedger(working, {
          coin: order.coin,
          side: order.side,
          sizeCoins: fillCoins,
          leverage: order.leverage,
          maxLeverage: order.maxLeverage,
          szDecimals: order.szDecimals,
          singleTierMaxNotionalUsd: effectiveTierCap,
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
          mutated = true;
          if (isLongSide && remainingAskLiquidity !== Infinity) {
            remainingAskLiquidity = subtractSizeCoins(remainingAskLiquidity, fillCoins, order.szDecimals);
            working = {
              ...working,
              consumedQuotes: withRecordedConsumedLiquidity(
                working.consumedQuotes,
                coin,
                'ask',
                quoteTimestamp,
                bestAsk,
                fillCoins,
                order.szDecimals,
              ),
            };
          } else if (!isLongSide && remainingBidLiquidity !== Infinity) {
            remainingBidLiquidity = subtractSizeCoins(remainingBidLiquidity, fillCoins, order.szDecimals);
            working = {
              ...working,
              consumedQuotes: withRecordedConsumedLiquidity(
                working.consumedQuotes,
                coin,
                'bid',
                quoteTimestamp,
                bestBid,
                fillCoins,
                order.szDecimals,
              ),
            };
          }

          if (isExactFullFill) {
            updatedOrdersById.set(order.id, null);
          } else if (isUnrestableDust) {
            // Cancel sub-$1 dust remainder and refund its unused reserve rather than overfilling (P1-14)
            const unusedMargin = Math.max(0, order.reservedMargin - usedMargin);
            const unusedFee = Math.max(0, order.reservedFee - usedFee);
            working = {
              ...working,
              cashBalance: working.cashBalance + unusedMargin + unusedFee,
            };
            updatedOrdersById.set(order.id, null);
          } else {
            updatedOrdersById.set(order.id, {
              ...order,
              sizeCoins: leftAfterFill,
              sizeUsd: leftAfterFill * order.limitPrice,
              reservedMargin: Math.max(0, order.reservedMargin - usedMargin),
              reservedFee: Math.max(0, order.reservedFee - usedFee),
            });
          }
        } else {
          working = {
            ...working,
            cashBalance: working.cashBalance + order.reservedMargin + order.reservedFee,
          };
          updatedOrdersById.set(order.id, null);
          mutated = true;
        }
      }
    };

    processSideOrders(matchingLongs, true);
    processSideOrders(matchingShorts, false);

    if (!mutated && updatedOrdersById.size === 0) return;

    const finalOrders: PaperLimitOrder[] = [];
    for (const o of working.openOrders) {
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
