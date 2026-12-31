import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('lightweight-charts', () => {
  const noop = () => {};
  const series = {
    setData: noop,
    update: noop,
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
});
