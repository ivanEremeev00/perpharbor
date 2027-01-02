import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatPrice, formatSize } from '../engine/perpMath';
import { usePaperStore } from '../engine/paperStore';
import { useMarketStore } from '../store/marketStore';

type BookTab = 'book' | 'trades';
type BookAlignment = 'all' | 'bids' | 'asks';

interface HoverState {
  side: 'ask' | 'bid';
  index: number;
  rect: { top: number; left: number; height: number };
}

function formatTradeTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatCompactNumber(val: number, maxDecimals = 2): string {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(val / 1_000).toFixed(2)}K`;
  return val.toFixed(maxDecimals);
}

function formatUsdBookValue(usd: number, compact: boolean): string {
  if (compact) return `$${formatCompactNumber(usd, usd >= 1000 ? 2 : 0)}`;
  return `$${usd.toLocaleString('en-US', { maximumFractionDigits: usd >= 100 ? 0 : 2 })}`;
}

function formatBookQty(
  sizeCoins: number,
  price: number,
  szDecimals: number | undefined,
  compact: boolean,
  quoteUsd: boolean,
  explicitUsd?: number,
): string {
  if (quoteUsd) {
    const usd = explicitUsd !== undefined ? explicitUsd : sizeCoins * price;
    return formatUsdBookValue(usd, compact);
  }
  if (compact && sizeCoins >= 1000) {
    return formatCompactNumber(sizeCoins, 2);
  }
  return formatSize(sizeCoins, price, szDecimals);
}

function AlignmentIcon({ mode }: { mode: BookAlignment }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      {mode === 'all' && (
        <>
          <rect x="1" y="1.5" width="4.5" height="4" rx="0.8" fill="var(--short)" />
          <rect x="1" y="6.5" width="4.5" height="4" rx="0.8" fill="var(--long)" />
          <rect x="6.5" y="1.5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
          <rect x="6.5" y="5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
          <rect x="6.5" y="8.5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
        </>
      )}
      {mode === 'bids' && (
        <>
          <rect x="1" y="1.5" width="4.5" height="9" rx="0.8" fill="var(--long)" />
          <rect x="6.5" y="1.5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
          <rect x="6.5" y="5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
          <rect x="6.5" y="8.5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
        </>
      )}
      {mode === 'asks' && (
        <>
          <rect x="1" y="1.5" width="4.5" height="9" rx="0.8" fill="var(--short)" />
          <rect x="6.5" y="1.5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
          <rect x="6.5" y="5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
          <rect x="6.5" y="8.5" width="4.5" height="2" rx="0.5" fill="currentColor" opacity="0.55" />
        </>
      )}
    </svg>
  );
}

interface OrderBookPanelProps {
  onPricePicked?: () => void;
}

const ROW_HEIGHT = 22;
const SPREAD_STRIP_RESERVE = 40;

export function OrderBookPanel({ onPricePicked }: OrderBookPanelProps) {
  const [tab, setTab] = useState<BookTab>('book');
  const [alignment, setAlignment] = useState<BookAlignment>('all');
  const [compactQty, setCompactQty] = useState<boolean>(false);
  const [quoteUsd, setQuoteUsd] = useState<boolean>(false);
  const [ladderHeight, setLadderHeight] = useState<number>(0);
  const [hovered, setHovered] = useState<HoverState | null>(null);

  const ladderRef = useRef<HTMLDivElement | null>(null);

  const status = useMarketStore(s => s.status);
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const orderBook = useMarketStore((s) => s.orderBook);
  const topQuote = useMarketStore((s) => s.topQuote);
  const trades = useMarketStore((s) => s.trades);
  const market = useMarketStore((s) => s.markets[s.activeCoin]);
  const szDecimals = market?.szDecimals;
  const setSelectedLimitPrice = usePaperStore((s) => s.setSelectedLimitPrice);
  const hasBook = Boolean(orderBook && orderBook.coin === activeCoin);

  // Measure ladder container dynamically so rows fit cleanly without a vertical scrollbar
  useEffect(() => {
    const el = ladderRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setLadderHeight(el.clientHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab, hasBook]);

  // Clear hover tooltip when switching coin, tab, or alignment
  useEffect(() => {
    setHovered(null);
  }, [activeCoin, tab, alignment]);

  const perSideCount = useMemo(() => {
    if (ladderHeight <= 0) return 12; // fallback for jsdom / initial mount
    const usable = Math.max(ROW_HEIGHT * 2, ladderHeight - SPREAD_STRIP_RESERVE);
    if (alignment === 'all') {
      return Math.max(5, Math.min(20, Math.floor(usable / 2 / ROW_HEIGHT)));
    }
    return Math.max(8, Math.min(32, Math.floor(usable / ROW_HEIGHT)));
  }, [ladderHeight, alignment]);

  // Authoritative full L2 ladder (never pruned by BBO updates) (P1-03)
  // Accumulate true per-level USD notional from spread outward so Total matches sweep tooltip (v0.2 UI P2-1)
  const visibleAsks = useMemo(() => {
    if (alignment === 'bids') return [];
    if (!orderBook || orderBook.coin !== activeCoin) return [];
    let cumUsd = 0;
    const withCum = orderBook.asks.slice(0, perSideCount).map((level) => {
      cumUsd += level.price * level.size;
      return { ...level, cumUsd };
    });
    return withCum.reverse();
  }, [orderBook, activeCoin, perSideCount, alignment]);

  const visibleBids = useMemo(() => {
    if (alignment === 'asks') return [];
    if (!orderBook || orderBook.coin !== activeCoin) return [];
    let cumUsd = 0;
    return orderBook.bids.slice(0, perSideCount).map((level) => {
      cumUsd += level.price * level.size;
      return { ...level, cumUsd };
    });
  }, [orderBook, activeCoin, perSideCount, alignment]);

  const maxAskTotal = useMemo(
    () => Math.max(...visibleAsks.map((a) => a.total), 1e-9),
    [visibleAsks],
  );
  const maxAskSize = useMemo(
    () => Math.max(...visibleAsks.map((a) => a.size), 1e-9),
    [visibleAsks],
  );
  const maxBidTotal = useMemo(
    () => Math.max(...visibleBids.map((b) => b.total), 1e-9),
    [visibleBids],
  );
  const maxBidSize = useMemo(
    () => Math.max(...visibleBids.map((b) => b.size), 1e-9),
    [visibleBids],
  );

  // Independently timestamped BBO quote strip (falls back to L2 snapshot quote) (P1-03)
  const quoteMid =
    (topQuote && topQuote.coin === activeCoin ? topQuote.midPrice : 0) ||
    orderBook?.midPrice ||
    market?.markPrice ||
    0;
  const quoteSpread =
    topQuote && topQuote.coin === activeCoin ? topQuote.spread : (orderBook?.spread ?? 0);
  const quoteSpreadPct =
    topQuote && topQuote.coin === activeCoin ? topQuote.spreadPct : (orderBook?.spreadPct ?? 0);

  // Cumulative sweep VWAP metrics for hovered ask or bid range
  const sweepStats = useMemo(() => {
    if (!hovered) return null;
    const slice =
      hovered.side === 'ask'
        ? visibleAsks.slice(hovered.index)
        : visibleBids.slice(0, hovered.index + 1);
    if (slice.length === 0) return null;
    let sumCoins = 0;
    let sumUsd = 0;
    for (const lvl of slice) {
      sumCoins += lvl.size;
      sumUsd += lvl.size * lvl.price;
    }
    const avgPrice = sumCoins > 0 ? sumUsd / sumCoins : 0;
    return { avgPrice, sumCoins, sumUsd, levels: slice.length };
  }, [hovered, visibleAsks, visibleBids]);

  const handlePickLevel = (price: number) => {
    setSelectedLimitPrice(activeCoin, price);
    onPricePicked?.();
  };

  return (
    <div
      data-testid="orderbook-panel"
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-well)' }}
    >
      {/* Compact 32px Toolbar */}
      <div
        className="flex h-8 shrink-0 items-center justify-between gap-1 px-2"
        style={{
          backgroundColor: 'var(--bg-chrome)',
          borderBottom: '1px solid var(--border-hairline)',
        }}
      >
        <div className="flex shrink-0 items-center gap-0.5 rounded-md p-0.5" style={{ backgroundColor: 'var(--bg-well)' }}>
          <button
            type="button"
            onClick={() => setTab('book')}
            className="whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium transition-colors"
            style={{
              backgroundColor: tab === 'book' ? 'var(--bg-hover)' : 'transparent',
              color: tab === 'book' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Book
          </button>
          <button
            type="button"
            onClick={() => setTab('trades')}
            className="whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium transition-colors"
            style={{
              backgroundColor: tab === 'trades' ? 'var(--bg-hover)' : 'transparent',
              color: tab === 'trades' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Trades
          </button>
        </div>

        {tab === 'book' ? (
          <div className="flex items-center gap-1">
            {/* 3-way alignment controls */}
            <div className="flex items-center gap-0.5">
              {(['all', 'bids', 'asks'] as const).map((mode) => {
                const active = alignment === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-label={`Show ${mode} depth`}
                    title={mode === 'all' ? 'Bids & Asks' : mode === 'bids' ? 'Bids only' : 'Asks only'}
                    onClick={() => setAlignment(mode)}
                    className="flex h-5 w-5 items-center justify-center rounded transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--bg-hover)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    <AlignmentIcon mode={mode} />
                  </button>
                );
              })}
            </div>

            <span className="h-3 w-px" style={{ backgroundColor: 'var(--border-hairline)' }} />

            {/* Compact K toggle */}
            <button
              type="button"
              title="Toggle compact K/M notation"
              onClick={() => setCompactQty((v) => !v)}
              className="flex h-5 min-w-[20px] items-center justify-center rounded px-1 font-mono-num text-[10px] font-medium transition-colors"
              style={{
                backgroundColor: compactQty ? 'var(--accent-soft)' : 'transparent',
                color: compactQty ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              K
            </button>

            {/* USD notional toggle */}
            <button
              type="button"
              title="Toggle USD notional vs Base coin size"
              onClick={() => setQuoteUsd((v) => !v)}
              className="flex h-5 min-w-[20px] items-center justify-center rounded px-1 font-mono-num text-[10px] font-medium transition-colors"
              style={{
                backgroundColor: quoteUsd ? 'var(--accent-soft)' : 'transparent',
                color: quoteUsd ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              $
            </button>
          </div>
        ) : (
          <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {activeCoin}
          </span>
        )}
      </div>

      {tab === 'book' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Column Headers */}
          <div
            className="grid shrink-0 grid-cols-3 px-2.5 py-1 text-[10px] font-medium"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>Price</span>
            <span className="text-right">Size ({quoteUsd ? (market?.quoteAsset ?? 'USD') : activeCoin})</span>
            <span className="text-right">Total</span>
          </div>

          {!orderBook || orderBook.coin !== activeCoin ? (
            <div className="flex flex-1 items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
              {status === 'stale' ? 'Depth expired · waiting for snapshot' : status === 'reconnecting' ? 'Reconnecting to order book…' : 'Loading L2 book…'}
            </div>
          ) : (
            <div
              ref={ladderRef}
              onMouseLeave={() => setHovered(null)}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {/* Asks (anchored tightly above spread) */}
              {alignment !== 'bids' && (
                <div data-testid="orderbook-asks" className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden">
                  {visibleAsks.map((level, idx) => {
                    const cumPct = Math.min(100, (level.total / maxAskTotal) * 100);
                    const lvlPct = Math.min(100, (level.size / maxAskSize) * 100);
                    const inSweep = hovered?.side === 'ask' && idx >= hovered.index;
                    const isEdge = hovered?.side === 'ask' && idx === hovered.index;
                    return (
                      <button
                        key={`ask-${level.price}`}
                        type="button"
                        data-testid="orderbook-ask-row"
                        onClick={() => handlePickLevel(level.price)}
                        onMouseEnter={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          setHovered({
                            side: 'ask',
                            index: idx,
                            rect: { top: r.top, left: r.left, height: r.height },
                          });
                        }}
                        title="Click to populate Limit price"
                        className="relative grid h-[22px] shrink-0 grid-cols-3 items-center px-2.5 font-mono-num text-[11px] transition-colors"
                        style={{
                          backgroundColor: inSweep ? 'var(--bg-hover)' : 'transparent',
                          borderTop: isEdge ? '1px dashed var(--border-strong)' : '1px solid transparent',
                        }}
                      >
                        {/* Cumulative depth layer */}
                        <span
                          className="pointer-events-none absolute inset-y-[1px] right-0"
                          style={{
                            width: `${cumPct}%`,
                            backgroundColor: 'var(--short-bar-cum)',
                          }}
                        />
                        {/* Individual level bar */}
                        <span
                          className="pointer-events-none absolute inset-y-[2px] right-0 rounded-l-[2px]"
                          style={{
                            width: `${lvlPct}%`,
                            backgroundColor: 'var(--short-bar-level)',
                          }}
                        />
                        <span className="relative text-left font-medium" style={{ color: 'var(--short)' }}>
                          {formatPrice(level.price, szDecimals, market?.rules?.priceDecimals)}
                        </span>
                        <span className="relative text-right" style={{ color: 'var(--text-primary)' }}>
                          {formatBookQty(level.size, level.price, szDecimals, compactQty, quoteUsd)}
                        </span>
                        <span className="relative text-right" style={{ color: 'var(--text-secondary)' }}>
                          {formatBookQty(level.total, level.price, szDecimals, compactQty, quoteUsd, level.cumUsd)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Independently timestamped BBO Quote & Spread Strip */}
              <div
                data-testid="orderbook-spread-strip"
                className="mx-2 my-1 flex h-[26px] shrink-0 items-center justify-between rounded-md px-2.5 font-mono-num"
                style={{
                  backgroundColor: 'var(--bg-chrome)',
                  border: '1px solid var(--border-hairline)',
                }}
              >
                <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {formatPrice(quoteMid, szDecimals, market?.rules?.priceDecimals)}
                </span>
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  Spread {formatPrice(quoteSpread, szDecimals, market?.rules?.priceDecimals)} · {quoteSpreadPct.toFixed(3)}%
                </span>
              </div>

              {/* Bids (anchored tightly below spread) */}
              {alignment !== 'asks' && (
                <div data-testid="orderbook-bids" className="flex min-h-0 flex-1 flex-col justify-start overflow-hidden">
                  {visibleBids.map((level, idx) => {
                    const cumPct = Math.min(100, (level.total / maxBidTotal) * 100);
                    const lvlPct = Math.min(100, (level.size / maxBidSize) * 100);
                    const inSweep = hovered?.side === 'bid' && idx <= hovered.index;
                    const isEdge = hovered?.side === 'bid' && idx === hovered.index;
                    return (
                      <button
                        key={`bid-${level.price}`}
                        type="button"
                        data-testid="orderbook-bid-row"
                        onClick={() => handlePickLevel(level.price)}
                        onMouseEnter={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          setHovered({
                            side: 'bid',
                            index: idx,
                            rect: { top: r.top, left: r.left, height: r.height },
                          });
                        }}
                        title="Click to populate Limit price"
                        className="relative grid h-[22px] shrink-0 grid-cols-3 items-center px-2.5 font-mono-num text-[11px] transition-colors"
                        style={{
                          backgroundColor: inSweep ? 'var(--bg-hover)' : 'transparent',
                          borderBottom: isEdge ? '1px dashed var(--border-strong)' : '1px solid transparent',
                        }}
                      >
                        {/* Cumulative depth layer */}
                        <span
                          className="pointer-events-none absolute inset-y-[1px] right-0"
                          style={{
                            width: `${cumPct}%`,
                            backgroundColor: 'var(--long-bar-cum)',
                          }}
                        />
                        {/* Individual level bar */}
                        <span
                          className="pointer-events-none absolute inset-y-[2px] right-0 rounded-l-[2px]"
                          style={{
                            width: `${lvlPct}%`,
                            backgroundColor: 'var(--long-bar-level)',
                          }}
                        />
                        <span className="relative text-left font-medium" style={{ color: 'var(--long)' }}>
                          {formatPrice(level.price, szDecimals, market?.rules?.priceDecimals)}
                        </span>
                        <span className="relative text-right" style={{ color: 'var(--text-primary)' }}>
                          {formatBookQty(level.size, level.price, szDecimals, compactQty, quoteUsd)}
                        </span>
                        <span className="relative text-right" style={{ color: 'var(--text-secondary)' }}>
                          {formatBookQty(level.total, level.price, szDecimals, compactQty, quoteUsd, level.cumUsd)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className="grid shrink-0 grid-cols-3 px-2.5 py-1 text-[10px] font-medium"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>Price</span>
            <span className="text-right">Size ({activeCoin})</span>
            <span className="text-right">Time</span>
          </div>
          <div className="flex-1 overflow-y-auto">
            {trades.map((t) => (
              <div
                key={t.id}
                className="grid h-[22px] grid-cols-3 items-center px-2.5 font-mono-num text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="font-medium" style={{ color: t.side === 'buy' ? 'var(--long)' : 'var(--short)' }}>
                  {formatPrice(t.price, szDecimals, market?.rules?.priceDecimals)}
                </span>
                <span className="text-right" style={{ color: 'var(--text-primary)' }}>
                  {formatSize(t.size, t.price, szDecimals)}
                </span>
                <span className="text-right" style={{ color: 'var(--text-muted)' }}>
                  {formatTradeTime(t.timestamp)}
                </span>
              </div>
            ))}
            {trades.length === 0 && (
              <div className="flex h-32 items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
                Waiting for trades...
              </div>
            )}
          </div>
        </div>
      )}

      {/* Floating Left-Anchored Cumulative Sweep VWAP Tooltip */}
      {hovered && sweepStats && typeof document !== 'undefined' &&
        createPortal(
          <div
            data-testid="orderbook-sweep-tooltip"
            className="pointer-events-none fixed z-50 w-[196px] rounded-lg px-3 py-2 font-mono-num text-[11px]"
            style={{
              top: Math.max(60, Math.min(window.innerHeight - 104, hovered.rect.top - 26)),
              left: Math.max(8, hovered.rect.left - 204),
              backgroundColor: 'var(--bg-chrome)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-float)',
            }}
          >
            <div className="mb-1 flex items-center justify-between text-[10px]">
              <span
                className="font-sans font-medium"
                style={{ color: hovered.side === 'ask' ? 'var(--short)' : 'var(--long)' }}
              >
                {hovered.side === 'ask' ? 'Buy Sweep' : 'Sell Sweep'} ({sweepStats.levels} lvls)
              </span>
            </div>
            <div className="space-y-0.5">
              <div className="flex justify-between gap-2">
                <span className="font-sans" style={{ color: 'var(--text-muted)' }}>Avg Price</span>
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  ${formatPrice(sweepStats.avgPrice, szDecimals, market?.rules?.priceDecimals)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans" style={{ color: 'var(--text-muted)' }}>Sum ({activeCoin})</span>
                <span style={{ color: 'var(--text-primary)' }}>
                  {formatSize(sweepStats.sumCoins, sweepStats.avgPrice, szDecimals)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="font-sans" style={{ color: 'var(--text-muted)' }}>Sum (USD)</span>
                <span style={{ color: 'var(--text-secondary)' }}>
                  ${sweepStats.sumUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                </span>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
