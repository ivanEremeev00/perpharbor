import { useMemo, useState } from 'react';
import { formatPrice, formatSize } from '../engine/perpMath';
import { usePaperStore } from '../engine/paperStore';
import { useMarketStore } from '../store/marketStore';

type BookTab = 'book' | 'trades';

function formatTradeTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function OrderBookPanel() {
  const [tab, setTab] = useState<BookTab>('book');
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const orderBook = useMarketStore((s) => s.orderBook);
  const trades = useMarketStore((s) => s.trades);
  const markPrice = useMarketStore((s) => s.markets[s.activeCoin]?.markPrice ?? s.orderBook?.midPrice ?? 0);
  const setSelectedLimitPrice = usePaperStore((s) => s.setSelectedLimitPrice);

  const visibleAsks = useMemo(() => {
    if (!orderBook) return [];
    // Show closest 14 asks, ordered highest on top -> best ask closest to spread
    return orderBook.asks.slice(0, 14).reverse();
  }, [orderBook]);

  const visibleBids = useMemo(() => {
    if (!orderBook) return [];
    return orderBook.bids.slice(0, 14);
  }, [orderBook]);

  const maxAskTotal = useMemo(
    () => Math.max(...visibleAsks.map((a) => a.total), 1e-9),
    [visibleAsks],
  );
  const maxBidTotal = useMemo(
    () => Math.max(...visibleBids.map((b) => b.total), 1e-9),
    [visibleBids],
  );

  return (
    <div
      data-testid="orderbook-panel"
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-panel)' }}
    >
      {/* Tabs */}
      <div
        className="flex items-center justify-between px-2 py-1"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTab('book')}
            className="rounded px-2 py-1 text-[11px] font-semibold transition-colors"
            style={{
              backgroundColor: tab === 'book' ? 'var(--bg-hover)' : 'transparent',
              color: tab === 'book' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Order Book
          </button>
          <button
            type="button"
            onClick={() => setTab('trades')}
            className="rounded px-2 py-1 text-[11px] font-semibold transition-colors"
            style={{
              backgroundColor: tab === 'trades' ? 'var(--bg-hover)' : 'transparent',
              color: tab === 'trades' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Trades
          </button>
        </div>
        <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
          {activeCoin}
        </span>
      </div>

      {tab === 'book' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Column Headers */}
          <div
            className="grid grid-cols-3 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>Price</span>
            <span className="text-right">Size</span>
            <span className="text-right">Total</span>
          </div>

          {!orderBook ? (
            <div className="flex flex-1 items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Loading L2 book...
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              {/* Asks (anchored tightly above spread) */}
              <div className="flex flex-1 flex-col justify-end">
                {visibleAsks.map((level) => {
                  const depthPct = Math.min(100, (level.total / maxAskTotal) * 100);
                  return (
                    <button
                      key={`ask-${level.price}`}
                      type="button"
                      onClick={() => setSelectedLimitPrice(level.price)}
                      title="Click to populate Limit price"
                      className="relative grid grid-cols-3 items-center px-2.5 py-[3px] font-mono-num text-[11px] transition-opacity hover:opacity-90"
                    >
                      <span
                        className="pointer-events-none absolute inset-y-0 right-0"
                        style={{
                          width: `${depthPct}%`,
                          backgroundColor: 'var(--short-bar)',
                        }}
                      />
                      <span className="relative text-left font-medium" style={{ color: 'var(--short)' }}>
                        {formatPrice(level.price)}
                      </span>
                      <span className="relative text-right" style={{ color: 'var(--text-primary)' }}>
                        {formatSize(level.size, level.price)}
                      </span>
                      <span className="relative text-right" style={{ color: 'var(--text-secondary)' }}>
                        {formatSize(level.total, level.price)}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Mid & Spread */}
              <div
                className="my-1 flex items-center justify-between px-2.5 py-1.5 font-mono-num"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderTop: '1px solid var(--border-subtle)',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  {formatPrice(orderBook.midPrice || markPrice)}
                </span>
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  Spread {formatPrice(orderBook.spread)} ({orderBook.spreadPct.toFixed(3)}%)
                </span>
              </div>

              {/* Bids (anchored tightly below spread) */}
              <div className="flex flex-1 flex-col justify-start">
                {visibleBids.map((level) => {
                  const depthPct = Math.min(100, (level.total / maxBidTotal) * 100);
                  return (
                    <button
                      key={`bid-${level.price}`}
                      type="button"
                      onClick={() => setSelectedLimitPrice(level.price)}
                      title="Click to populate Limit price"
                      className="relative grid grid-cols-3 items-center px-2.5 py-[3px] font-mono-num text-[11px] transition-opacity hover:opacity-90"
                    >
                      <span
                        className="pointer-events-none absolute inset-y-0 right-0"
                        style={{
                          width: `${depthPct}%`,
                          backgroundColor: 'var(--long-bar)',
                        }}
                      />
                      <span className="relative text-left font-medium" style={{ color: 'var(--long)' }}>
                        {formatPrice(level.price)}
                      </span>
                      <span className="relative text-right" style={{ color: 'var(--text-primary)' }}>
                        {formatSize(level.size, level.price)}
                      </span>
                      <span className="relative text-right" style={{ color: 'var(--text-secondary)' }}>
                        {formatSize(level.total, level.price)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className="grid grid-cols-3 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>Price</span>
            <span className="text-right">Size</span>
            <span className="text-right">Time</span>
          </div>
          <div className="flex-1 overflow-y-auto">
            {trades.map((t) => (
              <div
                key={t.id}
                className="grid grid-cols-3 items-center px-2.5 py-[3px] font-mono-num text-[11px]"
              >
                <span style={{ color: t.side === 'buy' ? 'var(--long)' : 'var(--short)' }}>
                  {formatPrice(t.price)}
                </span>
                <span className="text-right" style={{ color: 'var(--text-primary)' }}>
                  {formatSize(t.size, t.price)}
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
    </div>
  );
}
