import { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { brandConfig } from '../config/brand.config';
import {
  calcOrderPreview,
  calcUnrealizedPnl,
  DEFAULT_EXCHANGE_MAKER_FEE_BPS,
  DEFAULT_EXCHANGE_TAKER_FEE_BPS,
  formatPrice,
  formatSize,
  formatUsd,
  solveMaxAffordableOrder,
  validateBracketPrices,
  type OrderType,
  type Side,
} from '../engine/perpMath';
import { usePaperStore } from '../engine/paperStore';
import { useBrandStore } from '../store/brandStore';
import { useMarketStore } from '../store/marketStore';

type SizeUnit = 'usd' | 'coin';

export function OrderTicketPanel() {
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const markets = useMarketStore((s) => s.markets);
  const orderBook = useMarketStore((s) => s.orderBook);
  const topQuote = useMarketStore((s) => s.topQuote);
  const builderFeeBps = useBrandStore((s) => s.builderFeeBps);

  const activeFeed = usePaperStore((s) => s.activeFeed);
  const liveExecutionPaused = usePaperStore((s) => s.liveExecutionPaused);
  const cashBalance = usePaperStore((s) => s.cashBalance);
  const positions = usePaperStore((s) => s.positions);
  const openOrders = usePaperStore((s) => s.openOrders);
  const pendingLimitSelection = usePaperStore((s) => s.pendingLimitSelection);
  const consumeLimitSelection = usePaperStore((s) => s.consumeLimitSelection);
  const placeMarketOrder = usePaperStore((s) => s.placeMarketOrder);
  const placeLimitOrder = usePaperStore((s) => s.placeLimitOrder);
  const resetAccount = usePaperStore((s) => s.resetAccount);

  const [side, setSide] = useState<Side>('long');
  const [orderType, setOrderType] = useState<OrderType>('market');
  const [sizeUnit, setSizeUnit] = useState<SizeUnit>('usd');
  const [sizeInput, setSizeInput] = useState<string>('1000');
  const [limitPriceInput, setLimitPriceInput] = useState<string>('');
  const [leverage, setLeverage] = useState<number>(10);
  const [tpInput, setTpInput] = useState<string>('');
  const [slInput, setSlInput] = useState<string>('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const prevCoinRef = useRef<string>(activeCoin);

  const market = markets[activeCoin];
  const markPrice = market?.markPrice ?? 0;
  const maxLeverage = Math.min(50, market?.maxLeverage ?? 40);
  const szDecimals = market?.szDecimals ?? 4;

  // Executable top-of-book quotes (fall back to authoritative mark price when quote not yet loaded)
  const bestAsk =
    (topQuote && topQuote.coin === activeCoin && topQuote.bestAsk > 0 ? topQuote.bestAsk : 0) ||
    (orderBook && orderBook.coin === activeCoin ? (orderBook.asks[0]?.price ?? 0) : 0) ||
    market?.bestAsk ||
    markPrice;
  const bestBid =
    (topQuote && topQuote.coin === activeCoin && topQuote.bestBid > 0 ? topQuote.bestBid : 0) ||
    (orderBook && orderBook.coin === activeCoin ? (orderBook.bids[0]?.price ?? 0) : 0) ||
    market?.bestBid ||
    markPrice;

  const marketExecPrice = side === 'long' ? bestAsk : bestBid;

  // Clamp leverage when switching to lower-maxLeverage coin
  useEffect(() => {
    if (leverage > maxLeverage) {
      setLeverage(maxLeverage);
    }
  }, [maxLeverage, leverage]);

  // Clear coin-specific fields ONLY on genuine coin change (never on initial remount on mobile!) (P2-03)
  useEffect(() => {
    if (prevCoinRef.current !== activeCoin) {
      prevCoinRef.current = activeCoin;
      setLimitPriceInput('');
      setTpInput('');
      setSlInput('');
      setFeedback(null);
    }
  }, [activeCoin]);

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

  const activePosition = positions[activeCoin] ?? null;

  const preview = useMemo(
    () =>
      calcOrderPreview({
        side,
        orderType,
        sizeUsd,
        leverage,
        maxLeverage,
        szDecimals,
        executionPrice,
        builderFeeBps,
        availableEquity: cashBalance,
        existingPosition: activePosition,
      }),
    [
      side,
      orderType,
      sizeUsd,
      leverage,
      maxLeverage,
      szDecimals,
      executionPrice,
      builderFeeBps,
      cashBalance,
      activePosition,
    ],
  );

  // Live inline TP/SL bracket validation (P1-08)
  const parsedTp = tpInput.trim() ? parseFloat(tpInput) : null;
  const parsedSl = slInput.trim() ? parseFloat(slInput) : null;
  const bracketValidation = useMemo(() => {
    if (parsedTp === null && parsedSl === null) return { valid: true };
    if (parsedTp !== null && (!Number.isFinite(parsedTp) || parsedTp <= 0)) {
      return { valid: false, error: 'Take Profit must be a positive price' };
    }
    if (parsedSl !== null && (!Number.isFinite(parsedSl) || parsedSl <= 0)) {
      return { valid: false, error: 'Stop Loss must be a positive price' };
    }
    if (executionPrice <= 0) return { valid: true };
    return validateBracketPrices(side, executionPrice, parsedTp, parsedSl);
  }, [side, executionPrice, parsedTp, parsedSl]);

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

  // Exact fee- and step-aware sizing solver (P2-05)
  const handleQuickPct = (pct: number) => {
    if (executionPrice <= 0) return;
    const exchangeFeeBps =
      orderType === 'limit' ? DEFAULT_EXCHANGE_MAKER_FEE_BPS : DEFAULT_EXCHANGE_TAKER_FEE_BPS;

    // If reducing an existing opposite-side position with low cash, allow sizing as % of existing position
    if (orderType === 'market' && activePosition && activePosition.side !== side && cashBalance < 1) {
      const reduceCoins = (activePosition.sizeCoins * pct) / 100;
      const reduceUsd = reduceCoins * executionPrice;
      setSizeInput(sizeUnit === 'usd' ? reduceUsd.toFixed(2) : reduceCoins.toFixed(Math.min(6, szDecimals)));
      return;
    }

    const maxOrder = solveMaxAffordableOrder({
      availableEquity: cashBalance,
      leverage,
      executionPrice,
      exchangeFeeBps,
      builderFeeBps,
      szDecimals,
    });

    const targetCoins = (maxOrder.sizeCoins * pct) / 100;
    const targetUsd = (maxOrder.notionalUsd * pct) / 100;

    if (sizeUnit === 'usd') {
      setSizeInput(targetUsd >= 1 ? (Math.floor(targetUsd * 100) / 100).toString() : '0');
    } else {
      setSizeInput(targetCoins > 0 ? targetCoins.toFixed(Math.min(6, szDecimals)) : '0');
    }
  };

  const isPaused = activeFeed === 'live' && liveExecutionPaused;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (isPaused) {
      setFeedback({
        kind: 'err',
        text: 'Live paper execution paused while Live HL feed is unavailable',
      });
      return;
    }

    if (!bracketValidation.valid) {
      setFeedback({ kind: 'err', text: bracketValidation.error ?? 'Invalid TP/SL levels' });
      return;
    }

    if (orderType === 'market') {
      const res = placeMarketOrder({
        coin: activeCoin,
        side,
        sizeUsd: preview.notionalUsd,
        leverage,
        maxLeverage,
        szDecimals,
        executionPrice: marketExecPrice,
        builderFeeBps,
        tpPrice: parsedTp,
        slPrice: parsedSl,
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.error ?? 'Order rejected' });
      } else {
        setFeedback({
          kind: 'ok',
          text: `Filled ${side.toUpperCase()} ${activeCoin} @ $${formatPrice(marketExecPrice, szDecimals)}`,
        });
      }
      return;
    }

    const limPx = parseFloat(limitPriceInput);
    const oppositeBookLevels =
      orderBook && orderBook.coin === activeCoin
        ? side === 'long'
          ? orderBook.asks.map((l) => ({ price: l.price, size: l.size }))
          : orderBook.bids.map((l) => ({ price: l.price, size: l.size }))
        : undefined;

    const res = placeLimitOrder({
      coin: activeCoin,
      side,
      limitPrice: limPx,
      sizeUsd,
      leverage,
      maxLeverage,
      szDecimals,
      builderFeeBps,
      tpPrice: parsedTp,
      slPrice: parsedSl,
      executableBid: bestBid,
      executableAsk: bestAsk,
      oppositeBookLevels,
    });
    if (!res.ok) {
      setFeedback({ kind: 'err', text: res.error ?? 'Order rejected' });
    } else {
      setFeedback({
        kind: 'ok',
        text: res.message ?? `Placed ${side.toUpperCase()} limit @ $${formatPrice(limPx, szDecimals)}`,
      });
    }
  };

  return (
    <div
      data-testid="order-ticket-panel"
      className="flex h-full w-full flex-col overflow-y-auto p-3"
      style={{ backgroundColor: 'var(--bg-panel)' }}
    >
      {/* Paper Account Strip */}
      <div
        className="mb-3 flex items-center justify-between gap-2 rounded px-2.5 py-2"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex min-w-0 flex-col">
          <span
            data-testid="paper-account-source"
            className="truncate text-[10px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            {activeFeed === 'live' ? 'Live HL Paper' : 'Demo Paper'} · No Wallet
          </span>
          <span
            data-testid="paper-total-equity"
            className="font-mono-num text-sm font-bold"
            style={{ color: 'var(--text-primary)' }}
          >
            {formatUsd(totalEquity)}
          </span>
        </div>
        <button
          type="button"
          data-testid="reset-paper-btn"
          onClick={() => {
            resetAccount();
            setFeedback({
              kind: 'ok',
              text: `${activeFeed === 'live' ? 'Live' : 'Demo'} paper account reset to $10,000.00`,
            });
          }}
          className="flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors"
          style={{
            backgroundColor: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          <RotateCcw className="h-3 w-3" />
          <span>Reset $10k</span>
        </button>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-1 flex-col gap-3">
        {/* Long / Short Toggle */}
        <div
          className="grid grid-cols-2 gap-1 rounded p-1"
          style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}
        >
          <button
            type="button"
            data-testid="side-long-btn"
            onClick={() => setSide('long')}
            className="rounded py-1.5 text-xs font-bold transition-colors"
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
            className="rounded py-1.5 text-xs font-bold transition-colors"
            style={{
              backgroundColor: side === 'short' ? 'var(--short)' : 'transparent',
              color: side === 'short' ? '#ffffff' : 'var(--text-secondary)',
            }}
          >
            Short
          </button>
        </div>

        {/* Market / Limit Tabs */}
        <div className="flex items-center gap-2" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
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
                className="pb-1.5 text-xs font-semibold capitalize transition-colors"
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

        {/* Limit Price Input */}
        {orderType === 'limit' && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="limit-price-input" style={{ color: 'var(--text-secondary)' }}>
                Limit Price (USD)
              </label>
              <button
                type="button"
                onClick={() => marketExecPrice > 0 && setLimitPriceInput(String(marketExecPrice))}
                className="font-mono-num text-[10px] hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                {side === 'long' ? 'Ask' : 'Bid'} {formatPrice(marketExecPrice, szDecimals)}
              </button>
            </div>
            <input
              id="limit-price-input"
              data-testid="limit-price-input"
              type="number"
              step="any"
              value={limitPriceInput}
              onChange={(e) => setLimitPriceInput(e.target.value)}
              placeholder={marketExecPrice > 0 ? String(marketExecPrice) : '0.00'}
              className="font-mono-num w-full rounded px-2.5 py-1.5 text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        )}

        {/* Size Input + Unit Toggle */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <label htmlFor="order-size-input" style={{ color: 'var(--text-secondary)' }}>
              Order Size
            </label>
            <div className="flex items-center gap-1 rounded p-0.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
              <button
                type="button"
                onClick={() => setSizeUnit('usd')}
                className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                style={{
                  backgroundColor: sizeUnit === 'usd' ? 'var(--bg-hover)' : 'transparent',
                  color: sizeUnit === 'usd' ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                USD
              </button>
              <button
                type="button"
                onClick={() => setSizeUnit('coin')}
                className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                style={{
                  backgroundColor: sizeUnit === 'coin' ? 'var(--bg-hover)' : 'transparent',
                  color: sizeUnit === 'coin' ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {activeCoin}
              </button>
            </div>
          </div>
          <input
            id="order-size-input"
            data-testid="order-size-input"
            type="number"
            step="any"
            min="0"
            value={sizeInput}
            onChange={(e) => setSizeInput(e.target.value)}
            placeholder="0.00"
            className="font-mono-num w-full rounded px-2.5 py-1.5 text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-input)',
              border: '1px solid var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          />
          <div className="grid grid-cols-4 gap-1">
            {[10, 25, 50, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                data-testid={`size-pct-${pct}`}
                onClick={() => handleQuickPct(pct)}
                className="font-mono-num rounded py-1 text-[10px] font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                {pct}%
              </button>
            ))}
          </div>
        </div>

        {/* Leverage Slider */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span style={{ color: 'var(--text-secondary)' }}>Leverage</span>
            <span className="font-mono-num font-bold" style={{ color: 'var(--accent)' }}>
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
          <div className="flex justify-between font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
            <span>1x</span>
            <span>{Math.round(maxLeverage / 2)}x</span>
            <span>{maxLeverage}x</span>
          </div>
        </div>

        {/* Optional TP / SL */}
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label htmlFor="tp-input" className="block text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>
              Take Profit (opt)
            </label>
            <input
              id="tp-input"
              data-testid="tp-price-input"
              type="number"
              step="any"
              value={tpInput}
              onChange={(e) => setTpInput(e.target.value)}
              placeholder="Price"
              className="font-mono-num w-full rounded px-2 py-1 text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="sl-input" className="block text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>
              Stop Loss (opt)
            </label>
            <input
              id="sl-input"
              data-testid="sl-price-input"
              type="number"
              step="any"
              value={slInput}
              onChange={(e) => setSlInput(e.target.value)}
              placeholder="Price"
              className="font-mono-num w-full rounded px-2 py-1 text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        {!bracketValidation.valid && bracketValidation.error && (
          <div
            data-testid="bracket-validation-error"
            className="rounded px-2.5 py-1.5 text-[11px] font-medium"
            style={{ backgroundColor: 'var(--short-bg)', color: 'var(--short)' }}
          >
            {bracketValidation.error}
          </div>
        )}

        {/* Submit CTA */}
        <button
          type="submit"
          data-testid="submit-order-btn"
          disabled={isPaused || !preview.canAfford || !bracketValidation.valid}
          className="w-full rounded py-2.5 text-xs font-bold tracking-wide transition-opacity disabled:cursor-not-allowed disabled:opacity-45"
          style={{
            backgroundColor: side === 'long' ? 'var(--long)' : 'var(--short)',
            color: '#ffffff',
          }}
        >
          {isPaused
            ? 'Live Paper Paused (Outage)'
            : preview.isReducingOnly
              ? `Reduce ${activePosition?.side.toUpperCase()} ${activeCoin}`
              : `${side === 'long' ? 'Long' : 'Short'} ${activeCoin} · ${orderType === 'market' ? 'Market' : 'Limit'}`}
        </button>

        {feedback && (
          <div
            data-testid="order-feedback"
            className="rounded px-2.5 py-1.5 text-[11px] font-medium"
            style={{
              backgroundColor: feedback.kind === 'ok' ? 'var(--long-bg)' : 'var(--short-bg)',
              color: feedback.kind === 'ok' ? 'var(--long)' : 'var(--short)',
            }}
          >
            {feedback.text}
          </div>
        )}

        {/* Calculated Order Summary */}
        <div
          className="mt-auto space-y-1.5 rounded p-2.5 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>
              {orderType === 'limit' ? 'Limit Price' : side === 'long' ? 'Exec. Ask' : 'Exec. Bid'}
            </span>
            <span className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {preview.entryPrice > 0 ? `$${formatPrice(preview.entryPrice, szDecimals)}` : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>Size ({activeCoin})</span>
            <span className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {preview.sizeCoins > 0
                ? `${formatSize(preview.sizeCoins, preview.entryPrice, szDecimals)} ${activeCoin}`
                : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>
              {preview.isReducingOnly ? 'Margin Required (Reduce)' : 'Margin Required'}
            </span>
            <span className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {formatUsd(preview.marginRequired)}
            </span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>Est. Liquidation</span>
            <span className="font-mono-num" style={{ color: 'var(--warning)' }}>
              {preview.estLiquidationPrice > 0
                ? `$${formatPrice(preview.estLiquidationPrice, szDecimals)}`
                : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>
              HL Tier-0 ({preview.fees.exchangeBps}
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
            style={{ borderTop: '1px solid var(--border-subtle)' }}
          >
            <span style={{ color: 'var(--text-muted)' }}>Available Equity</span>
            <span className="font-mono-num font-semibold" style={{ color: 'var(--text-primary)' }}>
              {formatUsd(cashBalance)}
            </span>
          </div>
        </div>
      </form>
    </div>
  );
}
