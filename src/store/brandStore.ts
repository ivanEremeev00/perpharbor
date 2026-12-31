import { create } from 'zustand';
import {
  brandConfig,
  clampBuilderFeeBps,
  sanitizeSingleLineText,
  type ThemeId,
} from '../config/brand.config';
import { getAccentContrastText, isValidThemeId, THEMES } from '../config/themes';

const STORAGE_KEY = 'perpharbor.brand.v1';

interface PersistedBrand {
  brandName: string;
  themeId: ThemeId;
  accentColor: string;
  builderFeeBps: number;
}

function loadPersistedBrand(): PersistedBrand {
  const defaults: PersistedBrand = {
    brandName: brandConfig.brandName,
    themeId: brandConfig.defaultTheme,
    accentColor: brandConfig.accentColor,
    builderFeeBps: brandConfig.builderFeeBps,
  };

  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const obj = parsed as Record<string, unknown>;
    return {
      brandName:
        typeof obj.brandName === 'string'
          ? sanitizeSingleLineText(obj.brandName, defaults.brandName).slice(0, 48)
          : defaults.brandName,
      themeId:
        typeof obj.themeId === 'string' && isValidThemeId(obj.themeId)
          ? obj.themeId
          : defaults.themeId,
      accentColor:
        typeof obj.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.accentColor)
          ? obj.accentColor
          : defaults.accentColor,
      builderFeeBps:
        typeof obj.builderFeeBps === 'number' && Number.isFinite(obj.builderFeeBps)
          ? clampBuilderFeeBps(obj.builderFeeBps)
          : defaults.builderFeeBps,
    };
  } catch {
    return defaults;
  }
}

function persistBrand(state: PersistedBrand): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function applyBrandThemeToDocument(themeId: ThemeId, accentColor: string, brandName: string): void {
  if (typeof document === 'undefined') return;
  const safeThemeId: ThemeId = isValidThemeId(themeId) ? themeId : brandConfig.defaultTheme;
  const theme = THEMES[safeThemeId];
  const root = document.documentElement;
  root.setAttribute('data-theme', safeThemeId);
  root.style.colorScheme = theme.colorScheme;

  const vars: Record<string, string> = {
    '--bg-canvas': theme.colors.bgCanvas,
    '--bg-chrome': theme.colors.bgChrome,
    '--bg-panel': theme.colors.bgPanel,
    '--bg-well': theme.colors.bgWell,
    '--bg-elevated': theme.colors.bgElevated,
    '--bg-hover': theme.colors.bgHover,
    '--bg-input': theme.colors.bgInput,
    '--border-hairline': theme.colors.borderHairline,
    '--border-subtle': theme.colors.borderSubtle,
    '--border-strong': theme.colors.borderStrong,
    '--text-primary': theme.colors.textPrimary,
    '--text-secondary': theme.colors.textSecondary,
    '--text-muted': theme.colors.textMuted,
    '--accent': accentColor,
    '--accent-contrast': getAccentContrastText(accentColor),
    '--accent-soft': `color-mix(in srgb, ${accentColor} 13%, transparent)`,
    '--accent-border': `color-mix(in srgb, ${accentColor} 42%, transparent)`,
    '--long': theme.colors.long,
    '--long-bg': theme.colors.longBg,
    '--long-bar': theme.colors.longBar,
    '--long-bar-cum': theme.colors.longBarCum,
    '--long-bar-level': theme.colors.longBarLevel,
    '--short': theme.colors.short,
    '--short-bg': theme.colors.shortBg,
    '--short-bar': theme.colors.shortBar,
    '--short-bar-cum': theme.colors.shortBarCum,
    '--short-bar-level': theme.colors.shortBarLevel,
    '--warning': theme.colors.warning,
    '--shadow-float': theme.colors.shadowFloat,
  };

  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }

  const safeTitle = sanitizeSingleLineText(brandName, brandConfig.brandName);
  document.title = `${safeTitle} — ${brandConfig.tagline}`;
}

export interface BrandState extends PersistedBrand {
  drawerOpen: boolean;
  setBrandName: (name: string) => void;
  setThemeId: (themeId: ThemeId, syncDefaultAccent?: boolean) => void;
  setAccentColor: (color: string) => void;
  setBuilderFeeBps: (bps: number) => void;
  setDrawerOpen: (open: boolean) => void;
  reloadFromStorage: () => void;
  resetBrand: () => void;
}

const initial = loadPersistedBrand();

export const useBrandStore = create<BrandState>((set, get) => ({
  ...initial,
  drawerOpen: false,

  setBrandName: (brandName) => {
    const cleaned = brandName.replace(/[\r\n\t]+/g, ' ').slice(0, 48);
    set({ brandName: cleaned });
    const s = get();
    persistBrand({
      brandName: s.brandName,
      themeId: s.themeId,
      accentColor: s.accentColor,
      builderFeeBps: s.builderFeeBps,
    });
    applyBrandThemeToDocument(s.themeId, s.accentColor, s.brandName);
  },

  setThemeId: (themeId, syncDefaultAccent = true) => {
    if (!isValidThemeId(themeId)) return;
    const nextAccent = syncDefaultAccent ? THEMES[themeId].defaultAccent : get().accentColor;
    set({ themeId, accentColor: nextAccent });
    const s = get();
    persistBrand({
      brandName: s.brandName,
      themeId: s.themeId,
      accentColor: s.accentColor,
      builderFeeBps: s.builderFeeBps,
    });
    applyBrandThemeToDocument(s.themeId, s.accentColor, s.brandName);
  },

  setAccentColor: (accentColor) => {
    if (!/^#[0-9a-fA-F]{6}$/.test(accentColor)) return;
    set({ accentColor });
    const s = get();
    persistBrand({
      brandName: s.brandName,
      themeId: s.themeId,
      accentColor: s.accentColor,
      builderFeeBps: s.builderFeeBps,
    });
    applyBrandThemeToDocument(s.themeId, s.accentColor, s.brandName);
  },

  setBuilderFeeBps: (bps) => {
    const clamped = clampBuilderFeeBps(bps);
    set({ builderFeeBps: clamped });
    const s = get();
    persistBrand({
      brandName: s.brandName,
      themeId: s.themeId,
      accentColor: s.accentColor,
      builderFeeBps: s.builderFeeBps,
    });
  },

  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),

  reloadFromStorage: () => {
    const loaded = loadPersistedBrand();
    set(loaded);
    applyBrandThemeToDocument(loaded.themeId, loaded.accentColor, loaded.brandName);
  },

  resetBrand: () => {
    const defaults: PersistedBrand = {
      brandName: brandConfig.brandName,
      themeId: brandConfig.defaultTheme,
      accentColor: brandConfig.accentColor,
      builderFeeBps: brandConfig.builderFeeBps,
    };
    set(defaults);
    persistBrand(defaults);
    applyBrandThemeToDocument(defaults.themeId, defaults.accentColor, defaults.brandName);
  },
}));
