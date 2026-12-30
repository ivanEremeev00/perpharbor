import { useState } from 'react';
import { usePaperStore } from '../engine/paperStore';
import { BottomDockPanel } from './BottomDockPanel';
import { ChartPanel } from './ChartPanel';
import { OrderBookPanel } from './OrderBookPanel';
import { OrderTicketPanel } from './OrderTicketPanel';

type MobileTab = 'chart' | 'book' | 'trade' | 'positions';

export function MobileWorkspace() {
  const [activeTab, setActiveTab] = useState<MobileTab>('chart');
  const posCount = usePaperStore((s) => Object.keys(s.positions).length);

  const tabs: { id: MobileTab; label: string }[] = [
    { id: 'chart', label: 'Chart' },
    { id: 'book', label: 'Order Book' },
    { id: 'trade', label: 'Trade' },
    { id: 'positions', label: `Positions (${posCount})` },
  ];

  return (
    <div
      data-testid="mobile-workspace"
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* Mobile Tab Switcher */}
      <div
        className="grid shrink-0 grid-cols-4 gap-1 px-2 py-1.5"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        {tabs.map((t) => {
          const active = t.id === activeTab;
          return (
            <button
              key={t.id}
              type="button"
              data-testid={`mobile-tab-${t.id}`}
              onClick={() => setActiveTab(t.id)}
              className="truncate rounded py-1.5 text-[11px] font-semibold transition-colors"
              style={{
                backgroundColor: active ? 'var(--bg-hover)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-secondary)',
                border: active ? '1px solid var(--border-strong)' : '1px solid transparent',
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Active View */}
      <div className="min-h-0 flex-1 w-full overflow-hidden">
        {activeTab === 'chart' && <ChartPanel />}
        {activeTab === 'book' && (
          <OrderBookPanel onPricePicked={() => setActiveTab('trade')} />
        )}
        {activeTab === 'trade' && <OrderTicketPanel />}
        {activeTab === 'positions' && <BottomDockPanel />}
      </div>
    </div>
  );
}
