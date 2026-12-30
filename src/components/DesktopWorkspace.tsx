import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { DockviewApi, DockviewReadyEvent, DockviewTheme, IDockviewPanelProps } from 'dockview';
import { DockviewReact } from 'dockview-react';
import { THEMES } from '../config/themes';
import { useBrandStore } from '../store/brandStore';
import { BottomDockPanel } from './BottomDockPanel';
import { ChartPanel } from './ChartPanel';
import { OrderBookPanel } from './OrderBookPanel';
import { OrderTicketPanel } from './OrderTicketPanel';

const LAYOUT_STORAGE_KEY = 'perpharbor.dockview.layout.v1';

const PANEL_COMPONENTS: Record<string, React.FC<IDockviewPanelProps>> = {
  chart: () => <ChartPanel />,
  orderbook: () => <OrderBookPanel />,
  ticket: () => <OrderTicketPanel />,
  dock: () => <BottomDockPanel />,
};

function buildDefaultLayout(api: DockviewApi): void {
  api.clear();

  const chartPanel = api.addPanel({
    id: 'chart',
    component: 'chart',
    title: 'Chart',
  });

  const bookPanel = api.addPanel({
    id: 'orderbook',
    component: 'orderbook',
    title: 'Order Book & Trades',
    position: { referencePanel: chartPanel, direction: 'right' },
  });

  const ticketPanel = api.addPanel({
    id: 'ticket',
    component: 'ticket',
    title: 'Order Ticket',
    position: { referencePanel: bookPanel, direction: 'right' },
  });

  const dockPanel = api.addPanel({
    id: 'dock',
    component: 'dock',
    title: 'Positions & Orders',
    position: { referencePanel: chartPanel, direction: 'below' },
  });

  // Apply crisp institutional proportions on the next frame once container dimensions settle
  const applyProportions = () => {
    const totalWidth = api.width || window.innerWidth;
    const totalHeight = api.height || window.innerHeight - 56;
    const ticketWidth = Math.min(315, Math.max(280, Math.floor(totalWidth * 0.22)));
    const bookWidth = Math.min(265, Math.max(230, Math.floor(totalWidth * 0.185)));
    const chartWidth = Math.max(460, totalWidth - ticketWidth - bookWidth);
    const dockHeight = Math.min(240, Math.max(195, Math.floor(totalHeight * 0.27)));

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
        // Verify all 4 panels exist in restored layout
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
    <div className="min-h-0 flex-1 w-full p-1" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      <DockviewReact
        className="h-full w-full"
        theme={dockTheme}
        components={PANEL_COMPONENTS}
        onReady={onReady}
      />
    </div>
  );
}
