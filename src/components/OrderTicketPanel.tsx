import { VENUES } from '../adapters/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import { brandConfig } from '../config/brand.config';
import {
  calcOrderPreview,
  calcUnrealizedPnl,
  DEFAULT_EXCHANGE_MAKER_FEE_BPS,
  DEFAULT_EXCHANGE_TAKER_FEE_BPS,
  formatPrice,
  formatUsd,
  isLimitOrderMarketable,
  quantizePrice,
  instrumentOrderError,
  quantizeSize,
  solveMaxAffordableOrder,
  validateBracketPrices,
  type OrderType,
  type Side,
} from '../engine/perpMath';
import { remainingMarketDepth, transactPaper, usePaperStore } from '../engine/paperStore';
import { useBrandStore } from '../store/brandStore';
import { isExchangeTimestampFresh, QUOTE_FRESHNESS_MS, useMarketStore } from '../store/marketStore';
import type { OrderBookSnapshot, TopQuote } from '../adapters';

function resolveFreshExecutableQuotes(
  coin: string,
  topQuote: TopQuote | null,
  orderBook: OrderBookSnapshot | null,
  nowMs: number,
) {
  const activeTopQuote = topQuote && topQuote.coin === coin ? topQuote : null;
  const activeBook = orderBook && orderBook.coin === coin ? orderBook : null;

  // Strictly observed executable quotes — NEVER fall back to markPrice, NEVER fall back to an
  // older L2 book when a newer BBO withdrew a side, AND reject expired exchange/receipt timestamps (P1-05, P1-08)
  const useTopQuote =
    activeTopQuote !== null && (!activeBook || activeTopQuote.timestamp >= activeBook.timestamp);

  const topExchFresh =
    activeTopQuote !== null && isExchangeTimestampFresh(activeTopQuote.timestamp, nowMs, QUOTE_FRESHNESS_MS);
  const topAskRecvFresh =
    activeTopQuote !== null &&
    (activeTopQuote.askReceivedAt !== undefined
      ? activeTopQuote.askReceivedAt > 0 && nowMs - activeTopQuote.askReceivedAt <= QUOTE_FRESHNESS_MS
      : activeTopQuote.receivedAt === undefined ||
        (activeTopQuote.receivedAt > 0 && nowMs - activeTopQuote.receivedAt <= QUOTE_FRESHNESS_MS));
  const topBidRecvFresh =
    activeTopQuote !== null &&
    (activeTopQuote.bidReceivedAt !== undefined
      ? activeTopQuote.bidReceivedAt > 0 && nowMs - activeTopQuote.bidReceivedAt <= QUOTE_FRESHNESS_MS
      : activeTopQuote.receivedAt === undefined ||
        (activeTopQuote.receivedAt > 0 && nowMs - activeTopQuote.receivedAt <= QUOTE_FRESHNESS_MS));

  const bookExchFresh =
    activeBook !== null && isExchangeTimestampFresh(activeBook.timestamp, nowMs, QUOTE_FRESHNESS_MS);

  const bestAsk = useTopQuote
    ? topExchFresh && topAskRecvFresh && activeTopQuote.bestAsk > 0
      ? activeTopQuote.bestAsk
      : 0
    : activeBook
      ? bookExchFresh
        ? (activeBook.asks[0]?.price ?? 0)
        : 0
      : 0;

  const bestBid = useTopQuote
    ? topExchFresh && topBidRecvFresh && activeTopQuote.bestBid > 0
      ? activeTopQuote.bestBid
      : 0
    : activeBook
      ? bookExchFresh
        ? (activeBook.bids[0]?.price ?? 0)
        : 0
      : 0;

  const bestAskSize = useTopQuote
    ? bestAsk > 0
      ? activeTopQuote.bestAskSize
      : 0
    : bestAsk > 0
      ? activeBook?.asks[0]?.size
      : 0;

  const bestBidSize = useTopQuote
    ? bestBid > 0
      ? activeTopQuote.bestBidSize
      : 0
    : bestBid > 0
      ? activeBook?.bids[0]?.size
      : 0;

  const askReceivedAt = useTopQuote
    ? (activeTopQuote.askReceivedAt ?? activeTopQuote.receivedAt)
    : undefined;
  const bidReceivedAt = useTopQuote
    ? (activeTopQuote.bidReceivedAt ?? activeTopQuote.receivedAt)
    : undefined;

  const effectiveSnapshotTs = useTopQuote
    ? activeTopQuote.timestamp
    : activeBook?.timestamp;

  return {
    activeTopQuote,
    activeBook: bookExchFresh ? activeBook : null,
    bestAsk,
    bestBid,
    bestAskSize,
    bestBidSize,
    askReceivedAt,
    bidReceivedAt,
    quoteTimestamp: activeTopQuote?.timestamp,
    bookTimestamp: activeBook?.timestamp,
    effectiveSnapshotTs,
  };
}

type SizeUnit = 'usd' | 'coin';

const QUICK_USD_CHIPS: { label: string; value: number }[] = [
  { label: '$100', value: 100 },
  { label: '$250', value: 250 },
  { label: '$500', value: 500 },
  { label: '$1K', value: 1000 },
  { label: '$2.5K', value: 2500 },
];

const SLIDER_STOPS = [0, 25, 50, 75, 100] as const;

interface OrderTicketPanelProps {
  initialSide?: Side;
  initialSideNonce?: number;
}

export function OrderTicketPanel({ initialSide, initialSideNonce }: OrderTicketPanelProps = {}) {
  const venue = useMarketStore(s => s.venue);
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const markets = useMarketStore((s) => s.markets);
  const orderBook = useMarketStore((s) => s.orderBook);
  const topQuote = useMarketStore((s) => s.topQuote);
  const quotesByCoin = useMarketStore((s) => s.quotesByCoin);
  const builderFeeBps = useBrandStore(s => venue === 'lighter' ? 0 : s.builderFeeBps);

  const archived = useMarketStore(s => s.status === 'archived');
  const activeFeed = usePaperStore((s) => s.activeFeed);
  const liveExecutionPaused = usePaperStore((s) => s.liveExecutionPaused);
  const consumedQuotes = usePaperStore((s) => s.accounts[s.activeFeed].consumedQuotes);
  const cashBalance = usePaperStore((s) => s.cashBalance);
  const positions = usePaperStore((s) => s.positions);
  const openOrders = usePaperStore((s) => s.openOrders);
  const pendingLimitSelection = usePaperStore((s) => s.pendingLimitSelection);
  const consumeLimitSelection = usePaperStore((s) => s.consumeLimitSelection);
  const placeMarketOrder = usePaperStore((s) => s.placeMarketOrder);
  const placeLimitOrder = usePaperStore((s) => s.placeLimitOrder);
  const resetAccount = usePaperStore((s) => s.resetAccount);

  const [side, setSide] = useState<Side>(initialSide ?? 'long');
  const [orderType, setOrderType] = useState<OrderType>('market');
  const [sizeUnit, setSizeUnit] = useState<SizeUnit>('usd');
  const [sizeInput, setSizeInput] = useState<string>('1000');
  const [activePct, setActivePct] = useState<number | null>(null);
  const [limitPriceInput, setLimitPriceInput] = useState<string>('');
  const [leverage, setLeverage] = useState<number>(10);
  const [tpslExpanded, setTpslExpanded] = useState<boolean>(false);
  const [tpInput, setTpInput] = useState<string>('');
  const [slInput, setSlInput] = useState<string>('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const selection = `${venue}:${activeFeed}:${activeCoin}`;
  const prevCoinRef = useRef(selection);

  // Sync side when mobile sticky Long/Short bar triggers a trade handoff
  useEffect(() => {
    if (initialSide && initialSideNonce !== undefined) {
      setSide(initialSide);
    }
  }, [initialSide, initialSideNonce]);

  const market = markets[activeCoin];
  const maxLeverage = Math.min(50, market?.maxLeverage ?? 40);
  const szDecimals = market?.szDecimals ?? 4;
  const singleTierMaxNotionalUsd = market?.singleTierMaxNotionalUsd;
  const lastPrice = market?.lastPrice ?? market?.markPrice ?? 0;

  const effectiveTopQuote =
    (topQuote && topQuote.coin === activeCoin ? topQuote : quotesByCoin[activeCoin]) ?? null;
  const resolvedQuotes = resolveFreshExecutableQuotes(
    activeCoin,
    effectiveTopQuote,
    orderBook,
    Date.now(),
  );
  const {
    bestAsk,
    bestBid,
    bestAskSize,
    bestBidSize,
    activeBook: previewActiveBook,
    quoteTimestamp: previewQuoteTs,
    bookTimestamp: previewBookTs,
  } = resolvedQuotes;

  const marketExecPrice = side === 'long' ? bestAsk : bestBid;
  const missingExecutableSide = orderType === 'market' && marketExecPrice <= 0;

  // Clamp leverage when switching to lower-maxLeverage coin
  useEffect(() => {
    if (leverage > maxLeverage) {
      setLeverage(maxLeverage);
    }
  }, [maxLeverage, leverage]);

  // Clear coin-specific fields ONLY on genuine coin change (never on initial remount on mobile!) (P2-03)
  useEffect(() => {
    if (prevCoinRef.current !== selection) {
      prevCoinRef.current = selection;
      setLimitPriceInput('');
      setTpInput('');
      setSlInput('');
      setActivePct(null);
      setFeedback(null);
    }
  }, [selection]);

  // Consume symbol-scoped click-to-limit selection once (works across Desktop & Mobile tab transitions) (P2-03)
  useEffect(() => {
    if (pendingLimitSelection && pendingLimitSelection.coin === activeCoin) {
      setOrderType('limit');
      setLimitPriceInput(String(pendingLimitSelection.price));
      consumeLimitSelection(pendingLimitSelection.nonce);
    }
  }, [pendingLimitSelection, activeCoin, consumeLimitSelection]);

  const executionPrice = useMemo(() => {
    if (orderType === 'limit') {
      const parsed = parseFloat(limitPriceInput);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : marketExecPrice;
    }
    return marketExecPrice;
  }, [orderType, limitPriceInput, marketExecPrice]);

  const sizeUsd = useMemo(() => {
    const raw = parseFloat(sizeInput);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    if (sizeUnit === 'usd') return raw;
    return executionPrice > 0 ? raw * executionPrice : 0;
  }, [sizeInput, sizeUnit, executionPrice]);

  // Derived dual-field display strings (editing either Notional USD or Qty Coin syncs immediately)
  const usdFieldValue = useMemo(() => {
    if (sizeUnit === 'usd') return sizeInput;
    if (sizeUsd <= 0) return '';
    return Number(sizeUsd.toFixed(2)).toString();
  }, [sizeUnit, sizeInput, sizeUsd]);

  const coinFieldValue = useMemo(() => {
    if (sizeUnit === 'coin') return sizeInput;
    if (sizeUsd <= 0 || executionPrice <= 0) return '';
    // Use exact executable floored lot quantization matching preview & submission (v0.2 UI P2-2)
    const coins = quantizeSize(sizeUsd / executionPrice, szDecimals);
    return coins > 0 ? coins.toString() : '0';
  }, [sizeUnit, sizeInput, sizeUsd, executionPrice, szDecimals]);

  const activePosition = positions[activeCoin] ?? null;

  // Compute reconciled executable opposite-side depth for Market preview so multi-level
  // buy/sell orders crossing $1.00 at level 2 match paperStore's exact sweep minimum (P2)
  const previewExecutableLevels = useMemo(() => {
    if (orderType !== 'market' || marketExecPrice <= 0) return undefined;
    const oppositeBookLevels = side === 'long' ? previewActiveBook?.asks : previewActiveBook?.bids;
    const requestedCoins = quantizeSize(sizeUsd / marketExecPrice, szDecimals);
    const { levels } = remainingMarketDepth({
      side,
      topQuotePrice: marketExecPrice,
      topQuoteSize: side === 'long' ? bestAskSize : bestBidSize,
      topQuoteRevision: side === 'long' ? effectiveTopQuote?.askRevision : effectiveTopQuote?.bidRevision,
      quoteTimestamp: previewQuoteTs,
      bookTimestamp: previewActiveBook ? previewBookTs : undefined,
      oppositeBookLevels,
      requestedCoins,
    }, consumedQuotes, activeCoin, szDecimals);
    return levels;
  }, [
    orderType,
    side,
    marketExecPrice,
    bestAskSize,
    bestBidSize,
    previewActiveBook,
    effectiveTopQuote,
    previewQuoteTs,
    previewBookTs,
    consumedQuotes,
    activeCoin,
    sizeUsd,
    szDecimals,
  ]);

  const preview = useMemo(
    () =>
      calcOrderPreview({
        rules: market?.rules,
        side,
        orderType,
        sizeUsd,
        leverage,
        maxLeverage,
        szDecimals,
        executionPrice,
        executableBid: bestBid,
        executableAsk: bestAsk,
        executableLevels: previewExecutableLevels,
        builderFeeBps,
        availableEquity: cashBalance,
        singleTierMaxNotionalUsd,
        existingPosition: activePosition,
      }),
    [
      market?.rules,
      side,
      orderType,
      sizeUsd,
      leverage,
      maxLeverage,
      szDecimals,
      executionPrice,
      bestBid,
      bestAsk,
      previewExecutableLevels,
      builderFeeBps,
      cashBalance,
      singleTierMaxNotionalUsd,
      activePosition,
    ],
  );

  // Live inline TP/SL bracket validation (P1-08)
  const parsedTp = tpInput.trim() ? parseFloat(tpInput) : null;
  const parsedSl = slInput.trim() ? parseFloat(slInput) : null;
  const bracketEntry = preview.entryPrice > 0 ? preview.entryPrice : executionPrice;
  const bracketValidation = useMemo(() => {
    if (parsedTp === null && parsedSl === null) return { valid: true };
    if (parsedTp !== null && (!Number.isFinite(parsedTp) || parsedTp <= 0)) {
      return { valid: false, error: 'Take Profit must be a positive price' };
    }
    if (parsedSl !== null && (!Number.isFinite(parsedSl) || parsedSl <= 0)) {
      return { valid: false, error: 'Stop Loss must be a positive price' };
    }
    if (bracketEntry <= 0) return { valid: true };
    return validateBracketPrices(side, bracketEntry, parsedTp, parsedSl);
  }, [side, bracketEntry, parsedTp, parsedSl]);

  const totalEquity = useMemo(() => {
    let eq = cashBalance;
    for (const pos of Object.values(positions)) {
      const px = markets[pos.coin]?.markPrice ?? pos.entryPrice;
      const uPnl = calcUnrealizedPnl(pos.side, pos.sizeCoins, pos.entryPrice, px);
      eq += pos.margin + uPnl;
    }
    for (const ord of openOrders) {
      eq += ord.reservedMargin + ord.reservedFee;
    }
    return eq;
  }, [cashBalance, positions, openOrders, markets]);

  // Exact fee- and step-aware sizing solver using unified marketability check (P2-05)
  const handleQuickPct = (pct: number) => {
    setActivePct(pct > 0 ? pct : null);
    if (pct <= 0) {
      setSizeInput('0');
      return;
    }
    if (executionPrice <= 0) return;

    const quantizedLimit = orderType === 'limit' ? quantizePrice(executionPrice, szDecimals, market?.rules?.priceDecimals) : executionPrice;
    const crossingLimit =
      orderType === 'limit' && isLimitOrderMarketable(side, quantizedLimit, bestBid, bestAsk);
    const exchangeFeeBps =
      orderType === 'limit' && !crossingLimit
        ? (market?.rules?.makerFeeBps ?? DEFAULT_EXCHANGE_MAKER_FEE_BPS)
        : (market?.rules?.takerFeeBps ?? DEFAULT_EXCHANGE_TAKER_FEE_BPS);
    const effectiveExecPrice = crossingLimit ? marketExecPrice : quantizedLimit;

    // If reducing an existing opposite-side position with low cash, convert target coins
    // using the EXACT same price basis submission divides by (limitPrice for Limit, quote for Market) (P2-05)
    const usdPriceBasis = orderType === 'limit' ? quantizedLimit : effectiveExecPrice;
    if (
      (orderType === 'market' || crossingLimit) &&
      activePosition &&
      activePosition.side !== side &&
      cashBalance < 1
    ) {
      const reduceCoins = (activePosition.sizeCoins * pct) / 100;
      const reduceUsd = reduceCoins * usdPriceBasis;
      if (sizeUnit === 'usd') {
        setSizeInput((Math.floor(reduceUsd * 1e6) / 1e6).toString());
      } else {
        setSizeInput(reduceCoins.toFixed(Math.min(8, szDecimals)));
      }
      return;
    }

    const maxOrder = solveMaxAffordableOrder({
      availableEquity: cashBalance,
      leverage,
      executionPrice: effectiveExecPrice,
      exchangeFeeBps,
      builderFeeBps,
      szDecimals,
      maxNotionalCapUsd: market?.rules?.maxOrderQuote ?? singleTierMaxNotionalUsd,
    });

    const targetCoins = (maxOrder.sizeCoins * pct) / 100;
    const targetUsd = targetCoins * usdPriceBasis;

    if (sizeUnit === 'usd') {
      setSizeInput(targetUsd >= 1 ? (Math.floor(targetUsd * 1e6) / 1e6).toString() : '0');
    } else {
      setSizeInput(targetCoins > 0 ? targetCoins.toFixed(Math.min(8, szDecimals)) : '0');
    }
  };

  const leverageQuickStops = useMemo(() => {
    const raw = [1, 10, 20, maxLeverage].filter((v) => v >= 1 && v <= maxLeverage);
    return Array.from(new Set(raw)).sort((a, b) => a - b);
  }, [maxLeverage]);

  const isPaused = activeFeed === 'live' && liveExecutionPaused;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    void transactPaper(submitOrder);
  };

  const submitOrder = () => {
    if (isPaused) {
      setFeedback({
        kind: 'err',
        text: 'Paper trading is waiting for fresh depth',
      });
      return;
    }

    if (!bracketValidation.valid) {
      setFeedback({ kind: 'err', text: bracketValidation.error ?? 'Invalid TP/SL levels' });
      return;
    }

    // Re-validate symbol, side, exchange observation age, and receipt age right at submission time (P1-08)
    const submitNowMs = Date.now();
    const liveMarketState = useMarketStore.getState();
    const liveTopQuote =
      (liveMarketState.topQuote && liveMarketState.topQuote.coin === activeCoin
        ? liveMarketState.topQuote
        : liveMarketState.quotesByCoin[activeCoin]) ?? null;
    const liveQuotes = resolveFreshExecutableQuotes(
      activeCoin,
      liveTopQuote,
      liveMarketState.orderBook,
      submitNowMs,
    );
    const topQuoteRevision = side === 'long' ? liveTopQuote?.askRevision : liveTopQuote?.bidRevision;
    const submitMarketExecPrice = side === 'long' ? liveQuotes.bestAsk : liveQuotes.bestBid;
    const submitQuoteReceivedAt = side === 'long' ? liveQuotes.askReceivedAt : liveQuotes.bidReceivedAt;
    const oppositeBookLevels = side === 'long' ? liveQuotes.activeBook?.asks : liveQuotes.activeBook?.bids;

    if (orderType === 'market') {
      if (submitMarketExecPrice <= 0) {
        setFeedback({
          kind: 'err',
          text: `Waiting for fresh ${side === 'long' ? 'Ask' : 'Bid'} quote on ${activeCoin}`,
        });
        return;
      }
      const submitSizeUsd =
        sizeUnit === 'coin'
          ? (parseFloat(sizeInput) > 0 ? parseFloat(sizeInput) * submitMarketExecPrice : 0)
          : sizeUsd;
      const res = placeMarketOrder({
        coin: activeCoin,
        side,
        sizeUsd: submitSizeUsd,
        leverage,
        maxLeverage,
        szDecimals,
        singleTierMaxNotionalUsd,
        executionPrice: submitMarketExecPrice,
        builderFeeBps,
        tpPrice: parsedTp,
        slPrice: parsedSl,
        executableSize: side === 'long' ? liveQuotes.bestAskSize : liveQuotes.bestBidSize,
        topQuoteRevision, quoteTimestamp: liveQuotes.quoteTimestamp,
        quoteReceivedAt: submitQuoteReceivedAt,
        bookTimestamp: liveQuotes.activeBook ? liveQuotes.bookTimestamp : undefined,
        oppositeBookLevels,
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.error ?? 'Order rejected' });
      } else {
        setFeedback({
          kind: 'ok',
          text:
            res.message ??
            `Filled ${side.toUpperCase()} ${activeCoin} @ $${formatPrice(res.avgFillPrice ?? submitMarketExecPrice, szDecimals, market?.rules?.priceDecimals)}`,
        });
      }
      return;
    }

    const limPx = parseFloat(limitPriceInput);

    const res = placeLimitOrder({
      coin: activeCoin,
      side,
      limitPrice: limPx,
      sizeUsd,
      leverage,
      maxLeverage,
      szDecimals,
      singleTierMaxNotionalUsd,
      builderFeeBps,
      tpPrice: parsedTp,
      slPrice: parsedSl,
      executableBid: liveQuotes.bestBid,
      executableAsk: liveQuotes.bestAsk,
      executableBidSize: liveQuotes.bestBidSize,
      executableAskSize: liveQuotes.bestAskSize,
      topQuoteRevision, quoteTimestamp: liveQuotes.quoteTimestamp,
      quoteReceivedAt: submitQuoteReceivedAt,
      bookTimestamp: liveQuotes.activeBook ? liveQuotes.bookTimestamp : undefined,
      oppositeBookLevels,
    });
    if (!res.ok) {
      setFeedback({ kind: 'err', text: res.error ?? 'Order rejected' });
    } else {
      setFeedback({
        kind: 'ok',
        text: res.message ?? `Placed ${side.toUpperCase()} limit @ $${formatPrice(limPx, szDecimals, market?.rules?.priceDecimals)}`,
      });
    }
  };

  if (archived) {
    return <section className="p-3 text-xs" data-testid="archived-paper">
      <strong>{activeCoin} archived Paper account</strong>
      <dl className="my-2 grid grid-cols-2 gap-1">
        <dt>Free balance</dt><dd>{formatUsd(cashBalance)}</dd>
        <dt>Position margin</dt><dd>{formatUsd(Object.values(positions).reduce((sum, p) => sum + p.margin, 0))}</dd>
        <dt>Order reserves</dt><dd>{formatUsd(openOrders.reduce((sum, order) => sum + order.reservedMargin + order.reservedFee, 0))}</dd>
      </dl>
      <p>Positions, reserved orders and trade history are available in the account panel. Open orders can be cancelled to release their reserve.</p>
    </section>;
  }
  if (venue === 'lighter' && activeFeed === 'live' && !market?.rules) {
    return <p role="status" className="p-3 text-xs" style={{ color: 'var(--text-muted)' }}>Waiting for Lighter market details</p>;
  }

  return (
    <div
      data-testid="order-ticket-panel"
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-well)' }}
    >
      <form onSubmit={handleSubmit} className="mx-auto flex min-h-0 w-full max-w-[420px] flex-1 flex-col overflow-hidden">
        {/* Scrollable Form Body */}
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2">
          <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            This tab processes Paper orders and risk checks for the selected market. Other markets pause until selected.
          </p>
          <div
            className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5"
            style={{
              backgroundColor: 'var(--bg-chrome)',
              border: '1px solid var(--border-hairline)',
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                data-testid="paper-account-source"
                title="This local Paper account advances while this venue and market have fresh depth in the open terminal."
                className="truncate text-[10px] font-medium uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                {activeFeed === 'live' ? `${VENUES[venue]} Paper` : 'Demo Paper'}
              </span>
              <span
                data-testid="paper-total-equity"
                className="font-mono-num text-xs font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                {formatUsd(totalEquity)}
              </span>
            </div>
            <button
              type="button"
              data-testid="reset-paper-btn"
              onClick={() => {
                void transactPaper(() => resetAccount());
                setActivePct(null);
                setFeedback({
                  kind: 'ok',
                  text: `${activeFeed === 'live' ? 'Live' : 'Demo'} paper account reset to $10,000.00`,
                });
              }}
              className="ph-ghost-btn flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium"
              title="Reset paper account to $10,000"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset $10k</span>
            </button>
          </div>

          {/* Long / Short Segmented Control */}
          <div
            className="grid grid-cols-2 gap-1 rounded-lg p-0.5"
            style={{
              backgroundColor: 'var(--bg-chrome)',
              border: '1px solid var(--border-hairline)',
            }}
          >
            <button
              type="button"
              data-testid="side-long-btn"
              onClick={() => setSide('long')}
              className="rounded-md py-1.5 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: side === 'long' ? 'var(--long)' : 'transparent',
                color: side === 'long' ? '#ffffff' : 'var(--text-secondary)',
              }}
            >
              Long
            </button>
            <button
              type="button"
              data-testid="side-short-btn"
              onClick={() => setSide('short')}
              className="rounded-md py-1.5 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: side === 'short' ? 'var(--short)' : 'transparent',
                color: side === 'short' ? '#ffffff' : 'var(--text-secondary)',
              }}
            >
              Short
            </button>
          </div>

          {/* Underlined Market / Limit Tabs */}
          <div className="flex items-center gap-4" style={{ borderBottom: '1px solid var(--border-hairline)' }}>
            {(['market', 'limit'] as const).map((type) => {
              const active = orderType === type;
              return (
                <button
                  key={type}
                  type="button"
                  data-testid={`ordertype-${type}-btn`}
                  onClick={() => {
                    setOrderType(type);
                    if (type === 'limit' && !limitPriceInput && marketExecPrice > 0) {
                      setLimitPriceInput(String(marketExecPrice));
                    }
                  }}
                  className="-mb-px pb-1.5 text-xs font-medium capitalize transition-colors"
                  style={{
                    color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                    borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent',
                  }}
                >
                  {type}
                </button>
              );
            })}
          </div>

          {/* Limit Price + Inline Last | Bid | Ask Snap Pills */}
          {orderType === 'limit' && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label htmlFor="limit-price-input" style={{ color: 'var(--text-secondary)' }}>
                  Limit Price
                </label>
                <div className="flex items-center gap-1">
                  {[
                    { label: 'Last', px: lastPrice },
                    { label: 'Bid', px: bestBid },
                    { label: 'Ask', px: bestAsk },
                  ].map((pill) => (
                    <button
                      key={pill.label}
                      type="button"
                      disabled={pill.px <= 0}
                      onClick={() => pill.px > 0 && setLimitPriceInput(String(pill.px))}
                      className="rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-35"
                      style={{
                        backgroundColor: 'var(--bg-chrome)',
                        border: '1px solid var(--border-hairline)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>
              <input
                id="limit-price-input"
                data-testid="limit-price-input"
                type="number"
                step="any"
                value={limitPriceInput}
                onChange={(e) => setLimitPriceInput(e.target.value)}
                placeholder={marketExecPrice > 0 ? String(marketExecPrice) : '0.00'}
                className="font-mono-num h-[34px] w-full rounded-lg px-2.5 text-xs outline-none transition-colors focus:border-[var(--accent)]"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
          )}

          {/* Synchronized Dual Size Inputs: Notional (USD) + Quantity (Coin) */}
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <label
                  htmlFor="order-size-input"
                  className="block text-[10px] font-medium"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Notional ({market?.quoteAsset ?? 'USD'})
                </label>
                <input
                  id="order-size-input"
                  data-testid="order-size-input"
                  type="number"
                  step="any"
                  min="0"
                  value={usdFieldValue}
                  onChange={(e) => {
                    setSizeUnit('usd');
                    setSizeInput(e.target.value);
                    setActivePct(null);
                  }}
                  placeholder="0.00"
                  className="font-mono-num h-[34px] w-full rounded-lg px-2.5 text-xs outline-none transition-colors focus:border-[var(--accent)]"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: sizeUnit === 'usd' ? '1px solid var(--border-strong)' : '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="order-qty-input"
                  className="block text-[10px] font-medium"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Quantity ({activeCoin})
                </label>
                <input
                  id="order-qty-input"
                  data-testid="order-qty-input"
                  type="number"
                  step="any"
                  min="0"
                  value={coinFieldValue}
                  onChange={(e) => {
                    setSizeUnit('coin');
                    setSizeInput(e.target.value);
                    setActivePct(null);
                  }}
                  placeholder="0.0000"
                  className="font-mono-num h-[34px] w-full rounded-lg px-2.5 text-xs outline-none transition-colors focus:border-[var(--accent)]"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    border: sizeUnit === 'coin' ? '1px solid var(--border-strong)' : '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>

            {/* One-click $ Notional Quick-Chips */}
            <div className="grid grid-cols-5 gap-1">
              {QUICK_USD_CHIPS.map((chip) => {
                const active = sizeUnit === 'usd' && Math.abs(sizeUsd - chip.value) < 0.01;
                return (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => {
                      setSizeUnit('usd');
                      setSizeInput(String(chip.value));
                      setActivePct(null);
                    }}
                    className="font-mono-num rounded-md py-1 text-[10px] font-medium transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-chrome)',
                      border: active ? '1px solid var(--accent-border)' : '1px solid var(--border-hairline)',
                      color: active ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>

            {/* 5-stop Stepped % Slider (0/25/50/75/100) + Quick % Stops */}
            <div className="space-y-1 pt-0.5">
              <div className="relative flex items-center py-1">
                <div
                  className="pointer-events-none absolute inset-x-0 flex justify-between px-1"
                  aria-hidden="true"
                >
                  {SLIDER_STOPS.map((stop) => {
                    const sliderVal =
                      activePct !== null && SLIDER_STOPS.includes(activePct as (typeof SLIDER_STOPS)[number])
                        ? activePct
                        : 0;
                    return (
                      <span
                        key={stop}
                        className="h-2 w-2 rounded-full transition-colors"
                        style={{
                          backgroundColor:
                            sliderVal >= stop && sliderVal > 0 ? 'var(--accent)' : 'var(--border-strong)',
                        }}
                      />
                    );
                  })}
                </div>
                <input
                  aria-label="Order size percentage"
                  data-testid="size-pct-slider"
                  type="range"
                  min={0}
                  max={100}
                  step={25}
                  value={
                    activePct !== null && SLIDER_STOPS.includes(activePct as (typeof SLIDER_STOPS)[number])
                      ? activePct
                      : 0
                  }
                  onChange={(e) => handleQuickPct(Number(e.target.value))}
                  className="ph-slider relative z-10 w-full"
                />
              </div>
              <div className="grid grid-cols-4 gap-1">
                {[10, 25, 50, 100].map((pct) => {
                  const active = activePct === pct;
                  return (
                    <button
                      key={pct}
                      type="button"
                      data-testid={`size-pct-${pct}`}
                      aria-pressed={active}
                      onClick={() => handleQuickPct(pct)}
                      className="font-mono-num rounded-md py-0.5 text-[10px] font-medium transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-chrome)',
                        border: active ? '1px solid var(--accent-border)' : '1px solid var(--border-hairline)',
                        color: active ? 'var(--accent)' : 'var(--text-muted)',
                      }}
                    >
                      {pct}%
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Leverage Slider with Quick Markers */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span style={{ color: 'var(--text-secondary)' }}>Leverage</span>
              <span className="font-mono-num font-semibold" style={{ color: 'var(--accent)' }}>
                {leverage}x
              </span>
            </div>
            <input
              aria-label="Leverage"
              type="range"
              min={1}
              max={maxLeverage}
              step={1}
              value={leverage}
              onChange={(e) => setLeverage(Number(e.target.value))}
              className="ph-slider w-full"
            />
            <div className="flex items-center justify-between font-mono-num text-[10px]">
              {leverageQuickStops.map((stop) => (
                <button
                  key={stop}
                  type="button"
                  onClick={() => setLeverage(stop)}
                  className="rounded px-1 py-0.5 transition-colors hover:text-[var(--text-primary)]"
                  style={{
                    color: leverage === stop ? 'var(--accent)' : 'var(--text-muted)',
                    fontWeight: leverage === stop ? 600 : 400,
                  }}
                >
                  {stop}x
                </button>
              ))}
            </div>
          </div>

          {/* Collapsible Take Profit / Stop Loss */}
          <div
            className="rounded-lg"
            style={{
              backgroundColor: 'var(--bg-chrome)',
              border: '1px solid var(--border-hairline)',
            }}
          >
            <button
              type="button"
              data-testid="toggle-tpsl-btn"
              onClick={() => setTpslExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-2.5 py-1.5 text-[11px] font-medium transition-colors"
              style={{ color: tpslExpanded || tpInput || slInput ? 'var(--text-primary)' : 'var(--text-secondary)' }}
            >
              <span className="flex items-center gap-1">
                {tpslExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                <span>Take Profit / Stop Loss</span>
              </span>
              {(tpInput || slInput) && (
                <span className="font-mono-num text-[10px]" style={{ color: 'var(--accent)' }}>
                  Active
                </span>
              )}
            </button>
            {tpslExpanded && (
              <div
                className="grid grid-cols-2 gap-2 px-2.5 pb-2.5 pt-1.5"
                style={{ borderTop: '1px solid var(--border-hairline)' }}
              >
                <div className="space-y-1">
                  <label htmlFor="tp-input" className="block text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    Take Profit
                  </label>
                  <input
                    id="tp-input"
                    data-testid="tp-price-input"
                    type="number"
                    step="any"
                    value={tpInput}
                    onChange={(e) => setTpInput(e.target.value)}
                    placeholder="Price"
                    className="font-mono-num h-7 w-full rounded-md px-2 text-xs outline-none focus:border-[var(--accent)]"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="sl-input" className="block text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    Stop Loss
                  </label>
                  <input
                    id="sl-input"
                    data-testid="sl-price-input"
                    type="number"
                    step="any"
                    value={slInput}
                    onChange={(e) => setSlInput(e.target.value)}
                    placeholder="Price"
                    className="font-mono-num h-7 w-full rounded-md px-2 text-xs outline-none focus:border-[var(--accent)]"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          {!bracketValidation.valid && bracketValidation.error && (
            <div
              data-testid="bracket-validation-error"
              className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium"
              style={{ backgroundColor: 'var(--short-bg)', color: 'var(--short)' }}
            >
              {bracketValidation.error}
            </div>
          )}

          {market?.rules && (
            <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              Tick {10 ** -market.rules.priceDecimals} · Lot {10 ** -szDecimals} {activeCoin} · Paper minimum $1 · Maker minimum {market.rules.minBase} {activeCoin} / {market.rules.minQuote} USDC · Max {market.rules.maxOrderQuote.toLocaleString('en-US')} USDC
            </p>
          )}
          {market?.rules && sizeUsd > 0 && executionPrice > 0 && (
            <p className="text-[11px]" style={{ color: 'var(--warning)' }}>
              {instrumentOrderError(market.rules, quantizeSize(sizeUsd / executionPrice, szDecimals), executionPrice, orderType === 'limit' && !preview.isMarketableLimit)}
            </p>
          )}
          {preview.exceedsSingleTierLimit && (
            <div
              data-testid="tier-limit-error"
              className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium"
              style={{ backgroundColor: 'var(--short-bg)', color: 'var(--short)' }}
            >
              Exceeds single-tier notional limit for {activeCoin}
            </div>
          )}
        </div>

        {/* Sticky Bottom Execution Cockpit: Order Summary directly above 40px Submit CTA */}
        <div
          className="shrink-0 space-y-2 px-3 py-2.5"
          style={{
            backgroundColor: 'var(--bg-chrome)',
            borderTop: '1px solid var(--border-hairline)',
          }}
        >
          {/* Compact Order Summary Card */}
          <div
            className="space-y-1 rounded-lg p-2 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-well)',
              border: '1px solid var(--border-hairline)',
            }}
          >
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>
                {orderType === 'limit' ? 'Limit Price' : side === 'long' ? 'Exec. Ask' : 'Exec. Bid'}
              </span>
              <span className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                {preview.entryPrice > 0 ? `$${formatPrice(preview.entryPrice, szDecimals, market?.rules?.priceDecimals)}` : '—'}
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>
                {preview.isReducingOnly ? 'Margin Req. (Reduce)' : 'Margin Req.'}
              </span>
              <span className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                {formatUsd(preview.marginRequired)}
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>Est. Liquidation</span>
              <span className="font-mono-num" style={{ color: 'var(--warning)' }}>
                {preview.estLiquidationPrice > 0
                  ? `$${formatPrice(preview.estLiquidationPrice, szDecimals, market?.rules?.priceDecimals)}`
                  : '—'}
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: 'var(--text-muted)' }}>
                Fee ({preview.fees.exchangeBps}
                {preview.fees.builderBps > 0 ? `+${preview.fees.builderBps}` : ''} bps)
              </span>
              <span className="font-mono-num" style={{ color: 'var(--text-secondary)' }}>
                {formatUsd(preview.fees.totalFee)}
              </span>
            </div>
            {preview.fees.builderBps > 0 && brandConfig.builderAddress && (
              <div className="flex justify-between text-[10px]">
                <span style={{ color: 'var(--text-muted)' }}>Builder Recipient</span>
                <span className="font-mono-num" style={{ color: 'var(--text-muted)' }}>
                  {brandConfig.builderAddress.slice(0, 6)}…{brandConfig.builderAddress.slice(-4)}
                </span>
              </div>
            )}
            <div
              className="flex justify-between pt-1"
              style={{ borderTop: '1px solid var(--border-hairline)' }}
            >
              <span style={{ color: 'var(--text-muted)' }}>Available</span>
              <span className="font-mono-num font-semibold" style={{ color: 'var(--text-primary)' }}>
                {formatUsd(cashBalance)}
              </span>
            </div>
          </div>

          {/* 40px Primary Submit CTA */}
          <button
            type="submit"
            data-testid="submit-order-btn"
            disabled={isPaused || missingExecutableSide || !preview.canAfford || !bracketValidation.valid}
            className="h-10 w-full rounded-lg text-xs font-semibold tracking-wide transition-opacity hover:opacity-95 active:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              backgroundColor: side === 'long' ? 'var(--long)' : 'var(--short)',
              color: '#ffffff',
            }}
          >
            {isPaused
              ? 'Waiting for Fresh Depth'
              : missingExecutableSide
                ? `Waiting for ${side === 'long' ? 'Ask' : 'Bid'} Quote...`
                : preview.isReducingOnly
                  ? `Reduce ${activePosition?.side.toUpperCase()} ${activeCoin}`
                  : `${side === 'long' ? 'Long' : 'Short'} ${activeCoin} · ${orderType === 'market' ? 'Market' : 'Limit'}`}
          </button>

          {feedback && (
            <div
              data-testid="order-feedback"
              className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium"
              style={{
                backgroundColor: feedback.kind === 'ok' ? 'var(--long-bg)' : 'var(--short-bg)',
                color: feedback.kind === 'ok' ? 'var(--long)' : 'var(--short)',
              }}
            >
              {feedback.text}
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
