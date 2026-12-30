import { create } from 'zustand';
import {
  calcFeeBreakdown,
  calcInitialMargin,
  calcLiquidationPrice,
  calcRealizedPnl,
  clampLeverage,
  DEFAULT_EXCHANGE_MAKER_FEE_BPS,
  DEFAULT_EXCHANGE_TAKER_FEE_BPS,
  type OrderType,
  type Side,
} from './perpMath';

export const STARTING_PAPER_EQUITY = 10_000;
const STORAGE_KEY = 'perpharbor.paper.v1';

export interface PaperPosition {
  coin: string;
  side: Side;
  sizeCoins: number;
  entryPrice: number;
  leverage: number;
  margin: number;
  liqPrice: number;
  tpPrice: number | null;
  slPrice: number | null;
  openedAt: number;
}

export interface PaperLimitOrder {
  id: string;
  coin: string;
  side: Side;
  limitPrice: number;
  sizeUsd: number;
  leverage: number;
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

export interface PlaceMarketOrderInput {
  coin: string;
  side: Side;
  sizeUsd: number;
  leverage: number;
  executionPrice: number;
  builderFeeBps: number;
  tpPrice?: number | null;
  slPrice?: number | null;
}

export interface PlaceLimitOrderInput {
  coin: string;
  side: Side;
  limitPrice: number;
  sizeUsd: number;
  leverage: number;
  builderFeeBps: number;
  tpPrice?: number | null;
  slPrice?: number | null;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

interface PersistedPaperState {
  cashBalance: number;
  positions: Record<string, PaperPosition>;
  openOrders: PaperLimitOrder[];
  tradeHistory: PaperFill[];
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeTrigger(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function loadPaperState(): PersistedPaperState {
  const defaults: PersistedPaperState = {
    cashBalance: STARTING_PAPER_EQUITY,
    positions: {},
    openOrders: [],
    tradeHistory: [],
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedPaperState>;
    return {
      cashBalance:
        typeof parsed.cashBalance === 'number' && Number.isFinite(parsed.cashBalance)
          ? parsed.cashBalance
          : STARTING_PAPER_EQUITY,
      positions:
        parsed.positions && typeof parsed.positions === 'object' ? parsed.positions : {},
      openOrders: Array.isArray(parsed.openOrders) ? parsed.openOrders : [],
      tradeHistory: Array.isArray(parsed.tradeHistory) ? parsed.tradeHistory : [],
    };
  } catch {
    return defaults;
  }
}

function savePaperState(state: PersistedPaperState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

export interface PaperState extends PersistedPaperState {
  selectedLimitPrice: number | null;
  selectedLimitNonce: number;
  setSelectedLimitPrice: (price: number) => void;
  placeMarketOrder: (input: PlaceMarketOrderInput) => ActionResult;
  placeLimitOrder: (input: PlaceLimitOrderInput) => ActionResult;
  cancelOrder: (orderId: string) => void;
  closePosition: (
    coin: string,
    exitPrice: number,
    builderFeeBps: number,
    action?: FillAction,
  ) => ActionResult;
  reversePosition: (coin: string, markPrice: number, builderFeeBps: number) => ActionResult;
  processPriceTick: (coin: string, markPrice: number, builderFeeBps: number) => void;
  resetAccount: () => void;
}

function executeFillOnState(
  state: PersistedPaperState,
  params: {
    coin: string;
    side: Side;
    sizeUsd: number;
    leverage: number;
    executionPrice: number;
    orderType: OrderType;
    builderFeeBps: number;
    tpPrice: number | null;
    slPrice: number | null;
    prefundedAmount?: number;
  },
): { next: PersistedPaperState; result: ActionResult } {
  const { coin, side, executionPrice, orderType, builderFeeBps, tpPrice, slPrice } = params;
  const leverage = clampLeverage(params.leverage);
  const sizeUsd = params.sizeUsd;

  if (!Number.isFinite(executionPrice) || executionPrice <= 0) {
    return { next: state, result: { ok: false, error: 'Waiting for live market price' } };
  }
  if (!Number.isFinite(sizeUsd) || sizeUsd < 1) {
    return { next: state, result: { ok: false, error: 'Minimum order size is $1.00' } };
  }

  const exchangeBps =
    orderType === 'limit' ? DEFAULT_EXCHANGE_MAKER_FEE_BPS : DEFAULT_EXCHANGE_TAKER_FEE_BPS;
  const fees = calcFeeBreakdown(sizeUsd, exchangeBps, builderFeeBps);
  const newSizeCoins = sizeUsd / executionPrice;
  const existing = state.positions[coin];

  const cashPool = state.cashBalance + (params.prefundedAmount ?? 0);
  const nextPositions = { ...state.positions };
  let nextCash = cashPool;
  const fills: PaperFill[] = [];

  if (!existing) {
    const margin = calcInitialMargin(sizeUsd, leverage);
    const needed = margin + fees.totalFee;
    if (needed > cashPool + 1e-6) {
      return { next: state, result: { ok: false, error: 'Insufficient available equity' } };
    }
    nextCash = Math.max(0, cashPool - needed);
    nextPositions[coin] = {
      coin,
      side,
      sizeCoins: newSizeCoins,
      entryPrice: executionPrice,
      leverage,
      margin,
      liqPrice: calcLiquidationPrice(side, executionPrice, leverage),
      tpPrice,
      slPrice,
      openedAt: Date.now(),
    };
    fills.push({
      id: makeId('fill'),
      coin,
      side,
      action: 'open',
      orderType,
      price: executionPrice,
      sizeCoins: newSizeCoins,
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
      return { next: state, result: { ok: false, error: 'Insufficient available equity' } };
    }
    nextCash = Math.max(0, cashPool - needed);
    const totalSize = existing.sizeCoins + newSizeCoins;
    const weightedEntry =
      (existing.entryPrice * existing.sizeCoins + executionPrice * newSizeCoins) / totalSize;
    const totalMargin = existing.margin + addedMargin;
    const effectiveLeverage = Math.max(1, (totalSize * weightedEntry) / Math.max(totalMargin, 1e-6));

    nextPositions[coin] = {
      ...existing,
      sizeCoins: totalSize,
      entryPrice: weightedEntry,
      margin: totalMargin,
      leverage: Math.round(effectiveLeverage * 10) / 10,
      liqPrice: calcLiquidationPrice(side, weightedEntry, effectiveLeverage),
      tpPrice: tpPrice ?? existing.tpPrice,
      slPrice: slPrice ?? existing.slPrice,
    };
    fills.push({
      id: makeId('fill'),
      coin,
      side,
      action: 'add',
      orderType,
      price: executionPrice,
      sizeCoins: newSizeCoins,
      notionalUsd: sizeUsd,
      feeUsd: fees.totalFee,
      builderFeeUsd: fees.builderFee,
      realizedPnl: 0,
      timestamp: Date.now(),
    });
  } else {
    // Opposite side: reduce, close, or flip
    const closeCoins = Math.min(existing.sizeCoins, newSizeCoins);
    const closeRatio = closeCoins / existing.sizeCoins;
    const releasedMargin = existing.margin * closeRatio;
    const closeNotional = closeCoins * executionPrice;
    const closeFees = calcFeeBreakdown(closeNotional, exchangeBps, builderFeeBps);
    const realized = calcRealizedPnl(existing.side, closeCoins, existing.entryPrice, executionPrice);

    nextCash = Math.max(0, cashPool + releasedMargin + realized - closeFees.totalFee);
    const remainingOldCoins = existing.sizeCoins - closeCoins;
    const flipCoins = newSizeCoins - closeCoins;

    if (remainingOldCoins > 1e-9) {
      nextPositions[coin] = {
        ...existing,
        sizeCoins: remainingOldCoins,
        margin: existing.margin - releasedMargin,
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
        realizedPnl: realized,
        timestamp: Date.now(),
      });
    } else if (flipCoins > 1e-9) {
      const flipNotional = flipCoins * executionPrice;
      const flipMargin = calcInitialMargin(flipNotional, leverage);
      const flipFees = calcFeeBreakdown(flipNotional, exchangeBps, builderFeeBps);
      if (flipMargin + flipFees.totalFee > nextCash + 1e-6) {
        // Close existing cleanly if not enough equity to open the flipped remainder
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
          realizedPnl: realized,
          timestamp: Date.now(),
        });
      } else {
        nextCash = Math.max(0, nextCash - flipMargin - flipFees.totalFee);
        nextPositions[coin] = {
          coin,
          side,
          sizeCoins: flipCoins,
          entryPrice: executionPrice,
          leverage,
          margin: flipMargin,
          liqPrice: calcLiquidationPrice(side, executionPrice, leverage),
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
          sizeCoins: newSizeCoins,
          notionalUsd: sizeUsd,
          feeUsd: closeFees.totalFee + flipFees.totalFee,
          builderFeeUsd: closeFees.builderFee + flipFees.builderFee,
          realizedPnl: realized,
          timestamp: Date.now(),
        });
      }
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
        realizedPnl: realized,
        timestamp: Date.now(),
      });
    }
  }

  return {
    next: {
      cashBalance: nextCash,
      positions: nextPositions,
      openOrders: state.openOrders,
      tradeHistory: [...fills, ...state.tradeHistory].slice(0, 200),
    },
    result: { ok: true },
  };
}

const initialPaper = loadPaperState();

export const usePaperStore = create<PaperState>((set, get) => ({
  ...initialPaper,
  selectedLimitPrice: null,
  selectedLimitNonce: 0,

  setSelectedLimitPrice: (price) =>
    set((s) => ({
      selectedLimitPrice: price,
      selectedLimitNonce: s.selectedLimitNonce + 1,
    })),

  placeMarketOrder: (input) => {
    const s = get();
    const { next, result } = executeFillOnState(
      {
        cashBalance: s.cashBalance,
        positions: s.positions,
        openOrders: s.openOrders,
        tradeHistory: s.tradeHistory,
      },
      {
        coin: input.coin,
        side: input.side,
        sizeUsd: input.sizeUsd,
        leverage: input.leverage,
        executionPrice: input.executionPrice,
        orderType: 'market',
        builderFeeBps: input.builderFeeBps,
        tpPrice: sanitizeTrigger(input.tpPrice),
        slPrice: sanitizeTrigger(input.slPrice),
      },
    );
    if (result.ok) {
      set(next);
      savePaperState(next);
    }
    return result;
  },

  placeLimitOrder: (input) => {
    const s = get();
    const leverage = clampLeverage(input.leverage);
    if (!Number.isFinite(input.limitPrice) || input.limitPrice <= 0) {
      return { ok: false, error: 'Enter a valid limit price' };
    }
    if (!Number.isFinite(input.sizeUsd) || input.sizeUsd < 1) {
      return { ok: false, error: 'Minimum order size is $1.00' };
    }

    const reservedMargin = calcInitialMargin(input.sizeUsd, leverage);
    const fees = calcFeeBreakdown(input.sizeUsd, DEFAULT_EXCHANGE_MAKER_FEE_BPS, input.builderFeeBps);
    const totalReserve = reservedMargin + fees.totalFee;
    if (totalReserve > s.cashBalance + 1e-6) {
      return { ok: false, error: 'Insufficient available equity for limit order' };
    }

    const order: PaperLimitOrder = {
      id: makeId('ord'),
      coin: input.coin,
      side: input.side,
      limitPrice: input.limitPrice,
      sizeUsd: input.sizeUsd,
      leverage,
      reservedMargin,
      reservedFee: fees.totalFee,
      tpPrice: sanitizeTrigger(input.tpPrice),
      slPrice: sanitizeTrigger(input.slPrice),
      createdAt: Date.now(),
    };

    const next: PersistedPaperState = {
      cashBalance: Math.max(0, s.cashBalance - totalReserve),
      positions: s.positions,
      openOrders: [order, ...s.openOrders],
      tradeHistory: s.tradeHistory,
    };
    set(next);
    savePaperState(next);
    return { ok: true };
  },

  cancelOrder: (orderId) => {
    const s = get();
    const target = s.openOrders.find((o) => o.id === orderId);
    if (!target) return;
    const next: PersistedPaperState = {
      cashBalance: s.cashBalance + target.reservedMargin + target.reservedFee,
      positions: s.positions,
      openOrders: s.openOrders.filter((o) => o.id !== orderId),
      tradeHistory: s.tradeHistory,
    };
    set(next);
    savePaperState(next);
  },

  closePosition: (coin, exitPrice, builderFeeBps, action = 'close') => {
    const s = get();
    const pos = s.positions[coin];
    if (!pos) return { ok: false, error: 'No open position' };
    if (!Number.isFinite(exitPrice) || exitPrice <= 0) {
      return { ok: false, error: 'Invalid exit price' };
    }

    const notional = pos.sizeCoins * exitPrice;
    const fees = calcFeeBreakdown(notional, DEFAULT_EXCHANGE_TAKER_FEE_BPS, builderFeeBps);
    const realized = calcRealizedPnl(pos.side, pos.sizeCoins, pos.entryPrice, exitPrice);
    const returned = Math.max(0, pos.margin + realized - fees.totalFee);
    const nextPositions = { ...s.positions };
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
      realizedPnl: realized,
      timestamp: Date.now(),
    };

    const next: PersistedPaperState = {
      cashBalance: s.cashBalance + returned,
      positions: nextPositions,
      openOrders: s.openOrders,
      tradeHistory: [fill, ...s.tradeHistory].slice(0, 200),
    };
    set(next);
    savePaperState(next);
    return { ok: true };
  },

  reversePosition: (coin, markPrice, builderFeeBps) => {
    const s = get();
    const pos = s.positions[coin];
    if (!pos) return { ok: false, error: 'No open position to reverse' };
    const notional = pos.sizeCoins * markPrice;
    const oppositeSide: Side = pos.side === 'long' ? 'short' : 'long';

    const closeRes = get().closePosition(coin, markPrice, builderFeeBps, 'close');
    if (!closeRes.ok) return closeRes;

    const refreshed = get();
    const maxAffordableNotional = Math.max(
      0,
      refreshed.cashBalance * pos.leverage * 0.995,
    );
    const openNotional = Math.min(notional, maxAffordableNotional);
    if (openNotional < 1) {
      return { ok: false, error: 'Closed position; insufficient equity to reverse' };
    }

    const openRes = get().placeMarketOrder({
      coin,
      side: oppositeSide,
      sizeUsd: openNotional,
      leverage: pos.leverage,
      executionPrice: markPrice,
      builderFeeBps,
      tpPrice: null,
      slPrice: null,
    });
    if (openRes.ok) {
      // Tag latest fill as 'reverse' for clarity in trade history
      const after = get();
      const [latest, ...rest] = after.tradeHistory;
      if (latest) {
        const updated: PersistedPaperState = {
          cashBalance: after.cashBalance,
          positions: after.positions,
          openOrders: after.openOrders,
          tradeHistory: [{ ...latest, action: 'reverse' }, ...rest],
        };
        set(updated);
        savePaperState(updated);
      }
    }
    return openRes;
  },

  processPriceTick: (coin, markPrice, builderFeeBps) => {
    if (!Number.isFinite(markPrice) || markPrice <= 0) return;
    const s = get();

    // 1. Check resting limit orders for this coin
    const matchingOrders = s.openOrders.filter((o) => {
      if (o.coin !== coin) return false;
      return o.side === 'long' ? markPrice <= o.limitPrice : markPrice >= o.limitPrice;
    });

    if (matchingOrders.length > 0) {
      let working: PersistedPaperState = {
        cashBalance: s.cashBalance,
        positions: s.positions,
        openOrders: s.openOrders.filter((o) => !matchingOrders.some((m) => m.id === o.id)),
        tradeHistory: s.tradeHistory,
      };

      for (const order of matchingOrders) {
        const { next, result } = executeFillOnState(working, {
          coin: order.coin,
          side: order.side,
          sizeUsd: order.sizeUsd,
          leverage: order.leverage,
          executionPrice: order.limitPrice,
          orderType: 'limit',
          builderFeeBps,
          tpPrice: order.tpPrice,
          slPrice: order.slPrice,
          prefundedAmount: order.reservedMargin + order.reservedFee,
        });
        if (result.ok) {
          working = next;
        } else {
          // Refund reserved collateral if fill somehow rejected
          working = {
            ...working,
            cashBalance: working.cashBalance + order.reservedMargin + order.reservedFee,
          };
        }
      }
      set(working);
      savePaperState(working);
    }

    // 2. Check active position liquidation, TP, and SL
    const pos = get().positions[coin];
    if (!pos) return;

    const isLiquidated =
      pos.side === 'long' ? markPrice <= pos.liqPrice : markPrice >= pos.liqPrice;
    if (isLiquidated) {
      get().closePosition(coin, pos.liqPrice, builderFeeBps, 'liquidation');
      return;
    }

    if (pos.tpPrice !== null) {
      const tpHit = pos.side === 'long' ? markPrice >= pos.tpPrice : markPrice <= pos.tpPrice;
      if (tpHit) {
        get().closePosition(coin, pos.tpPrice, builderFeeBps, 'tp');
        return;
      }
    }

    if (pos.slPrice !== null) {
      const slHit = pos.side === 'long' ? markPrice <= pos.slPrice : markPrice >= pos.slPrice;
      if (slHit) {
        get().closePosition(coin, pos.slPrice, builderFeeBps, 'sl');
      }
    }
  },

  resetAccount: () => {
    const fresh: PersistedPaperState = {
      cashBalance: STARTING_PAPER_EQUITY,
      positions: {},
      openOrders: [],
      tradeHistory: [],
    };
    set(fresh);
    savePaperState(fresh);
  },
}));
