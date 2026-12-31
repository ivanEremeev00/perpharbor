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
    bgChrome: string;
    bgPanel: string;
    bgWell: string;
    bgElevated: string;
    bgHover: string;
    bgInput: string;
    borderHairline: string;
    borderSubtle: string;
    borderStrong: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    long: string;
    longBg: string;
    longBar: string;
    longBarCum: string;
    longBarLevel: string;
    short: string;
    shortBg: string;
    shortBar: string;
    shortBarCum: string;
    shortBarLevel: string;
    warning: string;
    shadowFloat: string;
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
    swatches: ['#f59e0b', '#fb923c', '#eab308', '#18a974', '#38bdf8', '#a78bfa'],
    colors: {
      bgCanvas: '#06070a',
      bgChrome: '#12151d',
      bgPanel: '#0f1218',
      bgWell: '#0a0c11',
      bgElevated: '#171b25',
      bgHover: '#1d2230',
      bgInput: '#0d1017',
      borderHairline: 'rgba(255, 255, 255, 0.065)',
      borderSubtle: 'rgba(255, 255, 255, 0.09)',
      borderStrong: 'rgba(255, 255, 255, 0.17)',
      textPrimary: '#eef2f7',
      textSecondary: '#98a3b5',
      textMuted: '#636e82',
      long: '#18a974',
      longBg: 'rgba(24, 169, 116, 0.13)',
      longBar: 'rgba(24, 169, 116, 0.18)',
      longBarCum: 'rgba(24, 169, 116, 0.14)',
      longBarLevel: 'rgba(24, 169, 116, 0.36)',
      short: '#e0484d',
      shortBg: 'rgba(224, 72, 77, 0.13)',
      shortBar: 'rgba(224, 72, 77, 0.18)',
      shortBarCum: 'rgba(224, 72, 77, 0.14)',
      shortBarLevel: 'rgba(224, 72, 77, 0.36)',
      warning: '#f59e0b',
      shadowFloat: '0 16px 40px rgba(0, 0, 0, 0.6), 0 4px 12px rgba(0, 0, 0, 0.4)',
      chartBg: '#0a0c11',
      chartGrid: 'rgba(255, 255, 255, 0.035)',
      chartText: '#7c8799',
      chartCrosshair: 'rgba(255, 255, 255, 0.24)',
      candleUp: '#18a974',
      candleDown: '#e0484d',
      volumeUp: 'rgba(24, 169, 116, 0.24)',
      volumeDown: 'rgba(224, 72, 77, 0.24)',
    },
  },
  emerald: {
    id: 'emerald',
    name: 'Hyper Emerald',
    subtitle: 'Liquid quant dark',
    colorScheme: 'dark',
    defaultAccent: '#18a974',
    swatches: ['#18a974', '#2dd4bf', '#34d399', '#22c55e', '#f59e0b', '#38bdf8'],
    colors: {
      bgCanvas: '#040908',
      bgChrome: '#0d1a16',
      bgPanel: '#0a1412',
      bgWell: '#070f0d',
      bgElevated: '#12241f',
      bgHover: '#172e28',
      bgInput: '#091310',
      borderHairline: 'rgba(180, 240, 220, 0.07)',
      borderSubtle: 'rgba(180, 240, 220, 0.10)',
      borderStrong: 'rgba(180, 240, 220, 0.19)',
      textPrimary: '#e8f5f0',
      textSecondary: '#89b0a3',
      textMuted: '#56786d',
      long: '#26c9ad',
      longBg: 'rgba(38, 201, 173, 0.14)',
      longBar: 'rgba(38, 201, 173, 0.18)',
      longBarCum: 'rgba(38, 201, 173, 0.14)',
      longBarLevel: 'rgba(38, 201, 173, 0.36)',
      short: '#e44b66',
      shortBg: 'rgba(228, 75, 102, 0.14)',
      shortBar: 'rgba(228, 75, 102, 0.18)',
      shortBarCum: 'rgba(228, 75, 102, 0.14)',
      shortBarLevel: 'rgba(228, 75, 102, 0.36)',
      warning: '#fbbf24',
      shadowFloat: '0 16px 40px rgba(0, 0, 0, 0.65), 0 4px 12px rgba(0, 0, 0, 0.42)',
      chartBg: '#070f0d',
      chartGrid: 'rgba(180, 240, 220, 0.04)',
      chartText: '#77a093',
      chartCrosshair: 'rgba(180, 240, 220, 0.25)',
      candleUp: '#26c9ad',
      candleDown: '#e44b66',
      volumeUp: 'rgba(38, 201, 173, 0.25)',
      volumeDown: 'rgba(228, 75, 102, 0.25)',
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
      bgCanvas: '#e8e4dc',
      bgChrome: '#f5f2eb',
      bgPanel: '#faf9f6',
      bgWell: '#fdfcf9',
      bgElevated: '#efece4',
      bgHover: '#e5e0d5',
      bgInput: '#ffffff',
      borderHairline: 'rgba(23, 23, 23, 0.075)',
      borderSubtle: 'rgba(23, 23, 23, 0.10)',
      borderStrong: 'rgba(23, 23, 23, 0.20)',
      textPrimary: '#171614',
      textSecondary: '#524f47',
      textMuted: '#78746b',
      long: '#0b7a57',
      longBg: 'rgba(11, 122, 87, 0.11)',
      longBar: 'rgba(11, 122, 87, 0.15)',
      longBarCum: 'rgba(11, 122, 87, 0.10)',
      longBarLevel: 'rgba(11, 122, 87, 0.25)',
      short: '#cb3136',
      shortBg: 'rgba(203, 49, 54, 0.10)',
      shortBar: 'rgba(203, 49, 54, 0.14)',
      shortBarCum: 'rgba(203, 49, 54, 0.10)',
      shortBarLevel: 'rgba(203, 49, 54, 0.24)',
      warning: '#b45309',
      shadowFloat: '0 14px 36px rgba(23, 22, 20, 0.14), 0 2px 8px rgba(23, 22, 20, 0.08)',
      chartBg: '#fdfcf9',
      chartGrid: 'rgba(23, 23, 23, 0.055)',
      chartText: '#625e55',
      chartCrosshair: 'rgba(23, 23, 23, 0.25)',
      candleUp: '#0b7a57',
      candleDown: '#cb3136',
      volumeUp: 'rgba(11, 122, 87, 0.22)',
      volumeDown: 'rgba(203, 49, 54, 0.20)',
    },
  },
  cobalt: {
    id: 'cobalt',
    name: 'Cobalt Pro',
    subtitle: 'Prime execution blue',
    colorScheme: 'dark',
    defaultAccent: '#3b82f6',
    swatches: ['#3b82f6', '#60a5fa', '#06b6d4', '#818cf8', '#f59e0b', '#18a974'],
    colors: {
      bgCanvas: '#050811',
      bgChrome: '#10182b',
      bgPanel: '#0c1322',
      bgWell: '#080e1a',
      bgElevated: '#152038',
      bgHover: '#1c2a48',
      bgInput: '#0b1120',
      borderHairline: 'rgba(190, 215, 255, 0.07)',
      borderSubtle: 'rgba(190, 215, 255, 0.10)',
      borderStrong: 'rgba(190, 215, 255, 0.19)',
      textPrimary: '#ecf2ff',
      textSecondary: '#8fa3c7',
      textMuted: '#5d7196',
      long: '#1db578',
      longBg: 'rgba(29, 181, 120, 0.13)',
      longBar: 'rgba(29, 181, 120, 0.18)',
      longBarCum: 'rgba(29, 181, 120, 0.14)',
      longBarLevel: 'rgba(29, 181, 120, 0.36)',
      short: '#e44b62',
      shortBg: 'rgba(228, 75, 98, 0.13)',
      shortBar: 'rgba(228, 75, 98, 0.18)',
      shortBarCum: 'rgba(228, 75, 98, 0.14)',
      shortBarLevel: 'rgba(228, 75, 98, 0.36)',
      warning: '#eab308',
      shadowFloat: '0 16px 40px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.42)',
      chartBg: '#080e1a',
      chartGrid: 'rgba(190, 215, 255, 0.038)',
      chartText: '#7c92b8',
      chartCrosshair: 'rgba(190, 215, 255, 0.25)',
      candleUp: '#1db578',
      candleDown: '#e44b62',
      volumeUp: 'rgba(29, 181, 120, 0.25)',
      volumeDown: 'rgba(228, 75, 98, 0.25)',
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
