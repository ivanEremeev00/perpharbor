import { AlertTriangle, ArrowUpRight, Palette, RotateCcw } from 'lucide-react';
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

interface HeaderProps {
  onResetLayout?: () => void;
  isDesktop: boolean;
}

export function Header({ onResetLayout, isDesktop }: HeaderProps) {
  const brandName = useBrandStore((s) => s.brandName);
  const setDrawerOpen = useBrandStore((s) => s.setDrawerOpen);

  const activeCoin = useMarketStore((s) => s.activeCoin);
  const markets = useMarketStore((s) => s.markets);
  const feedMode = useMarketStore((s) => s.feedMode);
  const effectiveFeed = useMarketStore((s) => s.effectiveFeed);
  const status = useMarketStore((s) => s.status);
  const statusReason = useMarketStore((s) => s.statusReason);
  const setFeedMode = useMarketStore((s) => s.setFeedMode);

  const storageRecovered = usePaperStore((s) => s.storageRecovered);
  const dismissStorageRecovered = usePaperStore((s) => s.dismissStorageRecovered);

  const market = markets[activeCoin];
  const markPrice = market?.markPrice ?? 0;
  const szDecimals = market?.szDecimals;
  const change24h = market?.change24hPct ?? 0;
  const funding = market?.fundingRate ?? 0;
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
  const showOutageBanner = status === 'fallback_demo' || status === 'reconnecting';

  return (
    <div
      className="shrink-0"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderBottom: '1px solid var(--border-subtle)',
      }}
    >
      <header className="flex h-12 items-center justify-between gap-2 px-2 sm:px-3">
        {/* Left: Brand + Market selector + Live Ticker Stats */}
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <div
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded font-mono-num text-[11px] font-bold tracking-tight"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-contrast)',
              }}
            >
              {monogram}
            </div>
            <span
              data-testid="brand-name-display"
              className="max-w-[92px] truncate text-xs font-bold tracking-tight sm:max-w-[180px] sm:text-sm"
              style={{ color: 'var(--text-primary)' }}
            >
              {displayBrand}
            </span>
          </div>

          <div className="h-5 w-px shrink-0" style={{ backgroundColor: 'var(--border-subtle)' }} />

          <CoinSelector />

          {/* Authoritative mark price (desktop/tablet inline) */}
          <div className="hidden items-baseline gap-1.5 sm:flex">
            <span
              data-testid="header-mark-price"
              className="font-mono-num text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {markPrice > 0 ? `$${formatPrice(markPrice, szDecimals)}` : '—'}
            </span>
            <span
              className="font-mono-num text-[11px] font-medium"
              style={{ color: isPositiveChange ? 'var(--long)' : 'var(--short)' }}
            >
              {formatPct(change24h)}
            </span>
          </div>

          {/* Institutional ticker strip (wide screens) */}
          <div className="hidden items-center gap-4 pl-2 lg:flex">
            <div className="flex flex-col leading-tight">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                1h Funding
              </span>
              <span
                className="font-mono-num text-[11px] font-medium"
                style={{ color: funding >= 0 ? 'var(--long)' : 'var(--short)' }}
              >
                {formatFundingRate(funding)}
              </span>
            </div>
            <div className="flex flex-col leading-tight">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                24h Volume
              </span>
              <span className="font-mono-num text-[11px] font-medium" style={{ color: 'var(--text-primary)' }}>
                {vol24h > 0 ? formatCompactUsd(vol24h) : '—'}
              </span>
            </div>
            <div className="hidden flex-col leading-tight xl:flex">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Open Interest
              </span>
              <span className="font-mono-num text-[11px] font-medium" style={{ color: 'var(--text-primary)' }}>
                {oi > 0 ? formatCompactUsd(oi) : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Right: Feed toggle, Try Your Brand, Reset Layout, White-Label CTA */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {/* Feed Mode Toggle — reflects EFFECTIVE active source clearly (P1-01) */}
          <div
            data-testid="feed-source-control"
            className="flex items-center rounded p-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <button
              type="button"
              data-testid="feed-toggle-live"
              onClick={() => setFeedMode('live')}
              className="flex items-center gap-1 rounded px-1.5 py-1 transition-colors sm:gap-1.5 sm:px-2"
              style={{
                backgroundColor: effectiveFeed === 'live' ? 'var(--bg-hover)' : 'transparent',
                color: effectiveFeed === 'live' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor: feedMode === 'live' ? statusDotColor : 'var(--text-muted)',
                }}
              />
              <span className="hidden sm:inline">Live HL</span>
              <span className="sm:hidden">Live</span>
            </button>
            <button
              type="button"
              data-testid="feed-toggle-demo"
              onClick={() => setFeedMode('demo')}
              className="rounded px-1.5 py-1 transition-colors sm:px-2"
              style={{
                backgroundColor: effectiveFeed === 'demo' ? 'var(--bg-hover)' : 'transparent',
                color: effectiveFeed === 'demo' ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {status === 'fallback_demo' ? 'Demo (Fallback)' : 'Demo'}
            </button>
          </div>

          {/* Killer Feature: Try Your Brand */}
          <button
            type="button"
            data-testid="try-your-brand-btn"
            onClick={() => setDrawerOpen(true)}
            className="flex items-center gap-1.5 rounded px-2 py-1.5 text-xs font-semibold transition-opacity hover:opacity-90 sm:px-2.5"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-contrast)',
            }}
          >
            <Palette className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Try Your Brand</span>
            <span className="sm:hidden">Brand</span>
          </button>

          {/* Reset Layout (Desktop) */}
          {isDesktop && onResetLayout && (
            <button
              type="button"
              onClick={onResetLayout}
              title="Reset workspace layout"
              className="hidden items-center gap-1 rounded px-2 py-1.5 text-[11px] font-medium transition-colors md:flex"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <RotateCcw className="h-3 w-3" />
              <span className="hidden xl:inline">Reset Layout</span>
            </button>
          )}

          {/* Subtle White-Label CTA */}
          <a
            href={brandConfig.ctaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden items-center gap-1 rounded px-2 py-1.5 text-[11px] font-medium transition-colors lg:flex"
            style={{
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <span>{brandConfig.ctaLabel}</span>
            <ArrowUpRight className="h-3 w-3" style={{ color: 'var(--accent)' }} />
          </a>
        </div>
      </header>

      {/* Visible Feed Outage / Fallback Banner (P1-01) */}
      {showOutageBanner && (
        <div
          data-testid="feed-outage-banner"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px]"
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
                {status === 'fallback_demo'
                  ? 'Effective Source: Demo Feed (Fallback).'
                  : 'Live HL Reconnecting.'}
              </strong>{' '}
              {statusReason ?? 'Live paper account is paused until fresh Hyperliquid data arrives.'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setFeedMode('live')}
            className="rounded px-2 py-0.5 text-[10px] font-semibold"
            style={{
              backgroundColor: 'var(--bg-panel)',
              border: '1px solid var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            Retry Live HL
          </button>
        </div>
      )}

      {/* Storage Recovery Notice (P1-10) */}
      {storageRecovered && (
        <div
          data-testid="storage-recovered-banner"
          className="flex items-center justify-between gap-2 px-3 py-1 text-[11px]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderTop: '1px solid var(--border-strong)',
            color: 'var(--text-secondary)',
          }}
        >
          <span>Incompatible or damaged local paper account data was safely recovered.</span>
          <button
            type="button"
            onClick={dismissStorageRecovered}
            className="text-[10px] font-semibold hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Mobile compact live ticker bar */}
      <div
        className="flex items-center justify-between px-2.5 py-1.5 text-[11px] sm:hidden"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderTop: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex items-baseline gap-2">
          <span
            data-testid="mobile-mark-price"
            className="font-mono-num text-xs font-bold"
            style={{ color: 'var(--text-primary)' }}
          >
            {markPrice > 0 ? `$${formatPrice(markPrice, szDecimals)}` : '—'}
          </span>
          <span
            className="font-mono-num font-semibold"
            style={{ color: isPositiveChange ? 'var(--long)' : 'var(--short)' }}
          >
            {formatPct(change24h)}
          </span>
        </div>
        <div className="flex items-center gap-3 font-mono-num text-[10px]">
          <span style={{ color: 'var(--text-muted)' }}>
            Fund{' '}
            <span style={{ color: funding >= 0 ? 'var(--long)' : 'var(--short)' }}>
              {formatFundingRate(funding)}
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
