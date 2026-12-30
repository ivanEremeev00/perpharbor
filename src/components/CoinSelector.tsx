import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { brandConfig } from '../config/brand.config';
import { formatCompactUsd, formatPct, formatPrice } from '../engine/perpMath';
import { useMarketStore } from '../store/marketStore';

export function CoinSelector() {
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const markets = useMarketStore((s) => s.markets);
  const setActiveCoin = useMarketStore((s) => s.setActiveCoin);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    searchInputRef.current?.focus();
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const sortedMarkets = useMemo(() => {
    const pinnedSet = new Set<string>(brandConfig.defaultMarkets);
    const list = Object.values(markets);

    // Only show placeholder defaults while the feed's universe has not arrived yet (P1-02)
    if (list.length === 0) {
      for (const coin of brandConfig.defaultMarkets) {
        list.push({
          coin,
          markPrice: 0,
          midPrice: 0,
          lastPrice: 0,
          bestBid: 0,
          bestAsk: 0,
          prevDayPrice: 0,
          change24hPct: 0,
          fundingRate: 0,
          openInterestUsd: 0,
          volume24hUsd: 0,
          maxLeverage: 20,
          szDecimals: 2,
        });
      }
    }

    const q = query.trim().toUpperCase();
    const filtered = q ? list.filter((m) => m.coin.toUpperCase().includes(q)) : list;

    return filtered.sort((a, b) => {
      const aPinned = pinnedSet.has(a.coin) ? 0 : 1;
      const bPinned = pinnedSet.has(b.coin) ? 0 : 1;
      if (aPinned !== bPinned) return aPinned - bPinned;
      if (aPinned === 0 && bPinned === 0) {
        return brandConfig.defaultMarkets.indexOf(a.coin) - brandConfig.defaultMarkets.indexOf(b.coin);
      }
      return b.volume24hUsd - a.volume24hUsd;
    });
  }, [markets, query]);

  const activeMarket = markets[activeCoin];

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="coin-selector-trigger"
        className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 text-left transition-colors sm:gap-2 sm:px-2.5"
        style={{
          backgroundColor: open ? 'var(--bg-hover)' : 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <span className="text-xs font-bold tracking-wide" style={{ color: 'var(--text-primary)' }}>
          {activeCoin}-PERP
        </span>
        {activeMarket && activeMarket.maxLeverage > 0 && (
          <span
            className="hidden rounded px-1 py-0.5 text-[10px] font-semibold sm:inline-block"
            style={{
              backgroundColor: 'var(--bg-hover)',
              color: 'var(--accent)',
            }}
          >
            {activeMarket.maxLeverage}x
          </span>
        )}
        <ChevronDown className="h-3.5 w-3.5" style={{ color: 'var(--text-secondary)' }} />
      </button>

      {open && (
        <div
          className="absolute left-0 top-full z-50 mt-1.5 w-[310px] max-w-[calc(100vw-24px)] rounded-md shadow-2xl"
          style={{
            backgroundColor: 'var(--bg-panel)',
            border: '1px solid var(--border-strong)',
          }}
        >
          <div className="p-2" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
            <div
              className="flex items-center gap-2 rounded px-2 py-1.5"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <Search className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search perp market..."
                className="w-full bg-transparent text-xs outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
            </div>
          </div>

          <div
            className="grid grid-cols-[1.1fr_1fr_0.8fr_0.8fr] px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-subtle)' }}
          >
            <span>Market</span>
            <span className="text-right">Mark</span>
            <span className="text-right">24h %</span>
            <span className="text-right">Vol</span>
          </div>

          <div className="max-h-72 overflow-y-auto py-1">
            {sortedMarkets.slice(0, 60).map((m) => {
              const isSelected = m.coin === activeCoin;
              const isUp = m.change24hPct >= 0;
              return (
                <button
                  key={m.coin}
                  type="button"
                  data-testid={`coin-option-${m.coin}`}
                  onClick={() => {
                    setActiveCoin(m.coin);
                    setOpen(false);
                    setQuery('');
                  }}
                  className="grid w-full grid-cols-[1.1fr_1fr_0.8fr_0.8fr] items-center px-3 py-1.5 text-xs transition-colors hover:opacity-95"
                  style={{
                    backgroundColor: isSelected ? 'var(--bg-hover)' : 'transparent',
                  }}
                >
                  <span className="flex items-center gap-1.5 text-left font-semibold" style={{ color: 'var(--text-primary)' }}>
                    <span>{m.coin}</span>
                    <span className="text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>
                      {m.maxLeverage}x
                    </span>
                  </span>
                  <span className="font-mono-num text-right" style={{ color: 'var(--text-primary)' }}>
                    {m.markPrice > 0 ? formatPrice(m.markPrice, m.szDecimals) : '—'}
                  </span>
                  <span
                    className="font-mono-num text-right"
                    style={{ color: isUp ? 'var(--long)' : 'var(--short)' }}
                  >
                    {m.markPrice > 0 ? formatPct(m.change24hPct) : '—'}
                  </span>
                  <span className="font-mono-num text-right text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    {m.volume24hUsd > 0 ? formatCompactUsd(m.volume24hUsd) : '—'}
                  </span>
                </button>
              );
            })}
            {sortedMarkets.length === 0 && (
              <div className="px-3 py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                No markets match &ldquo;{query}&rdquo;
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
