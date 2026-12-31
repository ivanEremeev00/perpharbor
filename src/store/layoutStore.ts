import { create } from 'zustand';

export type LayoutPresetId = 'standard' | 'left-ticket' | 'compact';

const LAYOUT_PREFS_KEY = 'perpharbor.layout.prefs.v1';

interface LayoutPrefs {
  preset: LayoutPresetId;
  locked: boolean;
}

const VALID_PRESETS = new Set<string>(['standard', 'left-ticket', 'compact']);

function loadPrefs(): LayoutPrefs {
  if (typeof window === 'undefined') return { preset: 'standard', locked: false };
  try {
    const raw = window.localStorage.getItem(LAYOUT_PREFS_KEY);
    if (!raw) return { preset: 'standard', locked: false };
    const parsed = JSON.parse(raw) as Partial<LayoutPrefs>;
    return {
      preset:
        typeof parsed.preset === 'string' && VALID_PRESETS.has(parsed.preset)
          ? (parsed.preset as LayoutPresetId)
          : 'standard',
      locked: typeof parsed.locked === 'boolean' ? parsed.locked : false,
    };
  } catch {
    return { preset: 'standard', locked: false };
  }
}

function savePrefs(prefs: LayoutPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAYOUT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

interface LayoutState {
  preset: LayoutPresetId;
  locked: boolean;
  /** Incremented whenever a preset or explicit Reset Layout should rebuild Dockview */
  layoutActionNonce: number;
  selectPreset: (preset: LayoutPresetId) => void;
  toggleLocked: () => void;
  resetLayout: () => void;
}

const initial = loadPrefs();

export const useLayoutStore = create<LayoutState>((set, get) => ({
  preset: initial.preset,
  locked: initial.locked,
  layoutActionNonce: 0,

  selectPreset: (preset) => {
    const next = { preset, locked: get().locked };
    savePrefs(next);
    set((s) => ({ preset, layoutActionNonce: s.layoutActionNonce + 1 }));
  },

  toggleLocked: () => {
    const locked = !get().locked;
    const next = { preset: get().preset, locked };
    savePrefs(next);
    set({ locked });
  },

  resetLayout: () => set((s) => ({ layoutActionNonce: s.layoutActionNonce + 1 })),
}));
