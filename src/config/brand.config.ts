export type ThemeId = 'obsidian' | 'emerald' | 'editorial' | 'cobalt';

/** Published Hyperliquid perpetual builder fee cap (10 bps = 0.10%) */
export const MAX_BUILDER_FEE_BPS = 10;

export interface BrandConfig {
  /** Displayed in header, page title, and brand drawer */
  brandName: string;
  /** Short positioning line shown in metadata and brand panel */
  tagline: string;
  /** Two-letter monogram or custom symbol mark in the logo badge */
  logoAccent: string;
  /** Default institutional theme preset */
  defaultTheme: ThemeId;
  /** Primary brand accent hex color */
  accentColor: string;
  /**
   * Optional Hyperliquid Builder Code recipient address (0x...).
   * Neutral empty string by default in the open-source starter; hosted demos can
   * inject VITE_BUILDER_ADDRESS via environment variables.
   */
  builderAddress: string;
  /**
   * Builder fee in basis points (0..10 bps = 0.00%..0.10%).
   * Neutral 0 by default in the starter; hosted demos can inject VITE_BUILDER_FEE_BPS.
   */
  builderFeeBps: number;
  /** Default curated perpetual markets shown in the coin selector */
  defaultMarkets: readonly string[];
  /** Subtle top-bar CTA label */
  ctaLabel: string;
  /** Subtle top-bar CTA destination */
  ctaUrl: string;
  /** Open-source repository link */
  githubUrl: string;
}

function readEnvBuilderAddress(): string {
  const raw = (import.meta.env?.VITE_BUILDER_ADDRESS as string | undefined)?.trim() ?? '';
  return /^0x[0-9a-fA-F]{40}$/.test(raw) ? raw : '';
}

function readEnvBuilderFeeBps(hasAddress: boolean): number {
  const raw = import.meta.env?.VITE_BUILDER_FEE_BPS as string | undefined;
  if (!raw || !hasAddress) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return clampBuilderFeeBps(parsed);
}

export function clampBuilderFeeBps(bps: number): number {
  if (!Number.isFinite(bps) || bps <= 0) return 0;
  return Math.min(Math.round(bps * 10) / 10, MAX_BUILDER_FEE_BPS);
}

const envBuilderAddress = readEnvBuilderAddress();
const envBuilderFeeBps = readEnvBuilderFeeBps(Boolean(envBuilderAddress));

export const brandConfig: BrandConfig = {
  brandName: 'PerpHarbor',
  tagline: 'White-Label Hyperliquid & Perp DEX Terminal',
  logoAccent: 'PH',
  defaultTheme: 'obsidian',
  accentColor: '#f59e0b',
  builderAddress: envBuilderAddress,
  builderFeeBps: envBuilderFeeBps,
  defaultMarkets: ['BTC', 'ETH', 'SOL', 'HYPE', 'ARB', 'SUI', 'DOGE', 'XRP'],
  ctaLabel: 'White-Label',
  ctaUrl: 'https://tgharbor.fyi/services/white-label-perp-dex-terminal/',
  githubUrl: 'https://github.com/ivanEremeev00/perpharbor',
};

export interface BrandOverrideValues {
  brandName: string;
  themeId: ThemeId;
  accentColor: string;
  builderFeeBps: number;
  builderAddress?: string;
}

export function sanitizeSingleLineText(value: string, fallback: string): string {
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').trim();
  return cleaned || fallback;
}

export function computeMonogram(brandName: string): string {
  const trimmed = sanitizeSingleLineText(brandName, brandConfig.brandName);
  if (trimmed === brandConfig.brandName) {
    return brandConfig.logoAccent;
  }

  // Extract clean Unicode letter/digit tokens so punctuation like D'arc never breaks formatting
  const words = trimmed
    .split(/[\s\-_/]+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);

  if (words.length >= 2) {
    const first = Array.from(words[0] ?? '')[0] ?? '';
    const second = Array.from(words[1] ?? '')[0] ?? '';
    return `${first}${second}`.toUpperCase();
  }

  const single = words[0] ?? trimmed.replace(/[^\p{L}\p{N}]/gu, '');
  const camelCaps = single.match(/[A-Z]/g);
  if (camelCaps && camelCaps.length >= 2) {
    return camelCaps.slice(0, 2).join('');
  }

  const chars = Array.from(single);
  if (chars.length >= 2) {
    return `${chars[0]}${chars[1]}`.toUpperCase();
  }
  if (chars.length === 1) {
    return chars[0]!.toUpperCase();
  }
  return brandConfig.logoAccent;
}

export function generateBrandConfigSnippet(overrides: BrandOverrideValues): string {
  const safeName = sanitizeSingleLineText(overrides.brandName, brandConfig.brandName);
  const monogram = computeMonogram(safeName);
  const safeFeeBps = clampBuilderFeeBps(overrides.builderFeeBps);
  const safeAddress = (overrides.builderAddress ?? brandConfig.builderAddress).trim();

  return [
    '// src/config/brand.config.ts',
    'export const brandConfig: BrandConfig = {',
    `  brandName: ${JSON.stringify(safeName)},`,
    `  tagline: ${JSON.stringify(brandConfig.tagline)},`,
    `  logoAccent: ${JSON.stringify(monogram)},`,
    `  defaultTheme: ${JSON.stringify(overrides.themeId)},`,
    `  accentColor: ${JSON.stringify(overrides.accentColor)},`,
    `  builderAddress: ${JSON.stringify(safeAddress)},`,
    `  builderFeeBps: ${safeFeeBps},`,
    `  defaultMarkets: [${brandConfig.defaultMarkets.map((m) => JSON.stringify(m)).join(', ')}],`,
    `  ctaLabel: ${JSON.stringify(brandConfig.ctaLabel)},`,
    `  ctaUrl: ${JSON.stringify(brandConfig.ctaUrl)},`,
    `  githubUrl: ${JSON.stringify(brandConfig.githubUrl)},`,
    '};',
    '',
  ].join('\n');
}
