import { beforeEach, describe, expect, it } from 'vitest';
import { brandConfig, generateBrandConfigSnippet } from '../config/brand.config';
import { getAccentContrastText, THEME_LIST, THEMES } from '../config/themes';
import { applyBrandThemeToDocument, useBrandStore } from '../store/brandStore';

describe('brandConfig & theme presets', () => {
  beforeEach(() => {
    useBrandStore.getState().resetBrand();
  });

  it('exposes all 4 curated institutional themes including warm editorial light', () => {
    expect(THEME_LIST.map((t) => t.id)).toEqual(['obsidian', 'emerald', 'editorial', 'cobalt']);
    expect(THEMES.editorial.colorScheme).toBe('light');
    expect(THEMES.obsidian.colorScheme).toBe('dark');
  });

  it('applies theme CSS variables and custom brand title to documentElement', () => {
    useBrandStore.getState().setBrandName('Apex Perps');
    useBrandStore.getState().setThemeId('editorial', true);
    useBrandStore.getState().setAccentColor('#0f766e');
    useBrandStore.getState().setBuilderFeeBps(5);

    const state = useBrandStore.getState();
    expect(state.brandName).toBe('Apex Perps');
    expect(state.themeId).toBe('editorial');
    expect(state.accentColor).toBe('#0f766e');
    expect(state.builderFeeBps).toBe(5);

    applyBrandThemeToDocument(state.themeId, state.accentColor, state.brandName);
    expect(document.documentElement.getAttribute('data-theme')).toBe('editorial');
    expect(document.documentElement.style.getPropertyValue('--bg-panel')).toBe(
      THEMES.editorial.colors.bgPanel,
    );
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#0f766e');
    expect(document.title).toContain('Apex Perps');
  });

  it('generates a clean paste-ready brand.config.ts snippet', () => {
    const snippet = generateBrandConfigSnippet({
      brandName: 'Nova Desk',
      themeId: 'cobalt',
      accentColor: '#3b82f6',
      builderFeeBps: 4.5,
    });
    expect(snippet).toContain("brandName: 'Nova Desk'");
    expect(snippet).toContain("logoAccent: 'ND'");
    expect(snippet).toContain("defaultTheme: 'cobalt'");
    expect(snippet).toContain("accentColor: '#3b82f6'");
    expect(snippet).toContain('builderFeeBps: 4.5');
    expect(brandConfig.defaultMarkets).toContain('HYPE');
  });

  it('picks high-contrast foreground text for light vs dark accents', () => {
    expect(getAccentContrastText('#f59e0b')).toBe('#090b0f');
    expect(getAccentContrastText('#1d4ed8')).toBe('#ffffff');
  });
});
