import { MAX_CLOCK_LEAD_MS, QUOTE_FRESHNESS_MS as QUOTE_EXCHANGE_FRESHNESS_MS, isExchangeTimestampFresh } from '../adapters/feedTime';
import { create } from 'zustand';
import type { FeedMode, InstrumentRules, MarketTicker, OrderBookSnapshot, TopQuote, VenueId } from '../adapters/types';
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
  isAtLeastMinNotionalUsd,
  instrumentOrderError,
  isLimitOrderMarketable,
  planMarketSweep,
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
const LEGACY_BACKUP_KEY = 'perpharbor.paper.backup.v2';
let sharedStorageEnabled = false;
let lockedKey: string | null = null;

interface PaperScope {
  venue: VenueId;
  coin: string;
  storageKey: string;
}

// v2 held a shared balance with no market attribution. Split its free cash equally
// across represented markets. Margin, fees, fills and consumed depth stay with their coin.
function representedCoins(ledger: PaperAccountLedger) {
  const coins = new Set([
    ...Object.keys(ledger.positions), ...ledger.openOrders.map(o => o.coin),
    ...ledger.tradeHistory.map(f => f.coin), ...Object.keys(ledger.consumedQuotes).map(k => k.slice(0, k.lastIndexOf(':'))),
  ]);
  if (!coins.size) coins.add('BTC');
  return coins;
}

function importLegacyMarket(ledger: PaperAccountLedger, coin: string): PaperAccountLedger {
  const coins = representedCoins(ledger);
  if (!coins.has(coin)) return makeEmptyLedger();
  return {
    cashBalance: ledger.cashBalance / coins.size,
    positions: ledger.positions[coin] ? { [coin]: ledger.positions[coin] } : {},
    openOrders: ledger.openOrders.filter(o => o.coin === coin),
    tradeHistory: ledger.tradeHistory.filter(f => f.coin === coin),
    consumedQuotes: Object.fromEntries(Object.entries(ledger.consumedQuotes).filter(([k]) => k === coin + ':ask' || k === coin + ':bid')),
    orderSeq: ledger.orderSeq,
  };
}

export interface PaperPosition {
  coin: string;
  side: Side;
  sizeCoins: number;
  entryPrice: number;
  leverage: number;
  maxLeverage: number;
  szDecimals: number;
  maintenanceRate?: number;
  /** Instrument single-tier notional cap persisted with the position for Reverse/add (null = uncapped) (P1-07/P2) */
  singleTierMaxNotionalUsd: number | null;
  margin: number;
  liqPrice: number;
  tpPrice: number | null;
  slPrice: number | null;
  /** True when exchange markPrice crossed tpPrice while no fresh executable quote was available (P1-08) */
  pendingTpTriggered?: boolean;
  pendingExit?: 'liquidation' | 'sl' | 'tp';
  lastMarkAt?: number;
  version?: string;
  changedAt?: number;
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
  /** Positive = observed level change, negative = snapshot-only nonce (no proof of replenishment). */
  revisions?: Record<string, number>;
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
  revision?: number;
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
  topQuoteRevision?: number;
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
  topQuoteRevision?: number;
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
  marketSymbol?: string;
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
  const maintenanceRate = isFiniteNonNegative(r.maintenanceRate) && r.maintenanceRate < 1 ? r.maintenanceRate : undefined;
  const liqPrice = calcIsolatedLiquidationPrice({
    maintenanceRate,
    side,
    entryPrice: r.entryPrice,
    sizeCoins: r.sizeCoins,
    isolatedMargin: r.margin,
    maxLeverage,
  });

  const rawTp = sanitizeNullablePrice(r.tpPrice);
  const rawSl = sanitizeNullablePrice(r.slPrice);
  const version = typeof r.version === 'string' && r.version ? r.version : undefined;
  const tpValid = rawTp !== null && (version !== undefined || validateBracketPrices(side, r.entryPrice, rawTp, null).valid);
  const slValid = rawSl !== null && (version !== undefined || validateBracketPrices(side, r.entryPrice, null, rawSl).valid);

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
    maintenanceRate,
    tpPrice: tpValid ? rawTp : null,
    slPrice: slValid ? rawSl : null,
    ...(r.pendingExit === 'liquidation' || r.pendingExit === 'sl' || r.pendingExit === 'tp' ? { pendingExit: r.pendingExit } : {}),
    ...(version ? { version } : {}),
    ...(isFinitePositive(r.changedAt) ? { changedAt: r.changedAt } : {}),
    ...(isFinitePositive(r.lastMarkAt) ? { lastMarkAt: r.lastMarkAt } : {}),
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

function validateLedger(raw: unknown): { ledger: PaperAccountLedger; recovered: boolean; repairedClock?: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ledger: makeEmptyLedger(), recovered: true };
  }
  const obj = raw as Record<string, unknown>;
  let recovered = false;
  let repairedClock = false;
  const latestPlausibleTime = Date.now() + MAX_CLOCK_LEAD_MS;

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

  // Older accounts predate position versions. A recorded fill identifies the last
  // size change even when the position was opened considerably earlier.
  for (const pos of Object.values(positions)) {
    if (pos.version) continue;
    const latest = tradeHistory.find(fill => fill.coin === pos.coin && fill.timestamp >= pos.openedAt);
    if (latest) {
      pos.version = latest.id;
      pos.changedAt = latest.timestamp;
    }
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
        for (const [pKey, qty] of Object.entries(e.byPrice as Record<string, unknown>)) {
          const parsedPx = Number(pKey);
          if (isFinitePositive(parsedPx) && isFinitePositive(qty)) {
            cleanByPrice[priceKey(parsedPx)] = qty;
          } else {
            entryHadBadPrice = true;
          }
        }
        if (entryHadBadPrice) recovered = true;
        const revisions = e.revisions && typeof e.revisions === 'object'
          ? Object.fromEntries(Object.entries(e.revisions).filter(([price, rev]) => Object.hasOwn(cleanByPrice, price) && Number.isSafeInteger(rev)))
          : undefined;
        const future = e.timestamp > latestPlausibleTime;
        repairedClock ||= future;
        consumedQuotes[k] = {
          ...(revisions ? { revisions } : {}),
          // Older releases could persist the exchange time of an invalid future BBO.
          // Keep the per-price debit and allow a fresh, validated book to set the next time.
          timestamp: future ? 1 : e.timestamp,
          ...(future && !revisions ? { revisions: {} } : {}),
          byPrice: cleanByPrice,
        };
      } else if (
        // Legacy migration: { exchangeTs, price, consumedCoins }
        isFinitePositive(e.exchangeTs) &&
        isFinitePositive(e.price) &&
        isFinitePositive(e.consumedCoins)
      ) {
        const future = e.exchangeTs > latestPlausibleTime;
        repairedClock ||= future;
        consumedQuotes[k] = {
          timestamp: future ? 1 : e.exchangeTs,
          ...(future ? { revisions: {} } : {}),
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
    recovered, repairedClock,
  };
}

function blockedAccounts() {
  const empty = () => ({ ...makeEmptyLedger(), cashBalance: 0 });
  return { live: empty(), demo: empty() };
}

export function loadPaperAccountsFromStorage(scope?: PaperScope | null): {
  accounts: Record<FeedMode, PaperAccountLedger>;
  storageRecovered: boolean;
  repairedClock?: boolean;
} {
  const defaults: Record<FeedMode, PaperAccountLedger> = {
    live: makeEmptyLedger(),
    demo: makeEmptyLedger(),
  };

  if (typeof window === 'undefined') {
    return { accounts: defaults, storageRecovered: false };
  }

  try {
    let raw = window.localStorage.getItem(scope?.storageKey ?? PAPER_STORAGE_KEY);
    const legacy = raw === null && scope?.venue === 'hyperliquid';
    if (legacy) {
      raw = window.localStorage.getItem(LEGACY_BACKUP_KEY);
      if (raw === null) {
        raw = window.localStorage.getItem(PAPER_STORAGE_KEY);
        if (raw !== null) {
          try { window.localStorage.setItem(LEGACY_BACKUP_KEY, raw); }
          catch { /* the original v2 key is still available */ }
        }
      }
    }
    if (raw === null) {
      return { accounts: defaults, storageRecovered: false };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { accounts: scope ? blockedAccounts() : defaults, storageRecovered: true };
    }
    const env = parsed as Record<string, unknown>;
    if (env.version !== PAPER_SCHEMA_VERSION || !env.accounts || typeof env.accounts !== 'object') {
      return { accounts: scope ? blockedAccounts() : defaults, storageRecovered: true };
    }

    const rawAccounts = env.accounts as Record<string, unknown>;
    const liveRes = validateLedger(rawAccounts.live);
    const demoRes = validateLedger(rawAccounts.demo);

    return {
      accounts: {
        live: legacy ? importLegacyMarket(liveRes.ledger, scope.coin) : liveRes.ledger,
        demo: legacy ? importLegacyMarket(demoRes.ledger, scope.coin) : demoRes.ledger,
      },
      storageRecovered: liveRes.recovered || demoRes.recovered,
      repairedClock: !legacy && (liveRes.repairedClock || demoRes.repairedClock),
    };
  } catch {
    return { accounts: scope ? blockedAccounts() : defaults, storageRecovered: true };
  }
}

// Called under the account lock after validating the whole envelope. Repair only
// the affected entries so every unrelated persisted field retains its original value.
function repairFutureQuoteTimes(key: string, accounts: Record<FeedMode, PaperAccountLedger>) {
  const serialized = window.localStorage.getItem(key);
  if (!serialized) return;
  const envelope = JSON.parse(serialized);
  let changed = false;
  for (const feed of ['live', 'demo'] as const) {
    for (const [side, entry] of Object.entries(accounts[feed].consumedQuotes)) {
      const raw = envelope.accounts[feed].consumedQuotes?.[side];
      if (entry.timestamp === 1 && raw && (raw.timestamp ?? raw.exchangeTs) !== 1) {
        envelope.accounts[feed].consumedQuotes[side] = entry;
        changed = true;
      }
    }
  }
  if (changed) window.localStorage.setItem(key, JSON.stringify(envelope));
}

function savePaperAccounts(accounts: Record<FeedMode, PaperAccountLedger>, scope: PaperScope | null): void {
  if (typeof window === 'undefined') return;
  const key = scope?.storageKey ?? PAPER_STORAGE_KEY;
  if (sharedStorageEnabled && lockedKey !== key) throw Error('Paper transaction requires the account lock');
  const envelope: PersistedPaperEnvelope = { version: PAPER_SCHEMA_VERSION, accounts,
    ...(scope?.venue === 'lighter' ? { marketSymbol: scope.coin } : {}) };
  window.localStorage.setItem(key, JSON.stringify(envelope));
  if (usePaperStore.getState().storageError) usePaperStore.setState({ storageError: null });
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
    rules?: InstrumentRules;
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
      maintenanceRate: params.rules?.maintenanceRate,
      singleTierMaxNotionalUsd: storedTierCap,
      margin,
      liqPrice: calcIsolatedLiquidationPrice({
        maintenanceRate: params.rules?.maintenanceRate,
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
        maintenanceRate: params.rules?.maintenanceRate ?? existing?.maintenanceRate,
        side,
        entryPrice: weightedEntry,
        sizeCoins: totalSize,
        isolatedMargin: totalMargin,
        maxLeverage: effectiveMaxLev,
      }),
      tpPrice: mergedTp,
      slPrice: mergedSl,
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
          maintenanceRate: params.rules?.maintenanceRate ?? existing?.maintenanceRate,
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
        maintenanceRate: params.rules?.maintenanceRate,
        singleTierMaxNotionalUsd: storedTierCap,
        margin: flipMargin,
        liqPrice: calcIsolatedLiquidationPrice({
          maintenanceRate: params.rules?.maintenanceRate ?? existing?.maintenanceRate,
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

  const changed = nextPositions[coin];
  const fill = fills[0];
  if (changed && fill) nextPositions[coin] = { ...changed, version: fill.id, changedAt: fill.timestamp };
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
    quantity?: number;
  },
): { next: PaperAccountLedger; result: ActionResult } {
  const { coin, exitPrice, exchangeFeeBps, builderFeeBps, action } = params;
  const pos = ledger.positions[coin];
  if (!pos) return { next: ledger, result: { ok: false, error: 'No open position' } };
  if (!isFinitePositive(exitPrice)) {
    return { next: ledger, result: { ok: false, error: 'Invalid exit price' } };
  }

  const quantity = params.quantity ?? pos.sizeCoins;
  const marginReleased = pos.margin * (quantity / pos.sizeCoins);
  const notional = quantity * exitPrice;
  const fees = calcFeeBreakdown(notional, exchangeFeeBps, builderFeeBps);
  const settlement = settleIsolatedClose({
    side: pos.side,
    closedSizeCoins: quantity,
    entryPrice: pos.entryPrice,
    exitPrice,
    marginReleased,
    exchangeFeeBps,
    builderFeeBps,
  });

  const nextPositions = { ...ledger.positions };
  const remaining = subtractSizeCoins(pos.sizeCoins, quantity, pos.szDecimals);
  if (!remaining) delete nextPositions[coin];
  else nextPositions[coin] = { ...pos, sizeCoins: remaining, margin: pos.margin - marginReleased };

  const fill: PaperFill = {
    id: makeId('fill'),
    coin,
    side: pos.side,
    action,
    orderType: 'market',
    price: exitPrice,
    sizeCoins: quantity,
    notionalUsd: notional,
    feeUsd: fees.totalFee,
    builderFeeUsd: fees.builderFee,
    realizedPnl: settlement.realizedPnl,
    timestamp: Date.now(),
  };

  if (remaining) nextPositions[coin] = { ...nextPositions[coin]!, version: fill.id, changedAt: fill.timestamp };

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

type PositionIntent = Pick<PaperPosition, 'version' | 'openedAt' | 'side'>;

function positionChanged(position: PaperPosition, intended?: PositionIntent): boolean {
  return intended !== undefined && (position.side !== intended.side || position.openedAt !== intended.openedAt ||
    position.version !== intended.version);
}

export interface PaperState {
  scope: PaperScope | null;
  instrument: MarketTicker | undefined;
  bookTime: number;
  depth: OrderBookSnapshot | null;
  quote: TopQuote | null;
  storageError: string | null;
  selectMarket: (venue: VenueId, coin: string, feed: FeedMode, instrument?: MarketTicker) => void;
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
    intended?: PositionIntent,
  ) => ActionResult;
  reversePosition: (
    coin: string,
    closePrice: number,
    openPrice: number,
    builderFeeBps: number,
    feed?: FeedMode,
    marketSingleTierCap?: number | null,
    intended?: PositionIntent,
  ) => ActionResult;
  /** Strictly mark-driven liquidation & TP/SL evaluation (P1-06, P1-08) */
  processMarkTick: (
    feed: FeedMode,
    coin: string,
    markPrice: number,
    builderFeeBps: number,
    execQuote?: { bestBid?: number; bestAsk?: number },
    observedAt?: number,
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
    revisions?: Pick<TopQuote, 'bidRevision' | 'askRevision'>,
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

function isQuoteTimestampFreshForExecution(timestamp: number | undefined, now = Date.now()): boolean {
  return timestamp === undefined || isExchangeTimestampFresh(timestamp, now);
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
interface ObservedDepth {
  side: Side;
  topQuotePrice: number;
  topQuoteSize?: number;
  quoteTimestamp?: number;
  topQuoteRevision?: number;
  bookTimestamp?: number;
  oppositeBookLevels?: readonly BookLiquidityLevel[];
  requestedCoins: number;
}

function reconcileObservedLevels(params: ObservedDepth): { levels: BookLiquidityLevel[]; effectiveQuoteTs: number | undefined } {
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
        levels: topQuoteSize > 0 ? [{ price: topQuotePrice, revision: params.topQuoteRevision, size: topQuoteSize }] : [],
        effectiveQuoteTs,
      };
    }
    return {
      levels: [{ price: topQuotePrice, revision: params.topQuoteRevision, size: requestedCoins }],
      effectiveQuoteTs,
    };
  }

  const cleanBook = oppositeBookLevels.filter((lvl) => isFinitePositive(lvl.price) && lvl.size > 0);

  if (equalTs && isFinitePositive(topQuotePrice)) {
    const first = cleanBook[0];
    if (first && first.price === topQuotePrice) {
      if (typeof topQuoteSize === 'number' && topQuoteSize !== first.size) {
        const rest = cleanBook.slice(1);
        const reconciled = topQuoteSize > 0 ? [{ price: topQuotePrice, revision: params.topQuoteRevision, size: topQuoteSize }, ...rest] : rest;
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
      topSize > 0 ? [{ price: topQuotePrice, revision: params.topQuoteRevision, size: topSize }, ...strictlyWorse] : strictlyWorse;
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
  revision?: number,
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
  if (revision !== undefined) {
    // An unrelated book delta does not replenish this price.
    const priorNonce = Math.abs(prior.revisions?.[priceKey(price)] ?? 0);
    if (revision > priorNonce) return reportedSize;
  } else if (!prior.revisions && snapshotTs > prior.timestamp) {
    return reportedSize;
  }
  // Equal timestamp: subtract already-consumed quantity at this exact price level (P1-14)
  const alreadyConsumed = prior.byPrice[priceKey(price)] ?? 0;
  if (alreadyConsumed <= 0) return reportedSize;
  return subtractSizeCoins(reportedSize, alreadyConsumed, szDecimals);
}

export function remainingMarketDepth(
  depth: ObservedDepth,
  consumedQuotes: Record<string, ConsumedQuoteEntry>,
  coin: string,
  szDecimals: number,
) {
  const { levels, effectiveQuoteTs } = reconcileObservedLevels(depth);
  const quoteSide = depth.side === 'long' ? 'ask' : 'bid';
  return {
    effectiveQuoteTs,
    levels: levels.map(({ price, size, revision }) => ({
      price, revision,
      size: getRemainingObservedLiquidity(consumedQuotes, coin, quoteSide, effectiveQuoteTs, price, size, szDecimals, revision),
    })).filter((level) => level.size > 0),
  };
}

function withRecordedConsumedLiquidity(
  consumedQuotes: Record<string, ConsumedQuoteEntry>,
  coin: string,
  quoteSide: 'bid' | 'ask',
  snapshotTs: number | undefined,
  price: number,
  filledCoins: number,
  szDecimals: number,
  revision?: number,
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
    prior && (revision !== undefined || prior.revisions || snapshotTs === prior.timestamp) ? { ...prior.byPrice } : {};
  const previousRevision = prior?.revisions?.[pKey] ?? 0;
  const revisions = revision === undefined ? prior?.revisions : {
    ...prior?.revisions,
    [pKey]: Math.abs(revision) >= Math.abs(previousRevision) ? revision : previousRevision,
  };
  const sameLevel = revision === undefined || revision <= Math.abs(previousRevision);
  const prevAtPrice = sameLevel ? (baseByPrice[pKey] ?? 0) : 0;
  baseByPrice[pKey] =
    prevAtPrice > 0 ? addSizeCoins(prevAtPrice, filledCoins, szDecimals) : filledCoins;

  const nextMap: Record<string, ConsumedQuoteEntry> = {
    ...consumedQuotes,
    [key]: { timestamp: snapshotTs, byPrice: baseByPrice, ...(revisions ? { revisions } : {}) },
  };
  const keys = Object.keys(nextMap);
  if (keys.length > 100) {
    const oldestKey = keys[0];
    if (oldestKey) delete nextMap[oldestKey];
  }
  return nextMap;
}

function sweepPosition(
  state: PaperState, ledger: PaperAccountLedger, position: PaperPosition, builderFeeBps: number,
  action: FillAction, marketSingleTierCap = position.singleTierMaxNotionalUsd,
): { next: PaperAccountLedger; result: ActionResult } {
  const { coin, szDecimals } = position;
  const book = state.depth;
  const reject = (error: string) => ({ next: ledger, result: { ok: false, error } });
  if (!book || book.coin !== coin || book.timestamp !== state.bookTime) return reject('Waiting for current executable depth');
  const sell = position.side === 'long';
  const levels = sell ? book.bids : book.asks;
  const quote = state.quote?.coin === coin ? state.quote : null;
  const top = levels[0];
  const depth = {
    side: sell ? 'short' as const : 'long' as const,
    topQuotePrice: quote ? (sell ? quote.bestBid : quote.bestAsk) : top?.price ?? 0,
    topQuoteSize: quote ? (sell ? quote.bestBidSize : quote.bestAskSize) : top?.size,
    topQuoteRevision: sell ? quote?.bidRevision : quote?.askRevision,
    quoteTimestamp: quote?.timestamp, bookTimestamp: book.timestamp,
    oppositeBookLevels: levels, requestedCoins: position.sizeCoins,
  };
  const received = quote && ((sell ? quote.bidReceivedAt : quote.askReceivedAt) ?? quote.receivedAt);
  if (quote && quote.timestamp >= book.timestamp && (!depth.topQuotePrice || !depth.topQuoteSize ||
      quote.timestamp > Date.now() + MAX_CLOCK_LEAD_MS || (received != null && Date.now() - received > QUOTE_EXCHANGE_FRESHNESS_MS)))
    return reject('Waiting for executable exit depth');
  const available = remainingMarketDepth(depth, ledger.consumedQuotes, coin, szDecimals);
  const plan = planMarketSweep(available.levels, position.sizeCoins, szDecimals);
  if (!plan.fills.length) return reject('No remaining executable exit depth');
  const exchangeFeeBps = state.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS;
  let next = ledger;
  for (const { price, coins } of plan.fills) {
    const fill = action === 'reverse'
      ? executeFillOnLedger(next, { coin, side: depth.side, sizeCoins: coins, leverage: position.leverage,
          maxLeverage: position.maxLeverage, szDecimals, singleTierMaxNotionalUsd: marketSingleTierCap,
          rules: state.instrument?.rules, executionPrice: price, orderType: 'market', exchangeFeeBps,
          builderFeeBps, tpPrice: null, slPrice: null, explicitAction: 'reverse', skipMinNotionalCheck: true })
      : closePositionOnLedger(next, { coin, quantity: coins, exitPrice: price, exchangeFeeBps, builderFeeBps, action });
    if (!fill.result.ok) return { next: ledger, result: fill.result };
    next = { ...fill.next, consumedQuotes: withRecordedConsumedLiquidity(fill.next.consumedQuotes, coin,
      sell ? 'bid' : 'ask', available.effectiveQuoteTs, price, coins, szDecimals,
      available.levels.find(l => l.price === price)?.revision) };
  }
  return { next, result: { ok: true, filledSize: plan.sizeCoins, requestedSize: position.sizeCoins,
    avgFillPrice: plan.notionalUsd / plan.sizeCoins, message: `Closed ${plan.sizeCoins} of ${position.sizeCoins} ${coin}` } };
}

function paperScope(venue: VenueId, coin: string, feed: FeedMode, marketId?: number): PaperScope {
  let id = encodeURIComponent(coin);
  if (venue === 'lighter' && feed === 'live') {
    const archived = marketId === undefined && /^(.*) \[#(\d+)\]$/.exec(coin);
    if (archived) return { venue, coin: archived[1]!, storageKey: 'perpharbor.paper.v3.lighter.' + archived[2] };
    const mapping = `perpharbor.market.lighter.id.${id}`;
    id = marketId === undefined ? `pending-${id}` : String(marketId);
    try {
      if (marketId !== undefined) localStorage.setItem(mapping, id);
      else {
        const previous = localStorage.getItem(mapping);
        if (previous !== null && /^\d+$/.test(previous)) id = previous;
      }
    } catch { /* the live market ID still scopes the in-memory account */ }
  }
  const suffix = venue === 'lighter' && feed === 'demo' ? '.demo' : '';
  return { venue, coin, storageKey: `perpharbor.paper.v3.${venue}.${id}${suffix}` };
}

export function savedPaperMarkets(venue: VenueId, feed: FeedMode, directory: Record<string, MarketTicker> = {}): string[] {
  const coins = new Set<string>();
  if (venue === 'hyperliquid') {
    try {
      const legacy = localStorage.getItem(LEGACY_BACKUP_KEY) ?? localStorage.getItem(PAPER_STORAGE_KEY);
      if (legacy !== null) {
        const ledger = validateLedger(JSON.parse(legacy)?.accounts?.[feed]);
        if (!ledger.recovered) for (const coin of representedCoins(ledger.ledger)) coins.add(coin);
      }
    } catch { /* An unreadable legacy ledger must not hide independent v3 accounts. */ }
  }
  try {
    const prefix = 'perpharbor.paper.v3.' + venue + '.';
    const mapping = 'perpharbor.market.lighter.id.';
    const keys = Object.keys(localStorage);
    const symbols = new Map<string, string>();
    if (venue === 'lighter' && feed === 'live') {
      for (const key of keys.filter(k => k.startsWith(mapping)))
        symbols.set(localStorage.getItem(key)!, decodeURIComponent(key.slice(mapping.length)));
    }
    for (const key of keys.filter(k => k.startsWith(prefix))) {
      const suffix = key.slice(prefix.length);
      if (venue === 'hyperliquid') coins.add(decodeURIComponent(suffix));
      else if (feed === 'demo' && suffix.endsWith('.demo')) coins.add(decodeURIComponent(suffix.slice(0, -5)));
      else if (feed === 'live' && /^\d+$/.test(suffix)) {
        const coin = symbols.get(suffix);
        if (coin && (!directory[coin] || directory[coin]?.marketId === Number(suffix))) coins.add(coin);
        else {
          // A symbol can be relisted under a new ID. Keep the old native ledger addressable.
          let name = coin ?? 'Market';
          try {
            const saved = JSON.parse(localStorage.getItem(key)!);
            name = saved.marketSymbol ?? Object.keys(saved.accounts.live.positions)[0] ??
              saved.accounts.live.openOrders[0]?.coin ?? saved.accounts.live.tradeHistory[0]?.coin ?? name;
          } catch { /* Damaged accounts remain discoverable by ID. */ }
          coins.add(`${name} [#${suffix}]`);
        }
      }
    }
  } catch { /* The account loader reports unavailable storage. */ }
  return [...coins].sort();
}

function executionBlocked(s: PaperState, feed: FeedMode, coin: string): boolean {
  if (s.scope && (coin !== s.scope.coin || feed !== s.activeFeed)) return true;
  return (feed === 'live' && s.liveExecutionPaused) || Boolean(s.scope && (
    !s.bookTime || Date.now() - s.bookTime > QUOTE_EXCHANGE_FRESHNESS_MS ||
    s.bookTime > Date.now() + MAX_CLOCK_LEAD_MS || !s.instrument
  ));
}

const bootData = loadPaperAccountsFromStorage();

export const usePaperStore = create<PaperState>((set, get) => ({
  scope: null,
  instrument: undefined,
  bookTime: 0, depth: null, quote: null, storageError: null,
  selectMarket: (venue, coin, feed, instrument) => {
    const previous = get();
    if (previous.scope?.venue === venue && previous.scope.coin === coin && previous.activeFeed === feed &&
        previous.instrument?.marketId === instrument?.marketId) {
      if (previous.instrument !== instrument) set({ instrument });
      return;
    }
    const scope = paperScope(venue, coin, feed, instrument?.marketId);
    if (previous.scope?.storageKey === scope.storageKey && previous.activeFeed === feed) {
      set({ scope, instrument });
      return;
    }
    const loaded = loadPaperAccountsFromStorage(scope);
    set({ scope, instrument, bookTime: 0, depth: null, quote: null, storageError: null, pendingLimitSelection: null, activeFeed: feed,
      liveExecutionPaused: feed === 'live', storageRecovered: loaded.storageRecovered,
      ...projectActive(feed, loaded.accounts) });
    if (loaded.repairedClock && sharedStorageEnabled) void transactPaper(() => {});
  },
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
    if (executionBlocked(s, feed, input.coin)) {
      return { ok: false, error: 'Paper execution needs a fresh order book for the selected market' };
    }

    const maxLeverage = s.instrument?.maxLeverage ?? (isFinitePositive(input.maxLeverage) ? input.maxLeverage : 40);
    const szDecimals = s.instrument?.szDecimals ?? (isFiniteNonNegative(input.szDecimals) ? Math.floor(input.szDecimals) : 4);
    const tp = sanitizeNullablePrice(input.tpPrice);
    const sl = sanitizeNullablePrice(input.slPrice);
    const quantizedTp = tp !== null ? quantizePrice(tp, szDecimals, s.instrument?.rules?.priceDecimals) : null;
    const quantizedSl = sl !== null ? quantizePrice(sl, szDecimals, s.instrument?.rules?.priceDecimals) : null;
    const requestedCoins = isFinitePositive(input.executionPrice)
      ? quantizeSize(input.sizeUsd / input.executionPrice, szDecimals)
      : 0;

    const rulesError = instrumentOrderError(s.instrument?.rules, requestedCoins, input.executionPrice, false);
    if (rulesError) return { ok: false, error: rulesError };

    // Reconcile BBO quote vs L2 book snapshot (including equal-timestamp conflicts) (P1, P1-14)
    const { levels, effectiveQuoteTs } = remainingMarketDepth({
      side: input.side,
      topQuotePrice: input.executionPrice,
      topQuoteSize: input.executableSize,
      topQuoteRevision: input.topQuoteRevision,
      quoteTimestamp: input.quoteTimestamp,
      bookTimestamp: input.bookTimestamp,
      oppositeBookLevels: input.oppositeBookLevels,
      requestedCoins,
    }, s.accounts[feed].consumedQuotes, input.coin, szDecimals);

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

    // Validate price & lot count before sweeping; enforce the inclusive $1.00 minimum
    // on the actual multi-level executable aggregate notional below (P2)
    if (!isFinitePositive(input.executionPrice) || requestedCoins <= 0) {
      return { ok: false, error: 'Minimum quantized order size is $1.00' };
    }

    let working = s.accounts[feed];
    const quoteSide: 'bid' | 'ask' = input.side === 'long' ? 'ask' : 'bid';

    // Reject manual Market order against any snapshot older than the persisted side timestamp (P1-14)
    if (isSnapshotStaleForSide(working.consumedQuotes, input.coin, quoteSide, effectiveQuoteTs)) {
      return { ok: false, error: 'Executable quote is older than last filled snapshot — waiting for newer quote' };
    }

    const { fills: plannedFills, meetsMinimum } = planMarketSweep(levels, requestedCoins, szDecimals);
    if (plannedFills.length === 0) {
      return { ok: false, error: 'No remaining executable liquidity at current snapshot — waiting for newer quote' };
    }
    if (!meetsMinimum) {
      return { ok: false, error: 'Minimum quantized order size is $1.00' };
    }

    const safeBuilderBps = clampBuilderFeeBps(input.builderFeeBps);
    let remainingCoins = requestedCoins;
    let filledCoinsTotal = 0;
    let filledNotionalTotal = 0;

    for (const slice of plannedFills) {
      const { next, result } = executeFillOnLedger(working, {
        rules: s.instrument?.rules,
        coin: input.coin,
        side: input.side,
        sizeCoins: slice.coins,
        leverage: input.leverage,
        maxLeverage,
        szDecimals,
        singleTierMaxNotionalUsd: input.singleTierMaxNotionalUsd,
        executionPrice: slice.price,
        orderType: 'market',
        exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
        builderFeeBps: safeBuilderBps,
        // Attach the requested brackets once the final position entry is known.
        tpPrice: null,
        slPrice: null,
        skipMinNotionalCheck: true,
      });

      if (!result.ok) {
        if (filledCoinsTotal === 0) return result;
        break;
      }

      // A dust reversal may only close the old position. Count the recorded fill.
      const fill = next.tradeHistory[0]!;
      working = {
        ...next,
        consumedQuotes: withRecordedConsumedLiquidity(
          next.consumedQuotes,
          input.coin,
          quoteSide,
          effectiveQuoteTs,
          fill.price,
          fill.sizeCoins,
          szDecimals,
          levels.find(level => level.price === fill.price)?.revision,
        ),
      };
      remainingCoins = subtractSizeCoins(remainingCoins, fill.sizeCoins, szDecimals);
      filledCoinsTotal = addSizeCoins(filledCoinsTotal, fill.sizeCoins, szDecimals);
      filledNotionalTotal += fill.notionalUsd;
    }

    if (!isAtLeastMinNotionalUsd(filledNotionalTotal)) {
      return { ok: false, error: 'Minimum quantized order size is $1.00' };
    }

    const position = working.positions[input.coin];
    if (position?.side === input.side && (quantizedTp !== null || quantizedSl !== null)) {
      const brackets = validateBracketPrices(input.side, position.entryPrice, quantizedTp, quantizedSl);
      if (!brackets.valid) return { ok: false, error: brackets.error };
      working.positions[input.coin] = {
        ...position,
        tpPrice: quantizedTp ?? position.tpPrice,
        slPrice: quantizedSl ?? position.slPrice,
      };
    }

    const avgFillPrice = filledNotionalTotal / filledCoinsTotal;
    const isPartial = remainingCoins > 0;
    const message = isPartial
      ? `Filled ${filledCoinsTotal} / ${requestedCoins} ${input.coin} @ $${formatPrice(avgFillPrice, szDecimals, s.instrument?.rules?.priceDecimals)}`
      : `Filled ${input.side.toUpperCase()} ${input.coin} @ $${formatPrice(avgFillPrice, szDecimals, s.instrument?.rules?.priceDecimals)}`;

    const nextAccounts = { ...s.accounts, [feed]: working };
    savePaperAccounts(nextAccounts, s.scope);
    set(projectActive(s.activeFeed, nextAccounts));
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
    if (executionBlocked(s, feed, input.coin)) {
      return { ok: false, error: 'Paper execution needs a fresh order book for the selected market' };
    }

    const maxLeverage = s.instrument?.maxLeverage ?? (isFinitePositive(input.maxLeverage) ? input.maxLeverage : 40);
    const szDecimals = s.instrument?.szDecimals ?? (isFiniteNonNegative(input.szDecimals) ? Math.floor(input.szDecimals) : 4);
    const leverage = clampLeverage(input.leverage, maxLeverage);
    const limitPrice = quantizePrice(input.limitPrice, szDecimals, s.instrument?.rules?.priceDecimals);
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
    const quantizedTp = tp !== null ? quantizePrice(tp, szDecimals, s.instrument?.rules?.priceDecimals) : null;
    const quantizedSl = sl !== null ? quantizePrice(sl, szDecimals, s.instrument?.rules?.priceDecimals) : null;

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

    const rulesError = instrumentOrderError(s.instrument?.rules, requestedCoins, limitPrice, !isMarketable);
    if (rulesError) return { ok: false, error: rulesError };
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
        topQuoteRevision: input.topQuoteRevision,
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
              lvl.revision,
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
          rules: s.instrument?.rules,
          coin: input.coin,
          side: input.side,
          sizeCoins: slice.coins,
          leverage,
          maxLeverage,
          szDecimals,
          singleTierMaxNotionalUsd: input.singleTierMaxNotionalUsd,
          executionPrice: slice.price,
          orderType: 'market', // Marketable limit crosses the spread -> taker fee!
          exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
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
            eligibleLevels.find(level => level.price === slice.price)?.revision,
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
        if (!instrumentOrderError(s.instrument?.rules, remainingCoins, limitPrice) && resBracket.valid && residualUsd <= tierCap + 1e-6) {
          const reservedMargin = calcInitialMargin(residualUsd, leverage);
          const makerFees = calcFeeBreakdown(residualUsd, (s.instrument?.rules?.makerFeeBps ?? DEFAULT_EXCHANGE_MAKER_FEE_BPS), builderFeeBps);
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
              exchangeMakerFeeBps: (s.instrument?.rules?.makerFeeBps ?? DEFAULT_EXCHANGE_MAKER_FEE_BPS),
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
      savePaperAccounts(nextAccounts, s.scope);
      set(projectActive(s.activeFeed, nextAccounts));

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
    const makerFees = calcFeeBreakdown(quantizedNotional, (s.instrument?.rules?.makerFeeBps ?? DEFAULT_EXCHANGE_MAKER_FEE_BPS), builderFeeBps);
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
      exchangeMakerFeeBps: (s.instrument?.rules?.makerFeeBps ?? DEFAULT_EXCHANGE_MAKER_FEE_BPS),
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
    savePaperAccounts(nextAccounts, s.scope);
    set(projectActive(s.activeFeed, nextAccounts));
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
    savePaperAccounts(nextAccounts, s.scope);
    set(projectActive(s.activeFeed, nextAccounts));
  },

  closePosition: (coin, exitPrice, builderFeeBps, action = 'close', feedArg, intended) => {
    const s = get();
    const feed = feedArg ?? s.activeFeed;
    if (executionBlocked(s, feed, coin)) {
      return { ok: false, error: 'Paper execution needs a fresh order book for the selected market' };
    }

    const ledger = s.accounts[feed];
    const pos = ledger.positions[coin];
    if (pos && positionChanged(pos, intended)) return { ok: false, error: 'Position changed. Review it before submitting again.' };
    if (!pos) return { ok: false, error: 'No open position' };
    const { next, result } = s.scope ? sweepPosition(s, ledger, pos, clampBuilderFeeBps(builderFeeBps), action) : closePositionOnLedger(ledger, {
      coin,
      exitPrice,
      exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
      builderFeeBps: clampBuilderFeeBps(builderFeeBps),
      action,
    });

    if (result.ok) {
      const nextAccounts = { ...s.accounts, [feed]: next };
      savePaperAccounts(nextAccounts, s.scope);
      set(projectActive(s.activeFeed, nextAccounts));
    }
    return result;
  },

  reversePosition: (coin, closePrice, openPrice, builderFeeBps, feedArg, marketSingleTierCap, intended) => {
    const s = get();
    const feed = feedArg ?? s.activeFeed;
    if (executionBlocked(s, feed, coin)) {
      return { ok: false, error: 'Paper execution needs a fresh order book for the selected market' };
    }

    const ledger = s.accounts[feed];
    const pos = ledger.positions[coin];
    if (pos && positionChanged(pos, intended)) return { ok: false, error: 'Position changed. Review it before submitting again.' };
    if (!pos) return { ok: false, error: 'No open position to reverse' };
    if (!isFinitePositive(closePrice) || !isFinitePositive(openPrice)) {
      return { ok: false, error: 'Waiting for executable market quote to reverse' };
    }

    const rulesError = instrumentOrderError(s.instrument?.rules, pos.sizeCoins, openPrice, false);
    if (rulesError) return { ok: false, error: rulesError };
    const safeBuilderBps = clampBuilderFeeBps(builderFeeBps);
    const oppositeSide: Side = pos.side === 'long' ? 'short' : 'long';
    const effectiveTierCap =
      marketSingleTierCap !== undefined ? marketSingleTierCap : pos.singleTierMaxNotionalUsd;

    // Atomic two-leg preflight on an isolated candidate ledger (P1-09, P1-07/P2):
    // Carries instrument's single-tier cap into leg 2; commits ZERO state on rejection!
    const leg1 = s.scope ? sweepPosition(s, ledger, pos, safeBuilderBps, 'close') : closePositionOnLedger(ledger, {
      coin,
      exitPrice: closePrice,
      exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
      builderFeeBps: safeBuilderBps,
      action: 'close',
    });
    if (!leg1.result.ok) return leg1.result;

    if (s.scope && leg1.result.filledSize !== pos.sizeCoins) return { ok: false, error: 'Insufficient depth to reverse the entire position' };
    const leg2 = s.scope ? sweepPosition(s, leg1.next, pos, safeBuilderBps, 'reverse', effectiveTierCap) : executeFillOnLedger(leg1.next, {
      rules: s.instrument?.rules,
      coin,
      side: oppositeSide,
      sizeCoins: pos.sizeCoins,
      leverage: pos.leverage,
      maxLeverage: pos.maxLeverage,
      szDecimals: pos.szDecimals,
      singleTierMaxNotionalUsd: effectiveTierCap,
      executionPrice: openPrice,
      orderType: 'market',
      exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
      builderFeeBps: safeBuilderBps,
      tpPrice: null,
      slPrice: null,
      explicitAction: 'reverse',
    });

    if (s.scope && leg2.result.ok && leg2.result.filledSize !== pos.sizeCoins)
      return { ok: false, error: 'Insufficient depth for the opposite leg' };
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
    savePaperAccounts(nextAccounts, s.scope);
    set(projectActive(s.activeFeed, nextAccounts));
    return { ok: true, message: `Reversed ${coin} to ${oppositeSide.toUpperCase()}` };
  },

  processMarkTick: (feed, coin, markPrice, builderFeeBps, execQuote, observedAt = Date.now()) => {
    const s = get();
    if (executionBlocked(s, feed, coin)) return;
    if (!isFinitePositive(markPrice)) return;

    const ledger = s.accounts[feed];
    const pos = ledger.positions[coin];
    if (!pos) return;

    const safeBuilderBps = clampBuilderFeeBps(builderFeeBps);
    if (s.scope) {
      if (!isExchangeTimestampFresh(observedAt) || observedAt <= (pos.changedAt ?? pos.openedAt) || observedAt <= (pos.lastMarkAt ?? 0)) return;
      const below = (price: number) => pos.side === 'long' ? markPrice <= price : markPrice >= price;
      const triggered = below(pos.liqPrice) ? 'liquidation' : pos.pendingExit ??
        (pos.slPrice && below(pos.slPrice) ? 'sl' :
          pos.tpPrice && (pos.side === 'long' ? markPrice >= pos.tpPrice : markPrice <= pos.tpPrice) ? 'tp' : undefined);
      const version = triggered && triggered !== pos.pendingExit ? makeId('risk') : pos.version;
      const marked = { ...pos, version, lastMarkAt: observedAt, pendingExit: triggered, pendingTpTriggered: triggered === 'tp' };
      const candidate = { ...ledger, positions: { ...ledger.positions, [coin]: marked } };
      const next = triggered ? sweepPosition(s, candidate, marked, safeBuilderBps, triggered).next : candidate;
      const accounts = { ...s.accounts, [feed]: next };
      savePaperAccounts(accounts, s.scope);
      set(projectActive(s.activeFeed, accounts));
      return;
    }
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
        exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
        builderFeeBps: safeBuilderBps,
        action: 'liquidation',
      });
      if (result.ok) {
        const nextAccounts = { ...get().accounts, [feed]: next };
        savePaperAccounts(nextAccounts, s.scope);
        set(projectActive(get().activeFeed, nextAccounts));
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
          exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
          builderFeeBps: safeBuilderBps,
          action: 'sl',
        });
        if (result.ok) {
          const nextAccounts = { ...get().accounts, [feed]: next };
          savePaperAccounts(nextAccounts, s.scope);
          set(projectActive(get().activeFeed, nextAccounts));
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
            exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
            builderFeeBps: safeBuilderBps,
            action: 'tp',
          });
          if (result.ok) {
            const nextAccounts = { ...get().accounts, [feed]: next };
            savePaperAccounts(nextAccounts, s.scope);
            set(projectActive(get().activeFeed, nextAccounts));
          }
        } else if (!pos.pendingTpTriggered) {
          const updatedPos: PaperPosition = { ...pos, pendingTpTriggered: true };
          const nextLedger: PaperAccountLedger = {
            ...ledger,
            positions: { ...ledger.positions, [coin]: updatedPos },
          };
          const nextAccounts = { ...get().accounts, [feed]: nextLedger };
          savePaperAccounts(nextAccounts, s.scope);
          set(projectActive(get().activeFeed, nextAccounts));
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
    revisions,
  ) => {
    const s = get();
    if (executionBlocked(s, feed, coin)) return;
    if (!isFinitePositive(bestBid) && !isFinitePositive(bestAsk)) return;
    // Reject delayed quotes whose exchange observation timestamp exceeds QUOTE_FRESHNESS_MS (P1-08)
    if (!isQuoteTimestampFreshForExecution(quoteTimestamp)) return;

    let working: PaperAccountLedger = { ...s.accounts[feed] };
    let mutated = false;

    // 1. Execute any off-screen position whose TP was already triggered by markPx once a fresh
    // executable quote arrives on the required side (P1-08)
    const pendingPos = working.positions[coin];
    if (s.scope && pendingPos && (pendingPos.pendingExit || pendingPos.pendingTpTriggered)) {
      const fill = sweepPosition(s, working, pendingPos, clampBuilderFeeBps(builderFeeBps), pendingPos.pendingExit ?? 'tp');
      if (fill.result.ok) { working = fill.next; mutated = true; }
    } else if (pendingPos?.pendingTpTriggered) {
      const exitPx = pendingPos.side === 'long' ? bestBid : bestAsk;
      const exitSize = pendingPos.side === 'long' ? bidSize : askSize;
      const hasLiquidity = typeof exitSize === 'number' ? Number.isFinite(exitSize) && exitSize > 0 : true;
      if (isFinitePositive(exitPx) && hasLiquidity) {
        const { next, result } = closePositionOnLedger(working, {
          coin,
          exitPrice: exitPx,
          exchangeFeeBps: (s.instrument?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS),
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
        savePaperAccounts(nextAccounts, s.scope);
        set(projectActive(get().activeFeed, nextAccounts));
      }
      return;
    }

    // Explicit numeric 0 size means ZERO liquidity (never fall back to Infinity!) AND
    // deduplicate consumed liquidity across equivalent L2/BBO timestamps (P1-14 Fix B)
    const askDec = matchingLongs[0]?.szDecimals ?? 4;
    const bidDec = matchingShorts[0]?.szDecimals ?? 4;
    let remainingAskLiquidity =
      typeof askSize === 'number'
        ? getRemainingObservedLiquidity(working.consumedQuotes, coin, 'ask', quoteTimestamp, bestAsk, askSize, askDec, revisions?.askRevision)
        : Infinity;
    let remainingBidLiquidity =
      typeof bidSize === 'number'
        ? getRemainingObservedLiquidity(working.consumedQuotes, coin, 'bid', quoteTimestamp, bestBid, bidSize, bidDec, revisions?.bidRevision)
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
        const isUnrestableDust = !isExactFullFill && (!isAtLeastMinNotionalUsd(leftAfterFill * order.limitPrice) || Boolean(instrumentOrderError(s.instrument?.rules, leftAfterFill, order.limitPrice)));

        const fillRatio = isExactFullFill ? 1 : Math.min(1, fillCoins / order.sizeCoins);
        const usedMargin = isExactFullFill ? order.reservedMargin : order.reservedMargin * fillRatio;
        const usedFee = isExactFullFill ? order.reservedFee : order.reservedFee * fillRatio;

        // Carry instrument's single-tier cap across delayed fills & reloads (P1-07/P2)
        const effectiveTierCap =
          marketSingleTierCap !== undefined ? marketSingleTierCap : order.singleTierMaxNotionalUsd;

        // Fill at limitPrice using the order's SNAPSHOTTED maker + builder fee terms (P2-08)
        const { next, result } = executeFillOnLedger(working, {
          rules: s.instrument?.rules,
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
                revisions?.askRevision,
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
                revisions?.bidRevision,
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
    savePaperAccounts(nextAccounts, s.scope);
    set(projectActive(get().activeFeed, nextAccounts));
  },

  resetAccount: (feedArg) => {
    const s = get();
    const feed = feedArg ?? s.activeFeed;
    const nextAccounts = { ...s.accounts, [feed]: makeEmptyLedger() };
    savePaperAccounts(nextAccounts, s.scope);
    set(projectActive(s.activeFeed, nextAccounts));
  },

  reloadFromStorage: () => {
    const loaded = loadPaperAccountsFromStorage(get().scope);
    const activeFeed = get().activeFeed;
    set({
      storageRecovered: loaded.storageRecovered,
      ...projectActive(activeFeed, loaded.accounts),
    });
  },
}));


// All terminal actions and automatic fills enter through this boundary. The callback
// runs synchronously under the origin-wide Web Lock, including its durable commit.
export function connectPaperStorage() {
  sharedStorageEnabled = true;
  const refresh = (event: StorageEvent) => {
    const paper = usePaperStore.getState();
    if (event.storageArea === localStorage && (!event.key || event.key === paper.scope?.storageKey))
      paper.reloadFromStorage();
  };
  window.addEventListener('storage', refresh);
  return () => { window.removeEventListener('storage', refresh); sharedStorageEnabled = false; };
}

export async function transactPaper(operation: () => void, stillCurrent = () => true): Promise<void> {
  const initial = usePaperStore.getState();
  if (!sharedStorageEnabled) { operation(); return; }
  const key = initial.scope?.storageKey;
  if (!key) return;
  const fail = (storageError: string) => usePaperStore.setState({ storageError });
  if (!navigator.locks) {
    fail('Paper changes require a browser with Web Locks on a secure connection.');
    return;
  }
  try {
    await navigator.locks.request(key, () => {
      const current = usePaperStore.getState();
      if (current.scope !== initial.scope || current.activeFeed !== initial.activeFeed || !stillCurrent()) return;
      const loaded = loadPaperAccountsFromStorage(current.scope);
      if (loaded.storageRecovered) {
        usePaperStore.setState({ storageRecovered: true, storageError: 'Account data could not be fully read. Paper changes are blocked. The original data is retained.' });
        return;
      }
      usePaperStore.setState(projectActive(current.activeFeed, loaded.accounts));
      lockedKey = key;
      try {
        if (loaded.repairedClock) repairFutureQuoteTimes(key, loaded.accounts);
        operation();
      } finally { lockedKey = null; }
    });
  } catch {
    fail('Paper change could not be saved to browser storage. The action was not confirmed.');
  }
}
