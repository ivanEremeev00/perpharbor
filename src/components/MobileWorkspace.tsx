import { useState } from 'react';
import type { Side } from '../engine/perpMath';
import { usePaperStore } from '../engine/paperStore';
import { useMarketStore } from '../store/marketStore';
import { BottomDockPanel } from './BottomDockPanel';
import { ChartPanel } from './ChartPanel';
import { OrderBookPanel } from './OrderBookPanel';
import { OrderTicketPanel } from './OrderTicketPanel';

type MobileTab = 'chart' | 'book' | 'trade' | 'positions';

export function MobileWorkspace() {
  const [activeTab, setActiveTab] = useState<MobileTab>('chart');
  const [preferredTradeSide, setPreferredTradeSide] = useState<{ side: Side; nonce: number } | null>(null);
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const posCount = usePaperStore((s) => Object.keys(s.positions).length);

  const tabs: { id: MobileTab; label: string }[] = [
    { id: 'chart', label: 'Chart' },
    { id: 'book', label: 'Order Book' },
    { id: 'trade', label: 'Trade' },
    { id: 'positions', label: `Positions (${posCount})` },
  ];

  const handleQuickTrade = (side: Side) => {
    setPreferredTradeSide((prev) => ({ side, nonce: (prev?.nonce ?? 0) + 1 }));
    setActiveTab('trade');
  };

  const archived = useMarketStore(s => s.status === 'archived');
  const showQuickBar = !archived && (activeTab === 'chart' || activeTab === 'book');

  return (
    <div
      data-testid="mobile-workspace"
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* Sleek 36px Underlined Mobile Tab Bar */}
      <div
        className="grid h-9 shrink-0 grid-cols-4 px-2"
        style={{
          backgroundColor: 'var(--bg-chrome)',
          borderBottom: '1px solid var(--border-hairline)',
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
              className="-mb-px flex items-center justify-center truncate text-[12px] font-medium transition-colors"
              style={{
                color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent',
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
        {activeTab === 'trade' && (
          <OrderTicketPanel
            initialSide={preferredTradeSide?.side}
            initialSideNonce={preferredTradeSide?.nonce}
          />
        )}
        {activeTab === 'positions' && <BottomDockPanel />}
      </div>

      {/* Sticky Bottom 52px Thumb Bar on Chart & Order Book tabs */}
      {showQuickBar && (
        <div
          data-testid="mobile-quick-trade-bar"
          className="grid h-[52px] shrink-0 grid-cols-2 gap-2 px-3 py-1.5"
          style={{
            backgroundColor: 'var(--bg-chrome)',
            borderTop: '1px solid var(--border-hairline)',
            paddingBottom: 'max(6px, env(safe-area-inset-bottom))',
          }}
        >
          <button
            type="button"
            data-testid="mobile-quick-long"
            onClick={() => handleQuickTrade('long')}
            className="flex h-full items-center justify-center rounded-lg text-xs font-semibold text-white transition-opacity active:opacity-90"
            style={{ backgroundColor: 'var(--long)' }}
          >
            Long {activeCoin}
          </button>
          <button
            type="button"
            data-testid="mobile-quick-short"
            onClick={() => handleQuickTrade('short')}
            className="flex h-full items-center justify-center rounded-lg text-xs font-semibold text-white transition-opacity active:opacity-90"
            style={{ backgroundColor: 'var(--short)' }}
          >
            Short {activeCoin}
          </button>
        </div>
      )}
    </div>
  );
}
