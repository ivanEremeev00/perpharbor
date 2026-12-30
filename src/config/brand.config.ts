export type ThemeId = 'obsidian' | 'emerald' | 'editorial' | 'cobalt';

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
  /** Optional Hyperliquid Builder Code recipient address (0x...) */
  builderAddress: string;
  /** Builder fee in basis points (e.g. 3 = 0.03%) */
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

export const brandConfig: BrandConfig = {
  brandName: 'PerpHarbor',
  tagline: 'White-Label Hyperliquid & Perp DEX Terminal',
  logoAccent: 'PH',
  defaultTheme: 'obsidian',
  accentColor: '#f59e0b',
  builderAddress: '0xA166AB3eA874981B6758D110F7640aDa73974824',
  builderFeeBps: 3,
  defaultMarkets: ['BTC', 'ETH', 'SOL', 'HYPE', 'ARB', 'SUI', 'DOGE', 'XRP'],
  ctaLabel: 'White-Label',
  ctaUrl: 'https://tgharbor.fyi/services/hyperliquid-trading-bots/',
  githubUrl: 'https://github.com/ivanEremeev00/perpharbor',
};

export interface BrandOverrideValues {
  brandName: string;
  themeId: ThemeId;
  accentColor: string;
  builderFeeBps: number;
}

function computeMonogram(brandName: string): string {
  const trimmed = brandName.trim();
  if (!trimmed || trimmed === brandConfig.brandName) {
    return brandConfig.logoAccent;
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('');
  }
  const camelCaps = trimmed.match(/[A-Z]/g);
  if (camelCaps && camelCaps.length >= 2) {
    return camelCaps.slice(0, 2).join('');
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function generateBrandConfigSnippet(overrides: BrandOverrideValues): string {
  const safeName = overrides.brandName.trim() || brandConfig.brandName;
  const monogram = computeMonogram(safeName);

  const safeEscapedName = safeName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

  return `// src/config/brand.config.ts
export const brandConfig: BrandConfig = {
  brandName: '${safeEscapedName}',
  tagline: '${brandConfig.tagline}',
  logoAccent: '${monogram}',
  defaultTheme: '${overrides.themeId}',
  accentColor: '${overrides.accentColor}',
  builderAddress: '${brandConfig.builderAddress}',
  builderFeeBps: ${Number(overrides.builderFeeBps.toFixed(2))},
  defaultMarkets: [${brandConfig.defaultMarkets.map((m) => `'${m}'`).join(', ')}],
  ctaLabel: '${brandConfig.ctaLabel}',
  ctaUrl: '${brandConfig.ctaUrl}',
  githubUrl: '${brandConfig.githubUrl}',
};
`;
}
