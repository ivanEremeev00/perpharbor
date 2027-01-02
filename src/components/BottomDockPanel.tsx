import { VENUES } from '../adapters/types';
import { useMemo, useState } from 'react';
import { History, Layers, ListOrdered } from 'lucide-react';
import {
  calcRoePct,
  calcUnrealizedPnl,
  formatPct,
  formatPrice,
  formatSize,
  formatUsd,
} from '../engine/perpMath';
import { usePaperStore } from '../engine/paperStore';
import { useBrandStore } from '../store/brandStore';
import { isExchangeTimestampFresh, QUOTE_FRESHNESS_MS, useMarketStore } from '../store/marketStore';

type DockTab = 'positions' | 'orders' | 'history';

function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('en-US', { hour12: false });
}

export function BottomDockPanel() {
  const [tab, setTab] = useState<DockTab>('positions');
  const [currentMarketOnly, setCurrentMarketOnly] = useState<boolean>(false);
  const [actionFeedback, setActionFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const venue = useMarketStore(s => s.venue);
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const markets = useMarketStore((s) => s.markets);
  const topQuote = useMarketStore((s) => s.topQuote);
  const quotesByCoin = useMarketStore((s) => s.quotesByCoin);
  const setActiveCoin = useMarketStore((s) => s.setActiveCoin);
  const builderFeeBps = useBrandStore(s => venue === 'lighter' ? 0 : s.builderFeeBps);

  const activeFeed = usePaperStore((s) => s.activeFeed);
  const liveExecutionPaused = usePaperStore((s) => s.liveExecutionPaused);
  const cashBalance = usePaperStore((s) => s.cashBalance);
  const positionsMap = usePaperStore((s) => s.positions);
  const openOrders = usePaperStore((s) => s.openOrders);
  const tradeHistory = usePaperStore((s) => s.tradeHistory);
  const closePosition = usePaperStore((s) => s.closePosition);
  const reversePosition = usePaperStore((s) => s.reversePosition);
  const cancelOrder = usePaperStore((s) => s.cancelOrder);

  const allPositions = useMemo(() => Object.values(positionsMap), [positionsMap]);

  const visiblePositions = useMemo(
    () => (currentMarketOnly ? allPositions.filter((p) => p.coin === activeCoin) : allPositions),
    [allPositions, currentMarketOnly, activeCoin],
  );
  const visibleOrders = useMemo(
    () => (currentMarketOnly ? openOrders.filter((o) => o.coin === activeCoin) : openOrders),
    [openOrders, currentMarketOnly, activeCoin],
  );
  const visibleHistory = useMemo(
    () => (currentMarketOnly ? tradeHistory.filter((h) => h.coin === activeCoin) : tradeHistory),
    [tradeHistory, currentMarketOnly, activeCoin],
  );

  const totalUnrealizedPnl = useMemo(() => {
    let sum = 0;
    for (const pos of allPositions) {
      const mark = markets[pos.coin]?.markPrice ?? pos.entryPrice;
      sum += calcUnrealizedPnl(pos.side, pos.sizeCoins, pos.entryPrice, mark);
    }
    return sum;
  }, [allPositions, markets]);

  const totalEquity = useMemo(() => {
    const posMargin = allPositions.reduce((acc, p) => acc + p.margin, 0);
    const ordMargin = openOrders.reduce((acc, o) => acc + o.reservedMargin + o.reservedFee, 0);
    return cashBalance + posMargin + ordMargin + totalUnrealizedPnl;
  }, [cashBalance, allPositions, openOrders, totalUnrealizedPnl]);

  const isPaused = activeFeed === 'live' && liveExecutionPaused;

  // Strictly observed fresh executable quotes — NEVER substitute markPrice and respect withdrawn/expired sides (P1-05, P1-08)
  const getExecQuotes = (coin: string) => {
    const q = topQuote && topQuote.coin === coin ? topQuote : quotesByCoin[coin];
    if (q) {
      const nowMs = Date.now();
      const exchFresh = isExchangeTimestampFresh(q.timestamp, nowMs);
      const bidTs = q.bidReceivedAt ?? q.receivedAt ?? 0;
      const askTs = q.askReceivedAt ?? q.receivedAt ?? 0;
      const bidFresh = exchFresh && q.bestBid > 0 && (bidTs === 0 || nowMs - bidTs <= QUOTE_FRESHNESS_MS);
      const askFresh = exchFresh && q.bestAsk > 0 && (askTs === 0 || nowMs - askTs <= QUOTE_FRESHNESS_MS);
      return {
        bid: bidFresh ? q.bestBid : 0,
        ask: askFresh ? q.bestAsk : 0,
      };
    }
    return { bid: 0, ask: 0 };
  };

  return (
    <div
      data-testid="bottom-dock-panel"
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-well)' }}
    >
      {/* Compact Chrome Sub-Header */}
      <div
        className="flex min-h-[34px] shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1"
        style={{
          backgroundColor: 'var(--bg-chrome)',
          borderBottom: '1px solid var(--border-hairline)',
        }}
      >
        <div className="flex items-center gap-1">
          {[
            { id: 'positions' as const, label: 'Positions', count: allPositions.length },
            { id: 'orders' as const, label: 'Open Orders', count: openOrders.length },
            { id: 'history' as const, label: 'Trade History', count: tradeHistory.length },
          ].map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`dock-tab-${item.id}`}
                onClick={() => setTab(item.id)}
                className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-hover)' : 'transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                <span>{item.label}</span>
                <span
                  className="font-mono-num rounded-full px-1.5 py-[1px] text-[10px]"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-well)',
                    color: active ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="hidden items-center gap-3 font-mono-num text-[11px] sm:flex">
          {/* Current Market filter toggle */}
          <label
            data-testid="dock-filter-current-market"
            className="flex cursor-pointer items-center gap-1.5 font-sans text-[11px] select-none"
            style={{ color: currentMarketOnly ? 'var(--text-primary)' : 'var(--text-muted)' }}
          >
            <input
              type="checkbox"
              checked={currentMarketOnly}
              onChange={(e) => setCurrentMarketOnly(e.target.checked)}
              className="h-3 w-3 accent-[var(--accent)]"
            />
            <span>{activeCoin} only</span>
          </label>

          <span className="h-3 w-px" style={{ backgroundColor: 'var(--border-hairline)' }} />

          <span
            className="rounded px-1.5 py-0.5 font-sans text-[10px] font-medium uppercase"
            style={{
              backgroundColor: 'var(--bg-well)',
              color: 'var(--text-secondary)',
            }}
          >
            {activeFeed === 'live' ? 'Live Paper' : 'Demo Paper'}
          </span>
          <span style={{ color: 'var(--text-muted)' }}>
            Equity <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{formatUsd(totalEquity)}</span>
          </span>
          <span style={{ color: 'var(--text-muted)' }}>
            uPnL{' '}
            <span
              className="font-semibold"
              style={{
                color:
                  totalUnrealizedPnl > 0
                    ? 'var(--long)'
                    : totalUnrealizedPnl < 0
                      ? 'var(--short)'
                      : 'var(--text-secondary)',
              }}
            >
              {formatUsd(totalUnrealizedPnl, true)}
            </span>
          </span>
          <a
            href="/THIRD_PARTY_NOTICES.txt"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="dock-notices-link"
            className="font-sans text-[10px] hover:underline"
            style={{ color: 'var(--text-muted)' }}
          >
            Notices
          </a>
        </div>
      </div>

      {/* Action feedback banner (e.g. Reverse rejection or close confirmation) (P1-09) */}
      {actionFeedback && (
        <div
          data-testid="dock-action-feedback"
          className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 text-[11px] font-medium"
          style={{
            backgroundColor: actionFeedback.kind === 'ok' ? 'var(--long-bg)' : 'var(--short-bg)',
            color: actionFeedback.kind === 'ok' ? 'var(--long)' : 'var(--short)',
            borderBottom: '1px solid var(--border-hairline)',
          }}
        >
          <span>{actionFeedback.text}</span>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            className="text-[10px] underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === 'positions' && (
          <>
            {visiblePositions.length === 0 ? (
              <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1 px-4 text-center">
                <Layers className="h-[18px] w-[18px]" style={{ color: 'var(--text-muted)' }} />
                <div className="text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  No open positions{currentMarketOnly ? ` on ${activeCoin}` : ''}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Place a paper Long or Short on {activeFeed === 'live' ? VENUES[venue] : 'Demo'} — zero wallet needed
                </div>
              </div>
            ) : (
              <table className="w-full min-w-[660px] border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10" style={{ backgroundColor: 'var(--bg-chrome)' }}>
                  <tr
                    className="h-[30px] text-[10px] font-medium"
                    style={{
                      color: 'var(--text-muted)',
                      borderBottom: '1px solid var(--border-hairline)',
                    }}
                  >
                    <th className="px-3 font-medium">Market</th>
                    <th className="px-2 text-right font-medium">Size</th>
                    <th className="px-2 text-right font-medium">Entry</th>
                    <th className="px-2 text-right font-medium">Mark</th>
                    <th className="px-2 text-right font-medium">Est. Liq</th>
                    <th className="px-2 text-right font-medium">uPnL (ROE%)</th>
                    <th className="px-2 font-medium">TP / SL</th>
                    <th className="px-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePositions.map((pos) => {
                    const m = markets[pos.coin];
                    const mark = m?.markPrice ?? pos.entryPrice;
                    const uPnl = calcUnrealizedPnl(pos.side, pos.sizeCoins, pos.entryPrice, mark);
                    const roe = calcRoePct(uPnl, pos.margin);
                    const notional = pos.sizeCoins * mark;
                    const isProfit = uPnl >= 0;
                    const quotes = getExecQuotes(pos.coin);
                    const closeExec = pos.side === 'long' ? quotes.bid : quotes.ask;
                    const reverseOpenExec = pos.side === 'long' ? quotes.bid : quotes.ask;
                    const hasExecQuote = closeExec > 0;
                    const sideColor = pos.side === 'long' ? 'var(--long)' : 'var(--short)';

                    return (
                      <tr
                        key={pos.coin}
                        data-testid={`position-row-${pos.coin}`}
                        className="h-9 transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          borderBottom: '1px solid var(--border-hairline)',
                          boxShadow: `inset 2.5px 0 0 ${sideColor}`,
                        }}
                      >
                        <td className="px-3 py-1.5">
                          <button
                            type="button"
                            onClick={() => setActiveCoin(pos.coin)}
                            className="flex items-center gap-1.5 font-medium hover:underline"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                              style={{
                                backgroundColor: pos.side === 'long' ? 'var(--long-bg)' : 'var(--short-bg)',
                                color: sideColor,
                              }}
                            >
                              {pos.side} {pos.leverage}x
                            </span>
                            <span className="font-semibold">{pos.coin}-PERP</span>
                          </button>
                        </td>
                        <td className="font-mono-num px-2 py-1.5 text-right">
                          <div style={{ color: 'var(--text-primary)' }}>
                            {formatSize(pos.sizeCoins, mark, pos.szDecimals)} {pos.coin}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {formatUsd(notional)}
                          </div>
                        </td>
                        <td className="font-mono-num px-2 py-1.5 text-right" style={{ color: 'var(--text-primary)' }}>
                          ${formatPrice(pos.entryPrice, pos.szDecimals, markets[pos.coin]?.rules?.priceDecimals)}
                        </td>
                        <td className="font-mono-num px-2 py-1.5 text-right" style={{ color: 'var(--text-primary)' }}>
                          ${formatPrice(mark, pos.szDecimals, markets[pos.coin]?.rules?.priceDecimals)}
                        </td>
                        <td className="font-mono-num px-2 py-1.5 text-right" style={{ color: 'var(--warning)' }}>
                          ${formatPrice(pos.liqPrice, pos.szDecimals, markets[pos.coin]?.rules?.priceDecimals)}
                        </td>
                        <td
                          data-testid={`position-pnl-${pos.coin}`}
                          className="font-mono-num px-2 py-1.5 text-right font-semibold"
                          style={{ color: isProfit ? 'var(--long)' : 'var(--short)' }}
                        >
                          <div>{formatUsd(uPnl, true)}</div>
                          <div className="text-[10px] font-normal">{formatPct(roe)}</div>
                        </td>
                        <td className="font-mono-num px-2 py-1.5 text-[10px]">
                          {pos.tpPrice || pos.slPrice ? (
                            <div className="flex flex-col gap-0.5">
                              {pos.tpPrice && (
                                <span style={{ color: 'var(--long)' }}>
                                  TP ${formatPrice(pos.tpPrice, pos.szDecimals, markets[pos.coin]?.rules?.priceDecimals)}
                                  {pos.pendingTpTriggered ? ' (pending)' : ''}
                                </span>
                              )}
                              {pos.slPrice && (
                                <span style={{ color: 'var(--short)' }}>
                                  SL ${formatPrice(pos.slPrice, pos.szDecimals, markets[pos.coin]?.rules?.priceDecimals)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>—</span>
                          )}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isPaused || !hasExecQuote}
                              title={!hasExecQuote ? `Waiting for executable quote on ${pos.coin}` : undefined}
                              data-testid={`reverse-position-${pos.coin}`}
                              onClick={() => {
                                const res = reversePosition(
                                  pos.coin,
                                  closeExec,
                                  reverseOpenExec,
                                  builderFeeBps,
                                  undefined,
                                  markets[pos.coin]?.singleTierMaxNotionalUsd,
                                );
                                setActionFeedback({
                                  kind: res.ok ? 'ok' : 'err',
                                  text: res.ok
                                    ? (res.message ?? `Reversed ${pos.coin}`)
                                    : (res.error ?? 'Reverse failed'),
                                });
                              }}
                              className="h-6 rounded-md px-2 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45"
                              style={{
                                backgroundColor: 'var(--bg-chrome)',
                                border: '1px solid var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              Reverse
                            </button>
                            <button
                              type="button"
                              disabled={isPaused || !hasExecQuote}
                              title={!hasExecQuote ? `Waiting for executable quote on ${pos.coin}` : undefined}
                              data-testid={`close-position-${pos.coin}`}
                              onClick={() => {
                                const res = closePosition(pos.coin, closeExec, builderFeeBps);
                                setActionFeedback({
                                  kind: res.ok ? 'ok' : 'err',
                                  text: res.ok
                                    ? `Closed ${pos.coin} @ $${formatPrice(closeExec, pos.szDecimals, markets[pos.coin]?.rules?.priceDecimals)}`
                                    : (res.error ?? 'Close failed'),
                                });
                              }}
                              className="h-6 rounded-md px-2.5 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:opacity-45"
                              style={{
                                backgroundColor: 'var(--short-bg)',
                                color: 'var(--short)',
                              }}
                            >
                              Close
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </>
        )}

        {tab === 'orders' && (
          <>
            {visibleOrders.length === 0 ? (
              <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1 px-4 text-center">
                <ListOrdered className="h-[18px] w-[18px]" style={{ color: 'var(--text-muted)' }} />
                <div className="text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  No resting limit orders{currentMarketOnly ? ` on ${activeCoin}` : ''}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Click any Order Book price level to pre-fill a Limit order
                </div>
              </div>
            ) : (
              <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10" style={{ backgroundColor: 'var(--bg-chrome)' }}>
                  <tr
                    className="h-[30px] text-[10px] font-medium"
                    style={{
                      color: 'var(--text-muted)',
                      borderBottom: '1px solid var(--border-hairline)',
                    }}
                  >
                    <th className="px-3 font-medium">Market</th>
                    <th className="px-2 text-right font-medium">Limit Price</th>
                    <th className="px-2 text-right font-medium">Size (USD)</th>
                    <th className="px-2 text-right font-medium">Margin</th>
                    <th className="px-2 font-medium">TP / SL</th>
                    <th className="px-3 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleOrders.map((ord) => (
                    <tr
                      key={ord.id}
                      data-testid={`open-order-row-${ord.coin}`}
                      className="h-9 transition-colors hover:bg-[var(--bg-hover)]"
                      style={{ borderBottom: '1px solid var(--border-hairline)' }}
                    >
                      <td className="px-3 py-1.5 font-medium">
                        <span
                          className="mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                          style={{
                            backgroundColor: ord.side === 'long' ? 'var(--long-bg)' : 'var(--short-bg)',
                            color: ord.side === 'long' ? 'var(--long)' : 'var(--short)',
                          }}
                        >
                          {ord.side} {ord.leverage}x
                        </span>
                        <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {ord.coin}-PERP
                        </span>
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-right" style={{ color: 'var(--text-primary)' }}>
                        ${formatPrice(ord.limitPrice, ord.szDecimals, markets[ord.coin]?.rules?.priceDecimals)}
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-right" style={{ color: 'var(--text-primary)' }}>
                        {formatUsd(ord.sizeUsd)}
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-right" style={{ color: 'var(--text-secondary)' }}>
                        {formatUsd(ord.reservedMargin)}
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {ord.tpPrice ? `TP $${formatPrice(ord.tpPrice, ord.szDecimals, markets[ord.coin]?.rules?.priceDecimals)}` : '—'}{' '}
                        {ord.slPrice ? `SL $${formatPrice(ord.slPrice, ord.szDecimals, markets[ord.coin]?.rules?.priceDecimals)}` : ''}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => cancelOrder(ord.id)}
                          className="h-6 rounded-md px-2.5 text-[11px] font-medium"
                          style={{ backgroundColor: 'var(--short-bg)', color: 'var(--short)' }}
                        >
                          Cancel
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}

        {tab === 'history' && (
          <>
            {visibleHistory.length === 0 ? (
              <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1 px-4 text-center">
                <History className="h-[18px] w-[18px]" style={{ color: 'var(--text-muted)' }} />
                <div className="text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  No paper fills yet{currentMarketOnly ? ` on ${activeCoin}` : ''}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Executed market and limit trades appear here with fees and realized PnL
                </div>
              </div>
            ) : (
              <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10" style={{ backgroundColor: 'var(--bg-chrome)' }}>
                  <tr
                    className="h-[30px] text-[10px] font-medium"
                    style={{
                      color: 'var(--text-muted)',
                      borderBottom: '1px solid var(--border-hairline)',
                    }}
                  >
                    <th className="px-3 font-medium">Time</th>
                    <th className="px-2 font-medium">Market</th>
                    <th className="px-2 font-medium">Action</th>
                    <th className="px-2 text-right font-medium">Fill Price</th>
                    <th className="px-2 text-right font-medium">Notional</th>
                    <th className="px-2 text-right font-medium">Fee</th>
                    <th className="px-3 text-right font-medium">Realized PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleHistory.map((fill) => (
                    <tr
                      key={fill.id}
                      data-testid="history-row"
                      className="h-9 transition-colors hover:bg-[var(--bg-hover)]"
                      style={{ borderBottom: '1px solid var(--border-hairline)' }}
                    >
                      <td className="font-mono-num px-3 py-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {formatTimestamp(fill.timestamp)}
                      </td>
                      <td className="px-2 py-1.5 font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {fill.coin}-PERP
                      </td>
                      <td className="px-2 py-1.5">
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                          style={{
                            backgroundColor: fill.side === 'long' ? 'var(--long-bg)' : 'var(--short-bg)',
                            color: fill.side === 'long' ? 'var(--long)' : 'var(--short)',
                          }}
                        >
                          {fill.action} · {fill.side}
                        </span>
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-right" style={{ color: 'var(--text-primary)' }}>
                        ${formatPrice(fill.price, markets[fill.coin]?.szDecimals, markets[fill.coin]?.rules?.priceDecimals)}
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-right" style={{ color: 'var(--text-primary)' }}>
                        {formatUsd(fill.notionalUsd)}
                      </td>
                      <td className="font-mono-num px-2 py-1.5 text-right text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        {formatUsd(fill.feeUsd)}
                      </td>
                      <td
                        className="font-mono-num px-3 py-1.5 text-right font-semibold"
                        style={{
                          color:
                            fill.realizedPnl > 0
                              ? 'var(--long)'
                              : fill.realizedPnl < 0
                                ? 'var(--short)'
                                : 'var(--text-muted)',
                        }}
                      >
                        {fill.realizedPnl === 0 ? '—' : formatUsd(fill.realizedPnl, true)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>
    </div>
  );
}
