import type { ThemeId } from './brand.config';

export interface TerminalTheme {
  id: ThemeId;
  name: string;
  subtitle: string;
  colorScheme: 'dark' | 'light';
  defaultAccent: string;
  swatches: readonly string[];
  colors: {
    bgCanvas: string;
    bgPanel: string;
    bgElevated: string;
    bgHover: string;
    bgInput: string;
    borderSubtle: string;
    borderStrong: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    long: string;
    longBg: string;
    longBar: string;
    short: string;
    shortBg: string;
    shortBar: string;
    warning: string;
    chartBg: string;
    chartGrid: string;
    chartText: string;
    chartCrosshair: string;
    candleUp: string;
    candleDown: string;
    volumeUp: string;
    volumeDown: string;
  };
}

export const THEMES: Record<ThemeId, TerminalTheme> = {
  obsidian: {
    id: 'obsidian',
    name: 'Obsidian Amber',
    subtitle: 'Institutional dark desk',
    colorScheme: 'dark',
    defaultAccent: '#f59e0b',
    swatches: ['#f59e0b', '#fb923c', '#eab308', '#10b981', '#38bdf8', '#a78bfa'],
    colors: {
      bgCanvas: '#090b0f',
      bgPanel: '#0f1218',
      bgElevated: '#161b24',
      bgHover: '#1d2430',
      bgInput: '#0b0e14',
      borderSubtle: '#1e2533',
      borderStrong: '#2e384b',
      textPrimary: '#eef2f7',
      textSecondary: '#9aa5b6',
      textMuted: '#657084',
      long: '#10b981',
      longBg: 'rgba(16, 185, 129, 0.14)',
      longBar: 'rgba(16, 185, 129, 0.18)',
      short: '#ef4444',
      shortBg: 'rgba(239, 68, 68, 0.14)',
      shortBar: 'rgba(239, 68, 68, 0.18)',
      warning: '#f59e0b',
      chartBg: '#0f1218',
      chartGrid: 'rgba(30, 37, 51, 0.65)',
      chartText: '#8c97a8',
      chartCrosshair: '#4b5563',
      candleUp: '#10b981',
      candleDown: '#ef4444',
      volumeUp: 'rgba(16, 185, 129, 0.28)',
      volumeDown: 'rgba(239, 68, 68, 0.28)',
    },
  },
  emerald: {
    id: 'emerald',
    name: 'Hyper Emerald',
    subtitle: 'Liquid quant dark',
    colorScheme: 'dark',
    defaultAccent: '#10b981',
    swatches: ['#10b981', '#2dd4bf', '#34d399', '#22c55e', '#f59e0b', '#38bdf8'],
    colors: {
      bgCanvas: '#060d0b',
      bgPanel: '#0a1412',
      bgElevated: '#10201c',
      bgHover: '#162b26',
      bgInput: '#07100e',
      borderSubtle: '#172d27',
      borderStrong: '#24453c',
      textPrimary: '#e8f5f0',
      textSecondary: '#8ab0a4',
      textMuted: '#58786e',
      long: '#2dd4bf',
      longBg: 'rgba(45, 212, 191, 0.15)',
      longBar: 'rgba(45, 212, 191, 0.20)',
      short: '#f43f5e',
      shortBg: 'rgba(244, 63, 94, 0.15)',
      shortBar: 'rgba(244, 63, 94, 0.20)',
      warning: '#fbbf24',
      chartBg: '#0a1412',
      chartGrid: 'rgba(23, 45, 39, 0.72)',
      chartText: '#7fa89b',
      chartCrosshair: '#355f53',
      candleUp: '#2dd4bf',
      candleDown: '#f43f5e',
      volumeUp: 'rgba(45, 212, 191, 0.28)',
      volumeDown: 'rgba(244, 63, 94, 0.28)',
    },
  },
  editorial: {
    id: 'editorial',
    name: 'Editorial Light',
    subtitle: 'Warm paper desk',
    colorScheme: 'light',
    defaultAccent: '#b45309',
    swatches: ['#b45309', '#0f766e', '#1d4ed8', '#18181b', '#9333ea', '#be123c'],
    colors: {
      bgCanvas: '#eeebe4',
      bgPanel: '#faf9f6',
      bgElevated: '#f2efe8',
      bgHover: '#e7e3d9',
      bgInput: '#ffffff',
      borderSubtle: '#ded9ce',
      borderStrong: '#c5beb0',
      textPrimary: '#171717',
      textSecondary: '#525049',
      textMuted: '#78756c',
      long: '#047857',
      longBg: 'rgba(4, 120, 87, 0.12)',
      longBar: 'rgba(4, 120, 87, 0.15)',
      short: '#dc2626',
      shortBg: 'rgba(220, 38, 38, 0.11)',
      shortBar: 'rgba(220, 38, 38, 0.14)',
      warning: '#b45309',
      chartBg: '#faf9f6',
      chartGrid: 'rgba(205, 199, 187, 0.65)',
      chartText: '#57534e',
      chartCrosshair: '#a8a29e',
      candleUp: '#047857',
      candleDown: '#dc2626',
      volumeUp: 'rgba(4, 120, 87, 0.24)',
      volumeDown: 'rgba(220, 38, 38, 0.22)',
    },
  },
  cobalt: {
    id: 'cobalt',
    name: 'Cobalt Pro',
    subtitle: 'Prime execution blue',
    colorScheme: 'dark',
    defaultAccent: '#3b82f6',
    swatches: ['#3b82f6', '#60a5fa', '#06b6d4', '#818cf8', '#f59e0b', '#10b981'],
    colors: {
      bgCanvas: '#070b14',
      bgPanel: '#0c1322',
      bgElevated: '#131d33',
      bgHover: '#1a2744',
      bgInput: '#090f1c',
      borderSubtle: '#1b2842',
      borderStrong: '#2c3f66',
      textPrimary: '#ecf2ff',
      textSecondary: '#90a4c7',
      textMuted: '#5e7296',
      long: '#22c55e',
      longBg: 'rgba(34, 197, 94, 0.14)',
      longBar: 'rgba(34, 197, 94, 0.18)',
      short: '#f43f5e',
      shortBg: 'rgba(244, 63, 94, 0.14)',
      shortBar: 'rgba(244, 63, 94, 0.18)',
      warning: '#eab308',
      chartBg: '#0c1322',
      chartGrid: 'rgba(27, 40, 66, 0.72)',
      chartText: '#8599bd',
      chartCrosshair: '#3e5480',
      candleUp: '#22c55e',
      candleDown: '#f43f5e',
      volumeUp: 'rgba(34, 197, 94, 0.28)',
      volumeDown: 'rgba(244, 63, 94, 0.28)',
    },
  },
};

export const THEME_LIST: readonly TerminalTheme[] = [
  THEMES.obsidian,
  THEMES.emerald,
  THEMES.editorial,
  THEMES.cobalt,
];

export function isValidThemeId(value: string): value is ThemeId {
  return Object.hasOwn(THEMES, value);
}

export function getAccentContrastText(hex: string): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#090b0f';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.58 ? '#090b0f' : '#ffffff';
}
