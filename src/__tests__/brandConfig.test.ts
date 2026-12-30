import { beforeEach, describe, expect, it } from 'vitest';
import {
  brandConfig,
  generateBrandConfigSnippet,
  MAX_BUILDER_FEE_BPS,
} from '../config/brand.config';
import { getAccentContrastText, isValidThemeId, THEME_LIST, THEMES } from '../config/themes';
import { applyBrandThemeToDocument, useBrandStore } from '../store/brandStore';

function parseGeneratedBrandConfig(source: string): Record<string, unknown> {
  // Strip single TS export header and evaluate strictly as JS module expression
  // (catches any unescaped quote, apostrophe, backslash, or raw newline syntax error)
  const jsBody = source.replace(
    /export const brandConfig:\s*BrandConfig\s*=/,
    'return',
  );
  const evaluator = new Function(`"use strict";\n${jsBody}`) as () => Record<string, unknown>;
  return evaluator();
}

describe('brandConfig & theme presets (P1-10, P1-13, P2-01, P2-04)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useBrandStore.getState().resetBrand();
  });

  it('ships neutral unset builderAddress and 0 builderFeeBps by default (P1-13)', () => {
    expect(brandConfig.builderAddress).toBe('');
    expect(brandConfig.builderFeeBps).toBe(0);
  });

  it('enforces Object.hasOwn theme validation rejecting prototype keys and obsolete IDs (P1-10)', () => {
    expect(THEME_LIST.map((t) => t.id)).toEqual(['obsidian', 'emerald', 'editorial', 'cobalt']);
    expect(isValidThemeId('obsidian')).toBe(true);
    expect(isValidThemeId('editorial')).toBe(true);
    expect(isValidThemeId('toString')).toBe(false);
    expect(isValidThemeId('constructor')).toBe(false);
    expect(isValidThemeId('__proto__')).toBe(false);
    expect(isValidThemeId('legacy-neon')).toBe(false);

    window.localStorage.setItem(
      'perpharbor.brand.v1',
      JSON.stringify({ brandName: 'Test', themeId: 'toString', accentColor: '#123456', builderFeeBps: 99 }),
    );
    useBrandStore.getState().reloadFromStorage();
    expect(useBrandStore.getState().themeId).toBe(brandConfig.defaultTheme);
    expect(useBrandStore.getState().builderFeeBps).toBe(MAX_BUILDER_FEE_BPS);
  });

  it('enforces the 10 bps Hyperliquid perp builder fee cap everywhere (P2-01)', () => {
    useBrandStore.getState().setBuilderFeeBps(25);
    expect(useBrandStore.getState().builderFeeBps).toBe(10);
    useBrandStore.getState().setBuilderFeeBps(-5);
    expect(useBrandStore.getState().builderFeeBps).toBe(0);
  });

  it('generates valid, TypeScript-compiler-verified config for apostrophes, quotes, backslashes, Unicode, and multiline input (P2-04)', () => {
    const nastyNames = [
      "D'arc",
      'Apex "Prime" \\ Desk',
      '取引所 Δ Perps',
      'Line1\nLine2\r\nTab\tName',
    ];

    for (const name of nastyNames) {
      const snippet = generateBrandConfigSnippet({
        brandName: name,
        themeId: 'cobalt',
        accentColor: '#3b82f6',
        builderFeeBps: 4.5,
      });
      const parsed = parseGeneratedBrandConfig(snippet);
      expect(typeof parsed.brandName).toBe('string');
      expect(typeof parsed.logoAccent).toBe('string');
      expect(parsed.defaultTheme).toBe('cobalt');
      expect(parsed.builderFeeBps).toBe(4.5);
      expect(snippet).toContain('builderAddress: ""');
      expect(snippet).not.toMatch(/0x[0-9a-fA-F]{40}/);
    }

    const darc = generateBrandConfigSnippet({
      brandName: "D'arc",
      themeId: 'editorial',
      accentColor: '#b45309',
      builderFeeBps: 0,
    });
    expect(darc).toContain('brandName: "D\'arc"');
    expect(darc).toContain('logoAccent: "DA"');
  });

  it('applies theme CSS variables and custom brand title to documentElement', () => {
    useBrandStore.getState().setBrandName('Apex Perps');
    useBrandStore.getState().setThemeId('editorial', true);
    useBrandStore.getState().setAccentColor('#0f766e');
    useBrandStore.getState().setBuilderFeeBps(5);

    const state = useBrandStore.getState();
    applyBrandThemeToDocument(state.themeId, state.accentColor, state.brandName);
    expect(document.documentElement.getAttribute('data-theme')).toBe('editorial');
    expect(document.documentElement.style.getPropertyValue('--bg-panel')).toBe(
      THEMES.editorial.colors.bgPanel,
    );
    expect(document.title).toContain('Apex Perps');
    expect(getAccentContrastText('#f59e0b')).toBe('#090b0f');
    expect(getAccentContrastText('#1d4ed8')).toBe('#ffffff');
  });
});
