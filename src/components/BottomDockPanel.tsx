import { useMemo, useState } from 'react';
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
import { QUOTE_FRESHNESS_MS, useMarketStore } from '../store/marketStore';

type DockTab = 'positions' | 'orders' | 'history';

function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('en-US', { hour12: false });
}

export function BottomDockPanel() {
  const [tab, setTab] = useState<DockTab>('positions');
  const [actionFeedback, setActionFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const markets = useMarketStore((s) => s.markets);
  const topQuote = useMarketStore((s) => s.topQuote);
  const quotesByCoin = useMarketStore((s) => s.quotesByCoin);
  const setActiveCoin = useMarketStore((s) => s.setActiveCoin);
  const builderFeeBps = useBrandStore((s) => s.builderFeeBps);

  const activeFeed = usePaperStore((s) => s.activeFeed);
  const liveExecutionPaused = usePaperStore((s) => s.liveExecutionPaused);
  const cashBalance = usePaperStore((s) => s.cashBalance);
  const positionsMap = usePaperStore((s) => s.positions);
  const openOrders = usePaperStore((s) => s.openOrders);
  const tradeHistory = usePaperStore((s) => s.tradeHistory);
  const closePosition = usePaperStore((s) => s.closePosition);
  const reversePosition = usePaperStore((s) => s.reversePosition);
  const cancelOrder = usePaperStore((s) => s.cancelOrder);

  const positions = useMemo(() => Object.values(positionsMap), [positionsMap]);

  const totalUnrealizedPnl = useMemo(() => {
    let sum = 0;
    for (const pos of positions) {
      const mark = markets[pos.coin]?.markPrice ?? pos.entryPrice;
      sum += calcUnrealizedPnl(pos.side, pos.sizeCoins, pos.entryPrice, mark);
    }
    return sum;
  }, [positions, markets]);

  const totalEquity = useMemo(() => {
    const posMargin = positions.reduce((acc, p) => acc + p.margin, 0);
    const ordMargin = openOrders.reduce((acc, o) => acc + o.reservedMargin + o.reservedFee, 0);
    return cashBalance + posMargin + ordMargin + totalUnrealizedPnl;
  }, [cashBalance, positions, openOrders, totalUnrealizedPnl]);

  const isPaused = activeFeed === 'live' && liveExecutionPaused;

  // Strictly observed fresh executable quotes — NEVER substitute markPrice and respect withdrawn/expired sides (P1-05, P1-08)
  const getExecQuotes = (coin: string) => {
    const q = topQuote && topQuote.coin === coin ? topQuote : quotesByCoin[coin];
    if (q) {
      const nowMs = Date.now();
      const bidTs = q.bidReceivedAt ?? q.receivedAt ?? 0;
      const askTs = q.askReceivedAt ?? q.receivedAt ?? 0;
      const bidFresh = q.bestBid > 0 && (bidTs === 0 || nowMs - bidTs <= QUOTE_FRESHNESS_MS);
      const askFresh = q.bestAsk > 0 && (askTs === 0 || nowMs - askTs <= QUOTE_FRESHNESS_MS);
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
      style={{ backgroundColor: 'var(--bg-panel)' }}
    >
      {/* Tabs + Account Readout */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="dock-tab-positions"
            onClick={() => setTab('positions')}
            className="rounded px-2.5 py-1 text-[11px] font-semibold transition-colors"
            style={{
              backgroundColor: tab === 'positions' ? 'var(--bg-hover)' : 'transparent',
              color: tab === 'positions' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Positions ({positions.length})
          </button>
          <button
            type="button"
            data-testid="dock-tab-orders"
            onClick={() => setTab('orders')}
            className="rounded px-2.5 py-1 text-[11px] font-semibold transition-colors"
            style={{
              backgroundColor: tab === 'orders' ? 'var(--bg-hover)' : 'transparent',
              color: tab === 'orders' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Open Orders ({openOrders.length})
          </button>
          <button
            type="button"
            data-testid="dock-tab-history"
            onClick={() => setTab('history')}
            className="rounded px-2.5 py-1 text-[11px] font-semibold transition-colors"
            style={{
              backgroundColor: tab === 'history' ? 'var(--bg-hover)' : 'transparent',
              color: tab === 'history' ? 'var(--text-primary)' : 'var(--text-muted)',
            }}
          >
            Trade History ({tradeHistory.length})
          </button>
        </div>

        <div className="hidden items-center gap-3 font-mono-num text-[11px] sm:flex">
          <span
            className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
            }}
          >
            {activeFeed === 'live' ? 'Live Paper' : 'Demo Paper'}
          </span>
          <span style={{ color: 'var(--text-muted)' }}>
            Equity <strong style={{ color: 'var(--text-primary)' }}>{formatUsd(totalEquity)}</strong>
          </span>
          <span style={{ color: 'var(--text-muted)' }}>
            uPnL{' '}
            <strong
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
            </strong>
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
          className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] font-medium"
          style={{
            backgroundColor: actionFeedback.kind === 'ok' ? 'var(--long-bg)' : 'var(--short-bg)',
            color: actionFeedback.kind === 'ok' ? 'var(--long)' : 'var(--short)',
            borderBottom: '1px solid var(--border-subtle)',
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
            {positions.length === 0 ? (
              <div className="flex h-full min-h-[120px] items-center justify-center px-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                No open positions on {activeFeed === 'live' ? 'Live HL' : 'Demo'} paper account. Place a paper Long or Short in the Order Ticket to see live ticking PnL and chart levels.
              </div>
            ) : (
              <table className="w-full min-w-[660px] border-collapse text-left text-xs">
                <thead>
                  <tr
                    className="text-[10px] font-semibold uppercase tracking-wider"
                    style={{
                      color: 'var(--text-muted)',
                      borderBottom: '1px solid var(--border-subtle)',
                    }}
                  >
                    <th className="px-3 py-2">Market</th>
                    <th className="px-2 py-2 text-right">Size</th>
                    <th className="px-2 py-2 text-right">Entry</th>
                    <th className="px-2 py-2 text-right">Mark</th>
                    <th className="px-2 py-2 text-right">Est. Liq</th>
                    <th className="px-2 py-2 text-right">uPnL (ROE%)</th>
                    <th className="px-2 py-2">TP / SL</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.map((pos) => {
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

                    return (
                      <tr
                        key={pos.coin}
                        data-testid={`position-row-${pos.coin}`}
                        style={{ borderBottom: '1px solid var(--border-subtle)' }}
                      >
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() => setActiveCoin(pos.coin)}
                            className="flex items-center gap-1.5 font-semibold hover:underline"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                              style={{
                                backgroundColor: pos.side === 'long' ? 'var(--long-bg)' : 'var(--short-bg)',
                                color: pos.side === 'long' ? 'var(--long)' : 'var(--short)',
                              }}
                            >
                              {pos.side} {pos.leverage}x
                            </span>
                            <span>{pos.coin}-PERP</span>
                          </button>
                        </td>
                        <td className="font-mono-num px-2 py-2 text-right">
                          <div style={{ color: 'var(--text-primary)' }}>
                            {formatSize(pos.sizeCoins, mark, pos.szDecimals)} {pos.coin}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {formatUsd(notional)}
                          </div>
                        </td>
                        <td className="font-mono-num px-2 py-2 text-right" style={{ color: 'var(--text-primary)' }}>
                          ${formatPrice(pos.entryPrice, pos.szDecimals)}
                        </td>
                        <td className="font-mono-num px-2 py-2 text-right" style={{ color: 'var(--text-primary)' }}>
                          ${formatPrice(mark, pos.szDecimals)}
                        </td>
                        <td className="font-mono-num px-2 py-2 text-right" style={{ color: 'var(--warning)' }}>
                          ${formatPrice(pos.liqPrice, pos.szDecimals)}
                        </td>
                        <td
                          data-testid={`position-pnl-${pos.coin}`}
                          className="font-mono-num px-2 py-2 text-right font-semibold"
                          style={{ color: isProfit ? 'var(--long)' : 'var(--short)' }}
                        >
                          <div>{formatUsd(uPnl, true)}</div>
                          <div className="text-[10px]">{formatPct(roe)}</div>
                        </td>
                        <td className="font-mono-num px-2 py-2 text-[10px]">
                          {pos.tpPrice || pos.slPrice ? (
                            <div className="flex flex-col gap-0.5">
                              {pos.tpPrice && (
                                <span style={{ color: 'var(--long)' }}>
                                  TP ${formatPrice(pos.tpPrice, pos.szDecimals)}
                                  {pos.pendingTpTriggered ? ' (pending)' : ''}
                                </span>
                              )}
                              {pos.slPrice && (
                                <span style={{ color: 'var(--short)' }}>
                                  SL ${formatPrice(pos.slPrice, pos.szDecimals)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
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
                              className="rounded px-2 py-1 text-[11px] font-semibold transition-colors disabled:opacity-45"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                border: '1px solid var(--border-strong)',
                                color: 'var(--text-primary)',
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
                                    ? `Closed ${pos.coin} @ $${formatPrice(closeExec, pos.szDecimals)}`
                                    : (res.error ?? 'Close failed'),
                                });
                              }}
                              className="rounded px-2 py-1 text-[11px] font-semibold transition-colors disabled:opacity-45"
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
            {openOrders.length === 0 ? (
              <div className="flex h-full min-h-[120px] items-center justify-center px-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                No resting limit orders. Click any Order Book price to pre-fill a Limit order.
              </div>
            ) : (
              <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                <thead>
                  <tr
                    className="text-[10px] font-semibold uppercase tracking-wider"
                    style={{
                      color: 'var(--text-muted)',
                      borderBottom: '1px solid var(--border-subtle)',
                    }}
                  >
                    <th className="px-3 py-2">Market</th>
                    <th className="px-2 py-2 text-right">Limit Price</th>
                    <th className="px-2 py-2 text-right">Size (USD)</th>
                    <th className="px-2 py-2 text-right">Margin</th>
                    <th className="px-2 py-2">TP / SL</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {openOrders.map((ord) => (
                    <tr key={ord.id} data-testid={`open-order-row-${ord.coin}`} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td className="px-3 py-2 font-semibold">
                        <span
                          className="mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                          style={{
                            backgroundColor: ord.side === 'long' ? 'var(--long-bg)' : 'var(--short-bg)',
                            color: ord.side === 'long' ? 'var(--long)' : 'var(--short)',
                          }}
                        >
                          {ord.side} {ord.leverage}x
                        </span>
                        {ord.coin}-PERP
                      </td>
                      <td className="font-mono-num px-2 py-2 text-right" style={{ color: 'var(--text-primary)' }}>
                        ${formatPrice(ord.limitPrice, ord.szDecimals)}
                      </td>
                      <td className="font-mono-num px-2 py-2 text-right" style={{ color: 'var(--text-primary)' }}>
                        {formatUsd(ord.sizeUsd)}
                      </td>
                      <td className="font-mono-num px-2 py-2 text-right" style={{ color: 'var(--text-secondary)' }}>
                        {formatUsd(ord.reservedMargin)}
                      </td>
                      <td className="font-mono-num px-2 py-2 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {ord.tpPrice ? `TP $${formatPrice(ord.tpPrice, ord.szDecimals)}` : '—'}{' '}
                        {ord.slPrice ? `SL $${formatPrice(ord.slPrice, ord.szDecimals)}` : ''}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => cancelOrder(ord.id)}
                          className="rounded px-2 py-1 text-[11px] font-semibold"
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
            {tradeHistory.length === 0 ? (
              <div className="flex h-full min-h-[120px] items-center justify-center px-4 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                No paper fills recorded yet.
              </div>
            ) : (
              <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                <thead>
                  <tr
                    className="text-[10px] font-semibold uppercase tracking-wider"
                    style={{
                      color: 'var(--text-muted)',
                      borderBottom: '1px solid var(--border-subtle)',
                    }}
                  >
                    <th className="px-3 py-2">Time</th>
                    <th className="px-2 py-2">Market</th>
                    <th className="px-2 py-2">Action</th>
                    <th className="px-2 py-2 text-right">Fill Price</th>
                    <th className="px-2 py-2 text-right">Notional</th>
                    <th className="px-2 py-2 text-right">Fee</th>
                    <th className="px-3 py-2 text-right">Realized PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {tradeHistory.map((fill) => (
                    <tr
                      key={fill.id}
                      data-testid="history-row"
                      style={{ borderBottom: '1px solid var(--border-subtle)' }}
                    >
                      <td className="font-mono-num px-3 py-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {formatTimestamp(fill.timestamp)}
                      </td>
                      <td className="px-2 py-2 font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {fill.coin}-PERP
                      </td>
                      <td className="px-2 py-2">
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                          style={{
                            backgroundColor: fill.side === 'long' ? 'var(--long-bg)' : 'var(--short-bg)',
                            color: fill.side === 'long' ? 'var(--long)' : 'var(--short)',
                          }}
                        >
                          {fill.action} · {fill.side}
                        </span>
                      </td>
                      <td className="font-mono-num px-2 py-2 text-right" style={{ color: 'var(--text-primary)' }}>
                        ${formatPrice(fill.price)}
                      </td>
                      <td className="font-mono-num px-2 py-2 text-right" style={{ color: 'var(--text-primary)' }}>
                        {formatUsd(fill.notionalUsd)}
                      </td>
                      <td className="font-mono-num px-2 py-2 text-right text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        {formatUsd(fill.feeUsd)}
                      </td>
                      <td
                        className="font-mono-num px-3 py-2 text-right font-semibold"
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
