import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const plotted = vi.hoisted(() => ({ update: vi.fn() }));

vi.mock('lightweight-charts', () => {
  const noop = () => {};
  const series = {
    setData: noop,
    update: plotted.update,
    applyOptions: noop,
    createPriceLine: () => ({}),
    removePriceLine: noop,
  };
  return {
    ColorType: { Solid: 'solid' },
    CrosshairMode: { Normal: 0 },
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3, SparseDotted: 4 },
    CandlestickSeries: 'Candlestick',
    HistogramSeries: 'Histogram',
    createChart: () => ({
      addSeries: () => series,
      applyOptions: noop,
      priceScale: () => ({ applyOptions: noop }),
      timeScale: () => ({ fitContent: noop }),
      subscribeCrosshairMove: noop,
      unsubscribeCrosshairMove: noop,
      remove: noop,
    }),
  };
});

import { MarketFeedController } from '../adapters';
import { ChartPanel } from '../components/ChartPanel';
import { useMarketStore } from '../store/marketStore';

describe('ChartPanel mobile OHLCV overlay (v0.2 UI P2-4)', () => {
  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    useMarketStore.setState({
      feedMode: 'demo',
      effectiveFeed: 'demo',
      status: 'demo',
      activeCoin: 'BTC',
      activeTimeframe: '15m',
      markets: {
        BTC: {
          coin: 'BTC',
          markPrice: 400,
          midPrice: 400,
          lastPrice: 400,
          bestBid: 399.5,
          bestAsk: 400.5,
          prevDayPrice: 399,
          change24hPct: 0.25,
          fundingRate: 0,
          openInterestUsd: 1_000_000,
          volume24hUsd: 2_000_000,
          maxLeverage: 40,
          szDecimals: 5,
        },
      },
      candles: [
        { time: 1700000000, open: 399, high: 401, low: 398, close: 400, volume: 209 },
      ],
      latestCandle: { time: 1700000000, open: 399, high: 401, low: 398, close: 400, volume: 209 },
    });
  });

  it('renders delta % and volume without responsive hiding classes so 390px mobile displays them', () => {
    render(<ChartPanel />);

    const deltaEl = screen.getByTestId('chart-ohlcv-delta');
    const volEl = screen.getByTestId('chart-ohlcv-volume');

    expect(deltaEl.className).not.toContain('hidden');
    expect(volEl.className).not.toContain('hidden');
    expect(deltaEl.textContent).toContain('+0.25%');
    expect(volEl.textContent).toContain('209.0');
  });

  it('plots the final previous close and volume when React batches the next bar, retaining sub-lot display precision', () => {
    render(<ChartPanel />);
    const initial = useMarketStore.getState().latestCandle!;
    const final = { ...initial, close: 401, volume: 240 };
    const next = { ...initial, time: initial.time + 900, volume: 0.001 };
    plotted.update.mockClear();
    act(() => {
      useMarketStore.setState({ candles: [final], latestCandle: final });
      useMarketStore.setState({ candles: [final, next], latestCandle: next });
    });
    expect(plotted.update.mock.calls.map(([bar]) => [bar.time, bar.close ?? bar.value])).toEqual([
      [final.time, 401], [final.time, 240], [next.time, 400], [next.time, 0.001],
    ]);
    expect(screen.getByTestId('chart-ohlcv-volume')).toHaveTextContent('0.001');
  });
  it('updates both series when the REST window already contains the next Lighter candle', () => {
    const starts = vi.spyOn(MarketFeedController.prototype, 'start').mockImplementation(() => {});
    try {
      useMarketStore.getState().startFeed('live', { venue: 'lighter', activeCoin: 'BTC', activeTimeframe: '15m' });
      const feed = starts.mock.calls[0]![3];
      const first = { time: 1600000000, open: 100, close: 101, high: 105, low: 99, volume: 2, lastTradeId: 40 };
      const next = { ...first, time: first.time + 900, close: 103, volume: 1, lastTradeId: 44 };
      feed.onCandlesSnapshot('BTC', '15m', [first, next]);
      render(<ChartPanel />);
      plotted.update.mockClear();
      act(() => {
        feed.onCandleUpdate('BTC', '15m', { ...first, close: 104, volume: 5, lastTradeId: 43 });
        feed.onCandleUpdate('BTC', '15m', { ...next, volume: 2, lastTradeId: 45 });
        feed.onCandleUpdate('BTC', '15m', first);
      });
      expect(useMarketStore.getState().candles.map(b => [b.close, b.volume, b.lastTradeId])).toEqual([
        [104, 5, 43], [103, 2, 45],
      ]);
      expect(plotted.update.mock.calls.map(([bar, historical]) => [bar.time, bar.close ?? bar.value, historical])).toEqual([
        [first.time, 104, true], [first.time, 5, true], [next.time, 103, false], [next.time, 2, false],
      ]);
    } finally { useMarketStore.getState().stopFeed(); starts.mockRestore(); }
  });
});
