import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DockviewApi,
  DockviewReadyEvent,
  DockviewTheme,
  IDockviewPanelHeaderProps,
  IDockviewPanelProps,
} from 'dockview';
import { DockviewReact } from 'dockview-react';
import { THEMES } from '../config/themes';
import { useBrandStore } from '../store/brandStore';
import { useMarketStore } from '../store/marketStore';
import { BottomDockPanel } from './BottomDockPanel';
import { ChartPanel } from './ChartPanel';
import { OrderBookPanel } from './OrderBookPanel';
import { OrderTicketPanel } from './OrderTicketPanel';

const LAYOUT_STORAGE_KEY = 'perpharbor.dockview.layout.v2';

const PANEL_COMPONENTS: Record<string, React.FC<IDockviewPanelProps>> = {
  chart: () => <ChartPanel />,
  orderbook: () => <OrderBookPanel />,
  ticket: () => <OrderTicketPanel />,
  dock: () => <BottomDockPanel />,
};

function TerminalTab({ api }: IDockviewPanelHeaderProps) {
  const activeCoin = useMarketStore((s) => s.activeCoin);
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
      className="flex h-7 max-w-full items-baseline gap-1.5 rounded-lg px-2.5 text-[12px] font-medium select-none transition-colors"
      style={{
        backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
        border: isActive ? '1px solid var(--accent-border)' : '1px solid transparent',
        color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
      }}
    >
      <span className="shrink-0 leading-7">{title}</span>
      {isChart && (
        <span
          className="font-mono-num truncate text-[11px] font-semibold"
          style={{ color: 'var(--accent)' }}
        >
          {activeCoin}-PERP
        </span>
      )}
    </div>
  );
}

function buildDefaultLayout(api: DockviewApi): void {
  api.clear();

  // 2-row institutional layout:
  // Top row (~73% height): Chart (60%) | Order Book (18.5%) | Order Ticket (21.5%)
  // Bottom row (~27% height, FULL WIDTH): Positions & Orders
  const chartPanel = api.addPanel({
    id: 'chart',
    component: 'chart',
    title: 'Chart',
  });

  const dockPanel = api.addPanel({
    id: 'dock',
    component: 'dock',
    title: 'Positions & Orders',
    position: { referencePanel: chartPanel, direction: 'below' },
  });

  const bookPanel = api.addPanel({
    id: 'orderbook',
    component: 'orderbook',
    title: 'Order Book',
    position: { referencePanel: chartPanel, direction: 'right' },
  });

  const ticketPanel = api.addPanel({
    id: 'ticket',
    component: 'ticket',
    title: 'Order Ticket',
    position: { referencePanel: bookPanel, direction: 'right' },
  });

  const applyProportions = () => {
    const totalWidth = api.width || window.innerWidth;
    const totalHeight = api.height || window.innerHeight - 60;
    const ticketWidth = Math.min(330, Math.max(290, Math.floor(totalWidth * 0.215)));
    const bookWidth = Math.min(275, Math.max(235, Math.floor(totalWidth * 0.185)));
    const chartWidth = Math.max(480, totalWidth - ticketWidth - bookWidth);
    const dockHeight = Math.min(245, Math.max(195, Math.floor(totalHeight * 0.27)));

    chartPanel.group.api.setSize({ width: chartWidth });
    bookPanel.group.api.setSize({ width: bookWidth });
    ticketPanel.group.api.setSize({ width: ticketWidth });
    dockPanel.group.api.setSize({ height: dockHeight });
  };

  requestAnimationFrame(() => {
    applyProportions();
    requestAnimationFrame(applyProportions);
  });
}

interface DesktopWorkspaceProps {
  resetNonce: number;
}

export function DesktopWorkspace({ resetNonce }: DesktopWorkspaceProps) {
  const themeId = useBrandStore((s) => s.themeId);
  const apiRef = useRef<DockviewApi | null>(null);
  const lastResetNonceRef = useRef<number>(resetNonce);

  const dockTheme: DockviewTheme = useMemo(
    () => ({
      name: 'perpharbor',
      className: 'dockview-theme-perpharbor',
      colorScheme: THEMES[themeId].colorScheme,
      gap: 4,
    }),
    [themeId],
  );

  const onReady = useCallback((event: DockviewReadyEvent) => {
    const api = event.api;
    apiRef.current = api;

    let restored = false;
    try {
      const saved = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        api.fromJSON(parsed);
        const required = ['chart', 'orderbook', 'ticket', 'dock'];
        if (required.every((id) => Boolean(api.getPanel(id)))) {
          restored = true;
        }
      }
    } catch {
      restored = false;
    }

    if (!restored) {
      buildDefaultLayout(api);
    }

    api.onDidLayoutChange(() => {
      try {
        window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(api.toJSON()));
      } catch {
        // ignore quota errors
      }
    });
  }, []);

  useEffect(() => {
    if (resetNonce !== lastResetNonceRef.current && apiRef.current) {
      lastResetNonceRef.current = resetNonce;
      try {
        window.localStorage.removeItem(LAYOUT_STORAGE_KEY);
      } catch {
        // ignore
      }
      buildDefaultLayout(apiRef.current);
    }
  }, [resetNonce]);

  return (
    <div className="min-h-0 flex-1 w-full p-1.5" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      <DockviewReact
        className="h-full w-full"
        theme={dockTheme}
        components={PANEL_COMPONENTS}
        defaultTabComponent={TerminalTab}
        onReady={onReady}
      />
    </div>
  );
}
