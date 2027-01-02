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
});
