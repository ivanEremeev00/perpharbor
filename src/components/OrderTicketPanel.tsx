import { useEffect, useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  calcOrderPreview,
  calcUnrealizedPnl,
  formatPrice,
  formatSize,
  formatUsd,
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
  const builderFeeBps = useBrandStore((s) => s.builderFeeBps);

  const cashBalance = usePaperStore((s) => s.cashBalance);
  const positions = usePaperStore((s) => s.positions);
  const openOrders = usePaperStore((s) => s.openOrders);
  const selectedLimitPrice = usePaperStore((s) => s.selectedLimitPrice);
  const selectedLimitNonce = usePaperStore((s) => s.selectedLimitNonce);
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

  const market = markets[activeCoin];
  const markPrice = market?.markPrice ?? orderBook?.midPrice ?? 0;
  const maxLeverage = Math.min(50, market?.maxLeverage ?? 50);

  // Clamp leverage when switching to lower-maxLeverage coin
  useEffect(() => {
    if (leverage > maxLeverage) {
      setLeverage(maxLeverage);
    }
  }, [maxLeverage, leverage]);

  // Populate limit price when user clicks a level in Orderbook
  useEffect(() => {
    if (selectedLimitPrice !== null && selectedLimitPrice > 0 && selectedLimitNonce > 0) {
      setOrderType('limit');
      setLimitPriceInput(String(selectedLimitPrice));
    }
  }, [selectedLimitPrice, selectedLimitNonce]);

  // Clear coin-specific TP/SL/limit when coin changes
  useEffect(() => {
    setLimitPriceInput('');
    setTpInput('');
    setSlInput('');
    setFeedback(null);
  }, [activeCoin]);

  const executionPrice = useMemo(() => {
    if (orderType === 'limit') {
      const parsed = parseFloat(limitPriceInput);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : markPrice;
    }
    return markPrice;
  }, [orderType, limitPriceInput, markPrice]);

  const sizeUsd = useMemo(() => {
    const raw = parseFloat(sizeInput);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    if (sizeUnit === 'usd') return raw;
    return executionPrice > 0 ? raw * executionPrice : 0;
  }, [sizeInput, sizeUnit, executionPrice]);

  const preview = useMemo(
    () =>
      calcOrderPreview({
        side,
        orderType,
        sizeUsd,
        leverage,
        executionPrice,
        builderFeeBps,
        availableEquity: cashBalance,
      }),
    [side, orderType, sizeUsd, leverage, executionPrice, builderFeeBps, cashBalance],
  );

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

  const handleQuickPct = (pct: number) => {
    // Leave 1% buffer for fees so 100% never fails affordability
    const maxBuyingPower = Math.max(0, cashBalance * leverage * 0.99);
    const targetUsd = (maxBuyingPower * pct) / 100;
    if (sizeUnit === 'usd') {
      setSizeInput(targetUsd >= 1 ? targetUsd.toFixed(0) : '0');
    } else if (executionPrice > 0) {
      const coins = targetUsd / executionPrice;
      setSizeInput(coins > 0 ? coins.toFixed(4) : '0');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const tp = tpInput.trim() ? parseFloat(tpInput) : null;
    const sl = slInput.trim() ? parseFloat(slInput) : null;

    if (tp !== null && (!Number.isFinite(tp) || tp <= 0)) {
      setFeedback({ kind: 'err', text: 'Invalid Take Profit price' });
      return;
    }
    if (sl !== null && (!Number.isFinite(sl) || sl <= 0)) {
      setFeedback({ kind: 'err', text: 'Invalid Stop Loss price' });
      return;
    }

    if (orderType === 'market') {
      const res = placeMarketOrder({
        coin: activeCoin,
        side,
        sizeUsd,
        leverage,
        executionPrice: markPrice,
        builderFeeBps,
        tpPrice: tp,
        slPrice: sl,
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.error ?? 'Order rejected' });
      } else {
        setFeedback({
          kind: 'ok',
          text: `Filled ${side.toUpperCase()} ${activeCoin} @ $${formatPrice(markPrice)}`,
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
      builderFeeBps,
      tpPrice: tp,
      slPrice: sl,
    });
    if (!res.ok) {
      setFeedback({ kind: 'err', text: res.error ?? 'Order rejected' });
    } else {
      setFeedback({
        kind: 'ok',
        text: `Placed ${side.toUpperCase()} limit @ $${formatPrice(limPx)}`,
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
        className="mb-3 flex items-center justify-between rounded px-2.5 py-2"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex flex-col">
          <span className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            Paper Equity · No Wallet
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
            setFeedback({ kind: 'ok', text: 'Paper account reset to $10,000.00' });
          }}
          className="flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors"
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
                  if (type === 'limit' && !limitPriceInput && markPrice > 0) {
                    setLimitPriceInput(String(markPrice));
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
                onClick={() => markPrice > 0 && setLimitPriceInput(String(markPrice))}
                className="font-mono-num text-[10px] hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                Mid {formatPrice(markPrice)}
              </button>
            </div>
            <input
              id="limit-price-input"
              data-testid="limit-price-input"
              type="number"
              step="any"
              value={limitPriceInput}
              onChange={(e) => setLimitPriceInput(e.target.value)}
              placeholder={markPrice > 0 ? String(markPrice) : '0.00'}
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

        {/* Submit CTA */}
        <button
          type="submit"
          data-testid="submit-order-btn"
          disabled={!preview.canAfford}
          className="w-full rounded py-2.5 text-xs font-bold tracking-wide transition-opacity disabled:cursor-not-allowed disabled:opacity-45"
          style={{
            backgroundColor: side === 'long' ? 'var(--long)' : 'var(--short)',
            color: '#ffffff',
          }}
        >
          {side === 'long' ? 'Long' : 'Short'} {activeCoin} · {orderType === 'market' ? 'Market' : 'Limit'}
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
            <span style={{ color: 'var(--text-muted)' }}>Entry Price</span>
            <span className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {preview.entryPrice > 0 ? `$${formatPrice(preview.entryPrice)}` : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>Size ({activeCoin})</span>
            <span className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {preview.sizeCoins > 0 ? `${formatSize(preview.sizeCoins, preview.entryPrice)} ${activeCoin}` : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>Margin Required</span>
            <span className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
              {formatUsd(preview.marginRequired)}
            </span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>Est. Liquidation</span>
            <span className="font-mono-num" style={{ color: 'var(--warning)' }}>
              {preview.estLiquidationPrice > 0 ? `$${formatPrice(preview.estLiquidationPrice)}` : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span style={{ color: 'var(--text-muted)' }}>
              Est. Fee ({preview.fees.exchangeBps}+{preview.fees.builderBps} bps)
            </span>
            <span className="font-mono-num" style={{ color: 'var(--text-secondary)' }}>
              {formatUsd(preview.fees.totalFee)}
            </span>
          </div>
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
