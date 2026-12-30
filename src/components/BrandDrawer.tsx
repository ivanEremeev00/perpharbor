import { useState } from 'react';
import { Check, Copy, RotateCcw, Sparkles, X } from 'lucide-react';
import {
  brandConfig,
  generateBrandConfigSnippet,
  MAX_BUILDER_FEE_BPS,
} from '../config/brand.config';
import { THEME_LIST } from '../config/themes';
import { useBrandStore } from '../store/brandStore';

export function BrandDrawer() {
  const drawerOpen = useBrandStore((s) => s.drawerOpen);
  const brandName = useBrandStore((s) => s.brandName);
  const themeId = useBrandStore((s) => s.themeId);
  const accentColor = useBrandStore((s) => s.accentColor);
  const builderFeeBps = useBrandStore((s) => s.builderFeeBps);
  const setBrandName = useBrandStore((s) => s.setBrandName);
  const setThemeId = useBrandStore((s) => s.setThemeId);
  const setAccentColor = useBrandStore((s) => s.setAccentColor);
  const setBuilderFeeBps = useBrandStore((s) => s.setBuilderFeeBps);
  const setDrawerOpen = useBrandStore((s) => s.setDrawerOpen);
  const resetBrand = useBrandStore((s) => s.resetBrand);

  const [copied, setCopied] = useState(false);

  if (!drawerOpen) return null;

  const activeTheme = THEME_LIST.find((t) => t.id === themeId) ?? THEME_LIST[0]!;
  const snippet = generateBrandConfigSnippet({
    brandName,
    themeId,
    accentColor,
    builderFeeBps,
    builderAddress: brandConfig.builderAddress,
  });

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = snippet;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)' }}
      onClick={() => setDrawerOpen(false)}
    >
      <aside
        data-testid="brand-drawer"
        className="flex h-full w-full max-w-[400px] flex-col overflow-hidden shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderLeft: '1px solid var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-4 py-3"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4" style={{ color: 'var(--accent)' }} />
            <div>
              <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                Try Your Brand
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Live white-label preview · exports 1-file config
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close brand panel"
            data-testid="brand-drawer-close"
            onClick={() => setDrawerOpen(false)}
            className="rounded p-1.5 transition-colors"
            style={{ color: 'var(--text-secondary)', backgroundColor: 'var(--bg-elevated)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Controls */}
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {/* Brand Name */}
          <div className="space-y-1.5">
            <label
              htmlFor="brand-name-input"
              className="block text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-secondary)' }}
            >
              Exchange / Terminal Name
            </label>
            <input
              id="brand-name-input"
              data-testid="brand-name-input"
              type="text"
              maxLength={48}
              value={brandName}
              onChange={(e) => setBrandName(e.target.value)}
              placeholder={brandConfig.brandName}
              className="w-full rounded px-3 py-2 text-sm font-medium outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {/* Curated Themes */}
          <div className="space-y-2">
            <span
              className="block text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-secondary)' }}
            >
              Institutional Theme Preset
            </span>
            <div className="grid grid-cols-2 gap-2">
              {THEME_LIST.map((preset) => {
                const selected = preset.id === themeId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`theme-preset-${preset.id}`}
                    onClick={() => setThemeId(preset.id, true)}
                    className="flex flex-col gap-2 rounded-md p-2.5 text-left transition-all"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      border: selected
                        ? '1.5px solid var(--accent)'
                        : '1px solid var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {preset.name}
                      </span>
                      <span
                        className="h-3 w-3 rounded-full"
                        style={{ backgroundColor: preset.defaultAccent }}
                      />
                    </div>
                    <div className="flex h-2.5 w-full overflow-hidden rounded-sm">
                      <span className="flex-1" style={{ backgroundColor: preset.colors.bgCanvas }} />
                      <span className="flex-1" style={{ backgroundColor: preset.colors.bgPanel }} />
                      <span className="flex-1" style={{ backgroundColor: preset.colors.long }} />
                      <span className="flex-1" style={{ backgroundColor: preset.colors.short }} />
                      <span className="flex-1" style={{ backgroundColor: preset.defaultAccent }} />
                    </div>
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {preset.subtitle}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Accent */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-secondary)' }}
              >
                Brand Accent Color
              </span>
              <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {accentColor.toUpperCase()}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeTheme.swatches.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Select accent ${hex}`}
                  onClick={() => setAccentColor(hex)}
                  className="h-7 w-7 rounded-full transition-transform hover:scale-105"
                  style={{
                    backgroundColor: hex,
                    outline:
                      accentColor.toLowerCase() === hex.toLowerCase()
                        ? '2px solid var(--text-primary)'
                        : '1px solid var(--border-strong)',
                    outlineOffset: '2px',
                  }}
                />
              ))}
              <label
                className="flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <span>Custom</span>
                <input
                  type="color"
                  value={accentColor}
                  onChange={(e) => setAccentColor(e.target.value)}
                  className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
                />
              </label>
            </div>
          </div>

          {/* Builder Fee BPS (Hyperliquid 0..10 bps perp cap) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label
                htmlFor="builder-fee-slider"
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-secondary)' }}
              >
                Simulated Builder Fee (0–{MAX_BUILDER_FEE_BPS} bps)
              </label>
              <span className="font-mono-num text-xs font-semibold" style={{ color: 'var(--accent)' }}>
                {builderFeeBps.toFixed(1)} bps ({(builderFeeBps / 100).toFixed(3)}%)
              </span>
            </div>
            <input
              id="builder-fee-slider"
              data-testid="builder-fee-slider"
              type="range"
              min={0}
              max={MAX_BUILDER_FEE_BPS}
              step={0.5}
              value={builderFeeBps}
              onChange={(e) => setBuilderFeeBps(parseFloat(e.target.value))}
              className="ph-slider w-full"
            />
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Hyperliquid caps perp builder fees at {MAX_BUILDER_FEE_BPS} bps (0.10%).{' '}
              {brandConfig.builderAddress
                ? `Configured recipient: ${brandConfig.builderAddress.slice(0, 8)}…${brandConfig.builderAddress.slice(-6)}.`
                : 'No recipient address configured by default (paper preview only).'}
            </p>
          </div>

          {/* Ready Snippet */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-secondary)' }}
              >
                Ready brand.config.ts
              </span>
              <button
                type="button"
                data-testid="copy-brand-config-btn"
                onClick={handleCopy}
                className="flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-contrast)',
                }}
              >
                {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? 'Copied!' : 'Copy Config'}</span>
              </button>
            </div>
            <pre
              data-testid="brand-config-snippet"
              className="font-mono-num max-h-48 overflow-auto rounded p-2.5 text-[11px] leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {snippet}
            </pre>
          </div>
        </div>

        {/* Footer */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
          style={{ borderTop: '1px solid var(--border-subtle)' }}
        >
          <button
            type="button"
            onClick={resetBrand}
            className="flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
          <div className="flex items-center gap-3 text-xs">
            <a
              href="/THIRD_PARTY_NOTICES.txt"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:underline"
              style={{ color: 'var(--text-muted)' }}
            >
              Notices
            </a>
            <a
              href={brandConfig.ctaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              Turnkey deploy &rarr;
            </a>
          </div>
        </div>
      </aside>
    </div>
  );
}
