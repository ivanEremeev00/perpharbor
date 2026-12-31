import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../components/ChartPanel', () => ({
  ChartPanel: () => <div data-testid="chart-panel-stub" />,
}));

import { MobileWorkspace } from '../components/MobileWorkspace';
import { usePaperStore } from '../engine/paperStore';
import { useMarketStore } from '../store/marketStore';

describe('MobileWorkspace click-to-limit handoff (P2-03)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    usePaperStore.getState().resetAccount('demo');
    usePaperStore.getState().setActiveFeed('demo');
    useMarketStore.setState({
      feedMode: 'demo',
      effectiveFeed: 'demo',
      status: 'demo',
      activeCoin: 'ETH',
      markets: {
        ETH: {
          coin: 'ETH',
          markPrice: 3400,
          midPrice: 3400,
          lastPrice: 3400,
          bestBid: 3399.5,
          bestAsk: 3400.5,
          prevDayPrice: 3350,
          change24hPct: 1.49,
          fundingRate: 0.00001,
          openInterestUsd: 500_000_000,
          volume24hUsd: 1_200_000_000,
          maxLeverage: 25,
          szDecimals: 4,
        },
      },
      orderBook: {
        coin: 'ETH',
        asks: [{ price: 3400.5, size: 12, total: 12, orders: 3 }],
        bids: [{ price: 3399.5, size: 15, total: 15, orders: 4 }],
        spread: 1,
        spreadPct: 0.029,
        midPrice: 3400,
        timestamp: Date.now(),
      },
      topQuote: {
        coin: 'ETH',
        bestBid: 3399.5,
        bestBidSize: 15,
        bestAsk: 3400.5,
        bestAskSize: 12,
        midPrice: 3400,
        spread: 1,
        spreadPct: 0.029,
        timestamp: Date.now(),
      },
      trades: [],
      candles: [],
      latestCandle: null,
    });
  });

  it('transfers tapped orderbook price into Trade tab Limit input on mobile', () => {
    render(<MobileWorkspace />);

    // Open Order Book tab
    fireEvent.click(screen.getByTestId('mobile-tab-book'));
    const bidRow = screen.getByTestId('orderbook-bid-row');
    fireEvent.click(bidRow);

    // Automatically switched to Trade tab with Limit input populated to 3399.5!
    const limitInput = screen.getByTestId('limit-price-input') as HTMLInputElement;
    expect(limitInput.value).toBe('3399.5');
  });

  it('jumps from sticky mobile Short button on Chart directly to Trade tab with Short pre-selected', () => {
    render(<MobileWorkspace />);

    expect(screen.getByTestId('mobile-quick-trade-bar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mobile-quick-short'));

    const submitBtn = screen.getByTestId('submit-order-btn');
    expect(submitBtn.textContent).toContain('Short ETH');
  });
});
