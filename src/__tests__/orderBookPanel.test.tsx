import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { OrderBookPanel } from '../components/OrderBookPanel';
import { useMarketStore } from '../store/marketStore';

describe('OrderBookPanel cumulative per-level USD notional (v0.2 UI P2-1)', () => {
  beforeEach(() => {
    useMarketStore.setState({
      feedMode: 'demo',
      effectiveFeed: 'demo',
      status: 'demo',
      activeCoin: 'SOL',
      markets: {
        SOL: {
          coin: 'SOL',
          markPrice: 99.5,
          midPrice: 99.5,
          lastPrice: 99.5,
          bestBid: 99,
          bestAsk: 100,
          prevDayPrice: 99,
          change24hPct: 0.5,
          fundingRate: 0,
          openInterestUsd: 1_000_000,
          volume24hUsd: 2_000_000,
          maxLeverage: 20,
          szDecimals: 2,
        },
      },
      orderBook: {
        coin: 'SOL',
        // Asks best-first: 2 @ 100 ($200) + 3 @ 110 ($330) => cumulative USD = $530 (NOT $550)
        asks: [
          { price: 100, size: 2, total: 2, orders: 1 },
          { price: 110, size: 3, total: 5, orders: 1 },
        ],
        // Bids best-first: 2 @ 99 ($198) + 3 @ 98 ($294) => cumulative USD = $492 (NOT $490)
        bids: [
          { price: 99, size: 2, total: 2, orders: 1 },
          { price: 98, size: 3, total: 5, orders: 1 },
        ],
        spread: 1,
        spreadPct: 1.005,
        midPrice: 99.5,
        timestamp: Date.now(),
      },
      topQuote: {
        coin: 'SOL',
        bestBid: 99,
        bestBidSize: 2,
        bestAsk: 100,
        bestAskSize: 2,
        midPrice: 99.5,
        spread: 1,
        spreadPct: 1.005,
        timestamp: Date.now(),
      },
      trades: [],
    });
  });

  it('sums per-level USD notional ($530 asks, $492 bids) in regular and compact K modes', () => {
    render(<OrderBookPanel />);

    // Enable USD notional toggle ($)
    fireEvent.click(screen.getByTitle('Toggle USD notional vs Base coin size'));

    const askRows = screen.getAllByTestId('orderbook-ask-row');
    // Outer ask row (110, index 0 because asks render highest-to-lowest)
    expect(askRows[0]?.textContent).toContain('$330');
    expect(askRows[0]?.textContent).toContain('$530');
    expect(askRows[0]?.textContent).not.toContain('$550');

    const bidRows = screen.getAllByTestId('orderbook-bid-row');
    // Second bid row (98, index 1)
    expect(bidRows[1]?.textContent).toContain('$294');
    expect(bidRows[1]?.textContent).toContain('$492');
    expect(bidRows[1]?.textContent).not.toContain('$490');

    // Toggle compact K notation too -> must remain $530 and $492
    fireEvent.click(screen.getByTitle('Toggle compact K/M notation'));
    expect(screen.getAllByTestId('orderbook-ask-row')[0]?.textContent).toContain('$530');
    expect(screen.getAllByTestId('orderbook-bid-row')[1]?.textContent).toContain('$492');
  });
});
