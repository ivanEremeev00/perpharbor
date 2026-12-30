import { create } from 'zustand';
import { brandConfig, type ThemeId } from '../config/brand.config';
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
    const parsed = JSON.parse(raw) as Partial<PersistedBrand>;
    return {
      brandName: typeof parsed.brandName === 'string' && parsed.brandName.trim() ? parsed.brandName : defaults.brandName,
      themeId: typeof parsed.themeId === 'string' && isValidThemeId(parsed.themeId) ? parsed.themeId : defaults.themeId,
      accentColor:
        typeof parsed.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.accentColor)
          ? parsed.accentColor
          : defaults.accentColor,
      builderFeeBps:
        typeof parsed.builderFeeBps === 'number' && Number.isFinite(parsed.builderFeeBps)
          ? Math.min(Math.max(parsed.builderFeeBps, 0), 25)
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
  const theme = THEMES[themeId];
  const root = document.documentElement;
  root.setAttribute('data-theme', themeId);
  root.style.colorScheme = theme.colorScheme;

  const vars: Record<string, string> = {
    '--bg-canvas': theme.colors.bgCanvas,
    '--bg-panel': theme.colors.bgPanel,
    '--bg-elevated': theme.colors.bgElevated,
    '--bg-hover': theme.colors.bgHover,
    '--bg-input': theme.colors.bgInput,
    '--border-subtle': theme.colors.borderSubtle,
    '--border-strong': theme.colors.borderStrong,
    '--text-primary': theme.colors.textPrimary,
    '--text-secondary': theme.colors.textSecondary,
    '--text-muted': theme.colors.textMuted,
    '--accent': accentColor,
    '--accent-contrast': getAccentContrastText(accentColor),
    '--long': theme.colors.long,
    '--long-bg': theme.colors.longBg,
    '--long-bar': theme.colors.longBar,
    '--short': theme.colors.short,
    '--short-bg': theme.colors.shortBg,
    '--short-bar': theme.colors.shortBar,
    '--warning': theme.colors.warning,
  };

  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }

  document.title = `${brandName.trim() || brandConfig.brandName} — ${brandConfig.tagline}`;
}

export interface BrandState extends PersistedBrand {
  drawerOpen: boolean;
  setBrandName: (name: string) => void;
  setThemeId: (themeId: ThemeId, syncDefaultAccent?: boolean) => void;
  setAccentColor: (color: string) => void;
  setBuilderFeeBps: (bps: number) => void;
  setDrawerOpen: (open: boolean) => void;
  resetBrand: () => void;
}

const initial = loadPersistedBrand();

export const useBrandStore = create<BrandState>((set, get) => ({
  ...initial,
  drawerOpen: false,

  setBrandName: (brandName) => {
    set({ brandName });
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
    const clamped = Math.min(Math.max(Number.isFinite(bps) ? bps : 0, 0), 25);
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
