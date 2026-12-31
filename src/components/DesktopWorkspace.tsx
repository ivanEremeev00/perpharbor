import { useEffect, useMemo, useRef, useState } from 'react';
import { GripVertical } from 'lucide-react';
import type {
  DockviewApi,
  DockviewTheme,
  IDockviewPanelHeaderProps,
  IDockviewPanelProps,
} from 'dockview';
import { DockviewReact } from 'dockview-react';
import { THEMES } from '../config/themes';
import { useBrandStore } from '../store/brandStore';
import { useLayoutStore } from '../store/layoutStore';
import { useMarketStore } from '../store/marketStore';
import { BottomDockPanel } from './BottomDockPanel';
import { ChartPanel } from './ChartPanel';
import { OrderBookPanel } from './OrderBookPanel';
import { OrderTicketPanel } from './OrderTicketPanel';
import { includeSashGaps, LAYOUT_STORAGE_KEY, presetLayout, readSavedLayout, rebalanceSideColumns, WORKSPACE_GAP } from './workspaceLayout';
import { bindWorkspaceDrag } from './workspaceDrag';

const PANEL_COMPONENTS: Record<string, React.FC<IDockviewPanelProps>> = {
  chart: () => <ChartPanel />,
  orderbook: () => <OrderBookPanel />,
  ticket: () => <OrderTicketPanel />,
  dock: () => <BottomDockPanel />,
};

function TerminalTab({ api }: IDockviewPanelHeaderProps) {
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const locked = useLayoutStore((s) => s.locked);
  const [isActive, setIsActive] = useState<boolean>(() => api.isActive);
  const [title, setTitle] = useState<string>(() => api.title ?? '');

  useEffect(() => {
    const d1 = api.onDidActiveChange((e) => setIsActive(e.isActive));
    const d2 = api.onDidTitleChange((e) => setTitle(e.title));
    return () => {
      d1.dispose();
      d2.dispose();
    };
  }, [api]);

  const isChart = api.id === 'chart';

  return (
    <div
      title={locked ? title : `Drag to move panel · ${title}`}
      data-testid={`dock-panel-tab-${api.id}`}
      className={`group flex h-7 max-w-full items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium select-none transition-colors ${
        locked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
      }`}
      style={{
        backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
        border: isActive ? '1px solid var(--accent-border)' : '1px solid transparent',
        color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
      }}
    >
      {!locked && (
        <GripVertical
          data-testid={`dock-drag-grip-${api.id}`}
          className="h-3 w-3 shrink-0 opacity-75 transition-opacity group-hover:opacity-100"
          style={{ color: 'var(--text-muted)' }}
          aria-hidden="true"
        />
      )}
      <span className="shrink-0 leading-none">{title}</span>
      {isChart && (
        <span
          className="font-mono-num truncate text-[11px] font-semibold leading-none"
          style={{ color: 'var(--accent)' }}
        >
          {activeCoin}-PERP
        </span>
      )}
    </div>
  );
}

export function DesktopWorkspace() {
  const themeId = useBrandStore((s) => s.themeId);
  const locked = useLayoutStore((s) => s.locked);
  const [api, setApi] = useState<DockviewApi | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLDivElement>(null);

  const dockTheme: DockviewTheme = useMemo(() => ({
    name: 'perpharbor', className: 'dockview-theme-perpharbor',
    colorScheme: THEMES[themeId].colorScheme, gap: WORKSPACE_GAP,
  }), [themeId]);

  useEffect(() => {
    if (!api || !root.current || !hud.current) return;
    const element = root.current;
    const unbindDrag = bindWorkspaceDrag(api, element, hud.current);
    const applyPreset = () => {
      const layout = presetLayout(useLayoutStore.getState().preset, api.width || element.clientWidth, api.height || element.clientHeight);
      api.fromJSON(layout, { reuseExistingPanels: true });
    };
    let restored = false;
    try {
      const saved = readSavedLayout(localStorage.getItem(LAYOUT_STORAGE_KEY));
      if (saved) {
        includeSashGaps(saved.grid.root);
        api.fromJSON(saved);
        restored = true;
      }
    } catch { /* Storage can be unavailable or incompatible. */ }
    if (!restored) applyPreset();

    const persist = () => {
      if (api.totalPanels !== 4) return;
      try {
        localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(api.toJSON()));
      } catch { /* The workspace remains usable with storage disabled. */ }
    };
    let frame = 0;
    let presetWidthsPending = false;
    const scheduleSizing = (presetWidths: boolean) => {
      // A resize observer and a drop can fire in the same frame. The drop wins.
      presetWidthsPending ||= presetWidths;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const sizing = presetWidthsPending ? 'preset' : 'preserve';
        presetWidthsPending = false;
        rebalanceSideColumns(api, sizing);
        persist();
      });
    };
    // Dockview coalesces fromJSON's structure and geometry notifications in a
    // microtask. Restoring a saved tree must not be interpreted as a fresh drop.
    let restoring = restored;
    queueMicrotask(() => { restoring = false; });
    const changes = api.onDidLayoutChange(({ reasons }) => {
      if (reasons.has('structure')) scheduleSizing(!restoring);
      else persist();
    });
    const resize = new ResizeObserver(() => scheduleSizing(false));
    resize.observe(element);
    const unsubscribe = useLayoutStore.subscribe((next, prev) => {
      if (next.layoutActionNonce !== prev.layoutActionNonce) {
        applyPreset();
        scheduleSizing(true);
        persist();
      }
    });
    scheduleSizing(!restored);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      changes.dispose();
      unsubscribe();
      unbindDrag();
    };
  }, [api]);

  return (
    <div
      ref={root}
      data-testid="desktop-workspace"
      data-locked={locked}
      className="min-h-0 flex-1 w-full p-1.5"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      <DockviewReact
        className="h-full w-full"
        theme={dockTheme}
        locked={locked}
        disableDnd={locked}
        disableFloatingGroups
        components={PANEL_COMPONENTS}
        defaultTabComponent={TerminalTab}
        onReady={({ api: readyApi }) => setApi(readyApi)}
      />
      <div ref={hud} className="ph-drop-preview" hidden aria-hidden="true" />
    </div>
  );
}
