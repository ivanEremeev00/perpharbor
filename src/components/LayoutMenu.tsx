import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, LayoutGrid, Lock, RotateCcw, Unlock } from 'lucide-react';
import { useLayoutStore, type LayoutPresetId } from '../store/layoutStore';

const LAYOUT_PRESETS: { id: LayoutPresetId; label: string; hint: string }[] = [
  { id: 'standard', label: 'Standard (Right Ticket)', hint: 'Chart · Book · Ticket' },
  { id: 'left-ticket', label: 'Left Ticket', hint: 'Ticket · Chart · Book' },
  { id: 'compact', label: 'Focus Chart (Compact)', hint: 'Chart · Ticket and Book tabs' },
];

export function LayoutMenu() {
  const preset = useLayoutStore((s) => s.preset);
  const locked = useLayoutStore((s) => s.locked);
  const selectPreset = useLayoutStore((s) => s.selectPreset);
  const toggleLocked = useLayoutStore((s) => s.toggleLocked);
  const resetLayout = useLayoutStore((s) => s.resetLayout);

  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const layoutMenuRef = useRef<HTMLDivElement | null>(null);

  const trigger = useRef<HTMLButtonElement>(null);
  const closeToTrigger = () => {
    setLayoutMenuOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!layoutMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (layoutMenuRef.current && !layoutMenuRef.current.contains(e.target as Node)) {
        setLayoutMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeToTrigger();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [layoutMenuOpen]);

  return (
    <div ref={layoutMenuRef} className="relative hidden md:block">
      <button
        type="button"
        ref={trigger}
        data-testid="layout-menu-trigger"
        aria-controls="workspace-layout-options"
        onClick={() => setLayoutMenuOpen((v) => !v)}
        aria-expanded={layoutMenuOpen}
        title="Workspace layout presets, lock & reset"
        className="ph-ghost-btn flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium"
        style={{
          backgroundColor: layoutMenuOpen ? 'var(--bg-hover)' : 'transparent',
          color: locked ? 'var(--accent)' : undefined,
        }}
      >
        {locked ? <Lock className="h-3.5 w-3.5" /> : <LayoutGrid className="h-3.5 w-3.5" />}
        <span>Layout</span>
        <ChevronDown className="h-3 w-3 opacity-70" />
      </button>

      {layoutMenuOpen && (
        <div
          id="workspace-layout-options"
          data-testid="layout-menu-popover"
          className="absolute right-0 top-full z-50 mt-2 w-[240px] overflow-hidden rounded-xl p-1.5"
          style={{
            backgroundColor: 'var(--bg-chrome)',
            border: '1px solid var(--border-strong)',
            boxShadow: 'var(--shadow-float)',
          }}
        >
          <div
            className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider"
            style={{ color: 'var(--text-muted)' }}
          >
            Layout Presets
          </div>
          <div className="space-y-0.5">
            {LAYOUT_PRESETS.map((item) => {
              const active = preset === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`layout-preset-${item.id}`}
                  aria-pressed={active}
                  onClick={() => {
                    selectPreset(item.id);
                    closeToTrigger();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <div className="min-w-0">
                    <div
                      className="text-xs font-medium"
                      style={{ color: active ? 'var(--accent)' : 'var(--text-primary)' }}
                    >
                      {item.label}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {item.hint}
                    </div>
                  </div>
                  {active && <Check className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
                </button>
              );
            })}
          </div>

          <div className="my-1.5 h-px" style={{ backgroundColor: 'var(--border-hairline)' }} />

          <button
            type="button"
            data-testid="layout-lock-toggle"
            aria-pressed={locked}
            onClick={toggleLocked}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: locked ? 'var(--accent)' : 'var(--text-primary)' }}
          >
            <span className="flex items-center gap-2">
              {locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
              <span>Lock Layout</span>
            </span>
            <span
              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: locked ? 'var(--accent-soft)' : 'var(--bg-well)',
                color: locked ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              {locked ? 'Locked' : 'Unlocked'}
            </span>
          </button>

          <button
            type="button"
            data-testid="reset-layout-btn"
            onClick={() => {
              resetLayout();
              closeToTrigger();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Layout</span>
          </button>
        </div>
      )}
    </div>
  );
}
