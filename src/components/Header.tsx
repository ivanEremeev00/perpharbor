import { VENUES, type VenueId } from '../adapters/types';
import { AlertTriangle, ArrowUpRight, Palette } from 'lucide-react';
import { brandConfig, computeMonogram, sanitizeSingleLineText } from '../config/brand.config';
import {
  formatCompactUsd,
  formatFundingRate,
  formatPct,
  formatPrice,
} from '../engine/perpMath';
import { usePaperStore } from '../engine/paperStore';
import { useBrandStore } from '../store/brandStore';
import { useMarketStore } from '../store/marketStore';
import { CoinSelector } from './CoinSelector';
import { LayoutMenu } from './LayoutMenu';

interface HeaderProps {
  isDesktop: boolean;
}

export function Header({ isDesktop }: HeaderProps) {
  const brandName = useBrandStore((s) => s.brandName);
  const setDrawerOpen = useBrandStore((s) => s.setDrawerOpen);

  const venue = useMarketStore(s => s.venue);
  const setVenue = useMarketStore(s => s.setVenue);
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const markets = useMarketStore((s) => s.markets);
  const feedMode = useMarketStore((s) => s.feedMode);
  const effectiveFeed = useMarketStore((s) => s.effectiveFeed);
  const status = useMarketStore((s) => s.status);
  const statusReason = useMarketStore((s) => s.statusReason);
  const setFeedMode = useMarketStore((s) => s.setFeedMode);

  const storageError = usePaperStore(s => s.storageError);
  const storageRecovered = usePaperStore((s) => s.storageRecovered);
  const dismissStorageRecovered = usePaperStore((s) => s.dismissStorageRecovered);

  const market = markets[activeCoin];
  const statsStale = market?.statsTimestamp !== undefined && Date.now() - market.statsTimestamp > 30_000;
  const markPrice = market?.markPrice ?? 0;
  const szDecimals = market?.szDecimals;
  const change24h = market?.change24hPct ?? 0;
  const funding = market?.fundingRate;
  const fundingTitle = market?.lastFunding
    ? `Last hourly funding ${formatFundingRate(market.lastFunding.rate)} at ${new Date(market.lastFunding.timestamp).toUTCString()}`
    : undefined;
  const vol24h = market?.volume24hUsd ?? 0;
  const oi = market?.openInterestUsd ?? 0;

  const displayBrand = sanitizeSingleLineText(brandName, brandConfig.brandName);
  const monogram = computeMonogram(displayBrand);

  const statusDotColor =
    status === 'live'
      ? 'var(--long)'
      : status === 'demo'
        ? 'var(--accent)'
        : 'var(--warning)';

  const isPositiveChange = change24h >= 0;
  const showOutageBanner = status === 'stale' || status === 'reconnecting';
  const venueSelector = (
    <select aria-label="Market venue" data-testid="venue-selector" value={venue}
      onChange={event => setVenue(event.target.value as VenueId)}
      className="h-7 rounded-md border px-1 text-[11px] font-medium"
      style={{ backgroundColor: 'var(--bg-well)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
      {Object.entries(VENUES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  );

  return (
    <div
      className="shrink-0 select-none"
      style={{
        backgroundColor: 'var(--bg-chrome)',
        borderBottom: '1px solid var(--border-hairline)',
      }}
    >
      <header className="flex h-12 items-center justify-between gap-2 px-2.5 sm:h-[52px] sm:px-3.5">
        {/* Left: Brand + Market selector + Live Ticker Stats */}
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <div className="flex shrink-0 items-center gap-2">
            <div
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg font-mono-num text-[11px] font-semibold tracking-tight"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-contrast)',
              }}
            >
              {monogram}
            </div>
            <span
              data-testid="brand-name-display"
              className="hidden max-w-[120px] truncate text-[13px] font-semibold tracking-tight min-[430px]:inline sm:inline sm:max-w-[165px] sm:text-sm"
              style={{ color: 'var(--text-primary)' }}
            >
              {displayBrand}
            </span>
          </div>

          <div className="h-4 w-px shrink-0" style={{ backgroundColor: 'var(--border-hairline)' }} />

          {isDesktop && venueSelector}
          <CoinSelector />

          {/* Authoritative mark price + tinted 24h% pill (desktop/tablet inline) */}
          <div className="hidden items-center gap-2 sm:flex">
            <span
              data-testid="header-mark-price"
              className="font-mono-num text-[15px] font-semibold tracking-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              {markPrice > 0 ? `$${formatPrice(markPrice, szDecimals, market?.rules?.priceDecimals)}` : '—'}
            </span>
            <span
              className="font-mono-num rounded-md px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: isPositiveChange ? 'var(--long-bg)' : 'var(--short-bg)',
                color: isPositiveChange ? 'var(--long)' : 'var(--short)',
              }}
            >
              {market && Number.isFinite(change24h) ? formatPct(change24h) : '—'}
            </span>
          </div>

          {statsStale && <span className="text-[10px]" style={{ color: 'var(--warning)' }}>Stats stale</span>}

          {/* Institutional micro-stats strip (wide screens) */}
          <div className="hidden items-center gap-3.5 pl-1 lg:flex">
            <div className="h-4 w-px" style={{ backgroundColor: 'var(--border-hairline)' }} />
            <div className="flex flex-col leading-tight" title={fundingTitle}>
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {venue === 'lighter' && feedMode === 'live' ? 'Est. 1h Funding' : '1h Funding'}
              </span>
              <span
                className="font-mono-num text-[12px]"
                style={{ color: (funding ?? 0) >= 0 ? 'var(--long)' : 'var(--short)' }}
              >
                {funding != null ? formatFundingRate(funding) : '—'}
              </span>
            </div>
            <div className="h-4 w-px" style={{ backgroundColor: 'var(--border-hairline)' }} />
            <div className="flex flex-col leading-tight">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                24h Volume
              </span>
              <span className="font-mono-num text-[12px]" style={{ color: 'var(--text-primary)' }}>
                {vol24h > 0 ? formatCompactUsd(vol24h) : '—'}
              </span>
            </div>
            <div className="hidden h-4 w-px xl:block" style={{ backgroundColor: 'var(--border-hairline)' }} />
            <div className="hidden flex-col leading-tight xl:flex">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Open Interest
              </span>
              <span className="font-mono-num text-[12px]" style={{ color: 'var(--text-primary)' }}>
                {oi > 0 ? formatCompactUsd(oi) : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Feed toggle, Try Your Brand, Layout menu, White-Label CTA */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {/* Feed Mode Toggle */}
          <div
            data-testid="feed-source-control"
            className="flex items-center rounded-lg p-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--bg-well)',
              border: '1px solid var(--border-hairline)',
            }}
          >
            <button
              type="button"
              data-testid="feed-toggle-live"
              onClick={() => setFeedMode('live')}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors sm:gap-1.5 sm:px-2"
              style={{
                backgroundColor: effectiveFeed === 'live' ? 'var(--bg-elevated)' : 'transparent',
                color: effectiveFeed === 'live' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor: feedMode === 'live' ? statusDotColor : 'var(--text-muted)',
                }}
              />
              <span>{status === 'archived' ? 'Archived' : feedMode === 'demo' || status === 'live' ? 'Live' : status === 'connecting' ? 'Connecting' : status === 'stale' ? 'Stale' : 'Offline'}</span>
            </button>
            <button
              type="button"
              data-testid="feed-toggle-demo"
              onClick={() => setFeedMode('demo')}
              className="rounded-md px-1.5 py-1 transition-colors sm:px-2"
              style={{
                backgroundColor: effectiveFeed === 'demo' ? 'var(--bg-elevated)' : 'transparent',
                color: effectiveFeed === 'demo' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {status === 'fallback_demo' ? 'Demo (Fallback)' : 'Demo'}
            </button>
          </div>

          {/* Sleek Accent-Tinted Outlined Try Your Brand Pill */}
          <button
            type="button"
            data-testid="try-your-brand-btn"
            onClick={() => setDrawerOpen(true)}
            className="ph-brand-pill flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium sm:px-2.5"
          >
            <Palette className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Try Your Brand</span>
            <span className="sm:hidden">Brand</span>
          </button>

          {isDesktop && <LayoutMenu />}

          {/* Quiet Ghost White-Label CTA */}
          <a
            href={brandConfig.ctaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="ph-ghost-btn hidden h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium lg:flex"
          >
            <span>{brandConfig.ctaLabel}</span>
            <ArrowUpRight className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
          </a>
        </div>
      </header>

      {!isDesktop && (
        <div className="flex items-center gap-2 px-2.5 pb-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {venueSelector}
          <span>{activeCoin}-PERP · {feedMode === 'demo' ? 'Simulated data' : 'Mainnet'}</span>
        </div>
      )}

      {/* Visible Feed Outage / Fallback Banner (P1-01) */}
      {status === 'archived' && <p role="status" className="px-3 py-1 text-xs">
        {activeCoin} is archived. You can view the Paper account and cancel open orders. Prices and trading are unavailable.
      </p>}
      {showOutageBanner && (
        <div
          data-testid="feed-outage-banner"
          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderTop: '1px solid var(--warning)',
            color: 'var(--warning)',
          }}
        >
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              <strong>
                {VENUES[venue]} {status === 'stale' ? 'depth stale.' : 'disconnected.'}
              </strong>{' '}
              {statusReason ?? 'Paper trading resumes with a fresh order book.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setFeedMode('live')}
            className="rounded-md px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--bg-well)',
              border: '1px solid var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Storage Recovery Notice (P1-10) */}
      {(storageError || storageRecovered) && (
        <div
          data-testid="storage-recovered-banner"
          className="flex items-center justify-between gap-2 px-3.5 py-1 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderTop: '1px solid var(--border-hairline)',
            color: 'var(--text-secondary)',
          }}
        >
          <span role="alert">{storageError ?? 'Local Paper account data is damaged or incomplete. Changes are blocked until the stored data is restored.'}</span>
          <button hidden={Boolean(storageError)}
            type="button"
            onClick={dismissStorageRecovered}
            className="text-[11px] font-medium hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Compact mobile live ticker bar */}
      <div
        className="flex items-center justify-between px-2.5 py-1 text-[11px] sm:hidden"
        style={{
          backgroundColor: 'var(--bg-well)',
          borderTop: '1px solid var(--border-hairline)',
        }}
      >
        <div className="flex items-center gap-2">
          <span
            data-testid="mobile-mark-price"
            className="font-mono-num text-xs font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            {markPrice > 0 ? `$${formatPrice(markPrice, szDecimals, market?.rules?.priceDecimals)}` : '—'}
          </span>
          <span
            className="font-mono-num rounded px-1 py-0.5 text-[10px] font-medium"
            style={{
              backgroundColor: isPositiveChange ? 'var(--long-bg)' : 'var(--short-bg)',
              color: isPositiveChange ? 'var(--long)' : 'var(--short)',
            }}
          >
            {market && Number.isFinite(change24h) ? formatPct(change24h) : '—'}
          </span>
        </div>
        <div className="flex items-center gap-3 font-mono-num text-[10px]">
          <span style={{ color: 'var(--text-muted)' }}>
            {venue === 'lighter' && feedMode === 'live' ? 'Est. 1h' : 'Fund'}{' '}
            <span style={{ color: (funding ?? 0) >= 0 ? 'var(--long)' : 'var(--short)' }}>
              {funding != null ? formatFundingRate(funding) : '—'}
            </span>
          </span>
          <span style={{ color: 'var(--text-muted)' }}>
            Vol <span style={{ color: 'var(--text-primary)' }}>{vol24h > 0 ? formatCompactUsd(vol24h) : '—'}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
