import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { savedPaperMarkets } from '../engine/paperStore';
import { brandConfig } from '../config/brand.config';
import { formatCompactUsd, formatPct, formatPrice } from '../engine/perpMath';
import { useMarketStore } from '../store/marketStore';

export function CoinSelector() {
  const venue = useMarketStore(s => s.venue);
  const feed = useMarketStore(s => s.feedMode);
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const directoryReady = useMarketStore(s => s.directoryReady);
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

  const saved = useMemo(() => {
    if (!open) return [];
    const q = query.trim().toUpperCase();
    return savedPaperMarkets(venue, feed, markets).filter(coin => !markets[coin] && coin.toUpperCase().includes(q));
  }, [open, venue, feed, markets, query]);
  const activeMarket = markets[activeCoin];

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="coin-selector-trigger"
        className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-left transition-colors sm:gap-2"
        style={{
          backgroundColor: open ? 'var(--bg-hover)' : 'var(--bg-elevated)',
          border: open ? '1px solid var(--accent-border)' : '1px solid var(--border-subtle)',
        }}
      >
        <span className="text-[13px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          {activeCoin}-PERP
        </span>
        {activeMarket && activeMarket.maxLeverage > 0 && (
          <span
            className="hidden rounded px-1.5 py-0.5 font-mono-num text-[10px] font-medium sm:inline-block"
            style={{
              backgroundColor: 'var(--accent-soft)',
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
          data-testid="market-menu"
          className="fixed left-3 z-50 mt-2 w-[320px] sm:absolute sm:left-0 sm:top-full max-w-[calc(100vw-24px)] overflow-hidden rounded-xl"
          style={{
            backgroundColor: 'var(--bg-chrome)',
            border: '1px solid var(--border-strong)',
            boxShadow: 'var(--shadow-float)',
          }}
        >
          <div className="p-2.5" style={{ borderBottom: '1px solid var(--border-hairline)' }}>
            <div
              className="flex items-center gap-2 rounded-lg px-2.5 py-1.5"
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
            className="grid grid-cols-[1.1fr_1fr_0.8fr_0.8fr] px-3 py-1.5 text-[11px] font-medium"
            style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-hairline)' }}
          >
            <span>Market</span>
            <span className="text-right">Mark</span>
            <span className="text-right">24h</span>
            <span className="text-right">Volume</span>
          </div>

          <div className="max-h-72 overflow-y-auto py-1" style={{ backgroundColor: 'var(--bg-well)' }}>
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
                  className="grid w-full grid-cols-[1.1fr_1fr_0.8fr_0.8fr] items-center px-3 py-2 text-xs transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <span className="flex items-center gap-1.5 text-left font-medium" style={{ color: 'var(--text-primary)' }}>
                    <span>{m.coin}</span>
                    <span className="font-mono-num text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {m.maxLeverage}x
                    </span>
                  </span>
                  <span className="font-mono-num text-right" style={{ color: 'var(--text-primary)' }}>
                    {m.markPrice > 0 ? formatPrice(m.markPrice, m.szDecimals, m.rules?.priceDecimals) : '—'}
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
            {saved.map(coin => (
              <button type="button" className="flex w-full justify-between px-3 py-2 text-xs" key={coin}
                data-testid={`coin-option-${coin}`} onClick={() => { setActiveCoin(coin); setOpen(false); setQuery(''); }}>
                <span>{coin}</span><span>{directoryReady ? 'Archived Paper account' : 'Saved account · awaiting directory'}</span>
              </button>
            ))}
            {sortedMarkets.length === 0 && saved.length === 0 && (
              <div className="px-3 py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                {directoryReady ? <>No markets match &ldquo;{query}&rdquo;</> : 'Waiting for market directory'}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
