import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { OrderTicketPanel } from '../components/OrderTicketPanel';
import { usePaperStore } from '../engine/paperStore';
import { useMarketStore } from '../store/marketStore';

function setupDogeAsks(topAsk: number) {
  const now = Date.now();
  usePaperStore.getState().resetAccount('live');
  const quote = {
    coin: 'DOGE',
    bestBid: 0.19,
    bestBidSize: 100,
    bestAsk: topAsk,
    bestAskSize: 2,
    midPrice: (0.19 + topAsk) / 2,
    spread: topAsk - 0.19,
    spreadPct: 5,
    timestamp: now,
    receivedAt: now,
    bidReceivedAt: now,
    askReceivedAt: now,
    source: 'l2' as const,
  };
  useMarketStore.setState({
    feedMode: 'live',
    effectiveFeed: 'live',
    status: 'live',
    activeCoin: 'DOGE',
    markets: {
      DOGE: {
        coin: 'DOGE',
        markPrice: topAsk,
        midPrice: topAsk,
        lastPrice: topAsk,
        bestBid: 0.19,
        bestAsk: topAsk,
        prevDayPrice: 0.2,
        change24hPct: 0,
        fundingRate: 0,
        openInterestUsd: 10_000_000,
        volume24hUsd: 20_000_000,
        maxLeverage: 10,
        szDecimals: 0,
        singleTierMaxNotionalUsd: 3_000_000,
      },
    },
    orderBook: {
      coin: 'DOGE',
      bids: [{ price: 0.19, size: 100, total: 100, orders: 1 }],
      asks: [
        { price: topAsk, size: 2, total: 2, orders: 1 },
        { price: 0.20042, size: 3, total: 5, orders: 1 },
      ],
      spread: topAsk - 0.19,
      spreadPct: 5,
      midPrice: (0.19 + topAsk) / 2,
      timestamp: now,
    },
    topQuote: quote,
    quotesByCoin: { DOGE: quote },
  });
}

describe('OrderTicketPanel executable quote gating & low-cash 100% reduction (P1-05, P2-05)', () => {
  let quoteTime = 0;
  beforeEach(() => {
    quoteTime = Date.now();
    window.localStorage.clear();
    usePaperStore.getState().setLiveExecutionPaused(false);
    usePaperStore.getState().resetAccount('live');
    usePaperStore.getState().setActiveFeed('live');
  });

  it('blocks market buy when only REST mark exists and zero executable ask has been observed (P1-05)', () => {
    useMarketStore.setState({
      feedMode: 'live',
      effectiveFeed: 'live',
      status: 'live',
      activeCoin: 'BTC',
      markets: {
        BTC: {
          coin: 'BTC',
          markPrice: 110,
          midPrice: 110,
          lastPrice: 110,
          bestBid: 0,
          bestAsk: 0,
          prevDayPrice: 100,
          change24hPct: 10,
          fundingRate: 0.00001,
          openInterestUsd: 1_000_000,
          volume24hUsd: 5_000_000,
          maxLeverage: 40,
          szDecimals: 5,
          singleTierMaxNotionalUsd: 150_000_000,
        },
      },
      orderBook: null,
      topQuote: null,
      quotesByCoin: {},
    });

    render(<OrderTicketPanel />);
    const submitBtn = screen.getByTestId('submit-order-btn') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.textContent).toContain('Waiting for Ask Quote');
  });

  it('keeps withdrawn ask unavailable even when older L2 book has ask 100, and mirrors for withdrawn bid (P1-05)', () => {
    const withdrawnAskQuote = {
      coin: 'BTC',
      bestBid: 98,
      bestBidSize: 5,
      bestAsk: 0,
      bestAskSize: 0,
      midPrice: 98,
      spread: 0,
      spreadPct: 0,
      timestamp: quoteTime,
      receivedAt: Date.now(),
      bidReceivedAt: Date.now(),
      askReceivedAt: 0,
    };
    useMarketStore.setState({
      feedMode: 'live',
      effectiveFeed: 'live',
      status: 'live',
      activeCoin: 'BTC',
      markets: {
        BTC: {
          coin: 'BTC',
          markPrice: 99,
          midPrice: 99,
          lastPrice: 99,
          bestBid: 98,
          bestAsk: 0,
          prevDayPrice: 99,
          change24hPct: 0,
          fundingRate: 0.00001,
          openInterestUsd: 1_000_000,
          volume24hUsd: 5_000_000,
          maxLeverage: 40,
          szDecimals: 5,
          singleTierMaxNotionalUsd: 150_000_000,
        },
      },
      // Older full L2 snapshot at t=1000 still has ask 100 & bid 99
      orderBook: {
        coin: 'BTC',
        bids: [{ price: 99, size: 10, total: 10, orders: 2 }],
        asks: [{ price: 100, size: 10, total: 10, orders: 2 }],
        spread: 1,
        spreadPct: 1,
        midPrice: 99.5,
        timestamp: quoteTime - 1000,
      },
      topQuote: withdrawnAskQuote,
      quotesByCoin: { BTC: withdrawnAskQuote },
    });

    const { rerender } = render(<OrderTicketPanel />);

    // Market Long MUST be disabled (ask withdrawn!) — never buys at older L2 ask 100
    const buyBtn = screen.getByTestId('submit-order-btn') as HTMLButtonElement;
    expect(buyBtn.disabled).toBe(true);
    expect(buyBtn.textContent).toContain('Waiting for Ask Quote');

    // Market Short IS enabled against active bid 98
    fireEvent.click(screen.getByTestId('side-short-btn'));
    expect((screen.getByTestId('submit-order-btn') as HTMLButtonElement).disabled).toBe(false);

    // Mirror: newer BBO withdraws bid (bestBid = 0, bestAsk = 101)
    const withdrawnBidQuote = {
      coin: 'BTC',
      bestBid: 0,
      bestBidSize: 0,
      bestAsk: 101,
      bestAskSize: 5,
      midPrice: 101,
      spread: 0,
      spreadPct: 0,
      timestamp: quoteTime + 1000,
      receivedAt: Date.now(),
      bidReceivedAt: 0,
      askReceivedAt: Date.now(),
    };
    act(() => {
      useMarketStore.setState({
        topQuote: withdrawnBidQuote,
        quotesByCoin: { BTC: withdrawnBidQuote },
      });
    });
    rerender(<OrderTicketPanel />);

    // Market Short MUST now be disabled (bid withdrawn!) — never sells at older L2 bid 99
    const sellBtn = screen.getByTestId('submit-order-btn') as HTMLButtonElement;
    expect(sellBtn.disabled).toBe(true);
    expect(sellBtn.textContent).toContain('Waiting for Bid Quote');
  });

  it('flattens a near-full low-cash long via 100% USD crossing sell limit without reversing (P2-05)', () => {
    const quote = {
      coin: 'BTC',
      bestBid: 109.99,
      bestBidSize: 10_000,
      bestAsk: 110,
      bestAskSize: 10_000,
      midPrice: 109.995,
      spread: 0.01,
      spreadPct: 0.009,
      timestamp: quoteTime,
      receivedAt: Date.now(),
    };
    useMarketStore.setState({
      feedMode: 'live',
      effectiveFeed: 'live',
      status: 'live',
      activeCoin: 'BTC',
      markets: {
        BTC: {
          coin: 'BTC',
          markPrice: 110,
          midPrice: 109.995,
          lastPrice: 110,
          bestBid: 109.99,
          bestAsk: 110,
          prevDayPrice: 100,
          change24hPct: 10,
          fundingRate: 0.00001,
          openInterestUsd: 1_000_000,
          volume24hUsd: 5_000_000,
          maxLeverage: 40,
          szDecimals: 5,
          singleTierMaxNotionalUsd: 150_000_000,
        },
      },
      orderBook: {
        coin: 'BTC',
        bids: [{ price: 109.99, size: 10_000, total: 10_000, orders: 5 }],
        asks: [{ price: 110, size: 10_000, total: 10_000, orders: 5 }],
        spread: 0.01,
        spreadPct: 0.009,
        midPrice: 109.995,
        timestamp: quoteTime,
      },
      topQuote: quote,
      quotesByCoin: { BTC: quote },
    });

    // Open near-full 40x long leaving ~$0.01 free cash
    const open = usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'long',
      limitPrice: 110,
      sizeUsd: 392_926.9091, // 3,572.06281 coins @ 110
      leverage: 40,
      maxLeverage: 40,
      szDecimals: 5,
      singleTierMaxNotionalUsd: 150_000_000,
      builderFeeBps: 0,
      executableBid: 109.99,
      executableAsk: 110,
      executableAskSize: 10_000,
      quoteTimestamp: quoteTime,
      bookTimestamp: quoteTime,
    });
    expect(open.ok).toBe(true);
    expect(usePaperStore.getState().cashBalance).toBeLessThan(1);
    expect(usePaperStore.getState().positions.BTC?.side).toBe('long');

    render(<OrderTicketPanel />);

    // Select Short, Limit 99 (crossing away from bid 109.99), click 100% USD, submit
    fireEvent.click(screen.getByTestId('side-short-btn'));
    fireEvent.click(screen.getByTestId('ordertype-limit-btn'));
    fireEvent.change(screen.getByTestId('limit-price-input'), { target: { value: '99' } });
    fireEvent.click(screen.getByTestId('size-pct-100'));
    fireEvent.click(screen.getByTestId('submit-order-btn'));

    // Position MUST flatten completely to undefined — NEVER reverse into Short!
    expect(usePaperStore.getState().positions.BTC).toBeUndefined();
  });

  it('flattens a near-full low-cash short via 100% USD crossing buy limit without reversing (P2-05)', () => {
    const quote = {
      coin: 'BTC',
      bestBid: 109.9,
      bestBidSize: 10_000,
      bestAsk: 110,
      bestAskSize: 10_000,
      midPrice: 109.95,
      spread: 0.1,
      spreadPct: 0.09,
      timestamp: quoteTime,
      receivedAt: Date.now(),
    };
    useMarketStore.setState({
      feedMode: 'live',
      effectiveFeed: 'live',
      status: 'live',
      activeCoin: 'BTC',
      markets: {
        BTC: {
          coin: 'BTC',
          markPrice: 110,
          midPrice: 109.95,
          lastPrice: 110,
          bestBid: 109.9,
          bestAsk: 110,
          prevDayPrice: 100,
          change24hPct: 10,
          fundingRate: 0.00001,
          openInterestUsd: 1_000_000,
          volume24hUsd: 5_000_000,
          maxLeverage: 40,
          szDecimals: 5,
          singleTierMaxNotionalUsd: 150_000_000,
        },
      },
      orderBook: {
        coin: 'BTC',
        bids: [{ price: 109.9, size: 10_000, total: 10_000, orders: 5 }],
        asks: [{ price: 110, size: 10_000, total: 10_000, orders: 5 }],
        spread: 0.1,
        spreadPct: 0.09,
        midPrice: 109.95,
        timestamp: quoteTime,
      },
      topQuote: quote,
      quotesByCoin: { BTC: quote },
    });

    const open = usePaperStore.getState().placeLimitOrder({
      coin: 'BTC',
      side: 'short',
      limitPrice: 109.9,
      sizeUsd: 392_926.9,
      leverage: 40,
      maxLeverage: 40,
      szDecimals: 5,
      singleTierMaxNotionalUsd: 150_000_000,
      builderFeeBps: 0,
      executableBid: 109.9,
      executableAsk: 110,
      executableBidSize: 10_000,
      quoteTimestamp: quoteTime,
      bookTimestamp: quoteTime,
    });
    expect(open.ok).toBe(true);
    expect(usePaperStore.getState().cashBalance).toBeLessThan(1);
    expect(usePaperStore.getState().positions.BTC?.side).toBe('short');

    render(<OrderTicketPanel />);

    // Select Long, Limit 125 (crossing away from ask 110), click 100% USD, submit
    fireEvent.click(screen.getByTestId('side-long-btn'));
    fireEvent.click(screen.getByTestId('ordertype-limit-btn'));
    fireEvent.change(screen.getByTestId('limit-price-input'), { target: { value: '125' } });
    fireEvent.click(screen.getByTestId('size-pct-100'));
    fireEvent.click(screen.getByTestId('submit-order-btn'));

    // Position MUST flatten cleanly to undefined — NEVER reverse into Long!
    expect(usePaperStore.getState().positions.BTC).toBeUndefined();
  });

  it('rejects 74s-old DOGE exchange timestamp on both Market and crossing Limit, then executes on fresh quote (P1-08)', () => {
    const now = Date.now();
    const staleQuote = {
      coin: 'DOGE',
      bestBid: 0.14,
      bestBidSize: 100_000,
      bestAsk: 0.15,
      bestAskSize: 100_000,
      midPrice: 0.145,
      spread: 0.01,
      spreadPct: 6.89,
      timestamp: now - 74_000, // 74s old genuine ms epoch timestamp
      receivedAt: now,
      bidReceivedAt: now,
      askReceivedAt: now,
    };

    useMarketStore.setState({
      feedMode: 'live',
      effectiveFeed: 'live',
      status: 'live',
      activeCoin: 'DOGE',
      markets: {
        DOGE: {
          coin: 'DOGE',
          markPrice: 0.145,
          midPrice: 0.145,
          lastPrice: 0.145,
          bestBid: 0,
          bestAsk: 0,
          prevDayPrice: 0.14,
          change24hPct: 3.57,
          fundingRate: 0.00001,
          openInterestUsd: 100_000_000,
          volume24hUsd: 200_000_000,
          maxLeverage: 10,
          szDecimals: 0,
          singleTierMaxNotionalUsd: 3_000_000,
        },
      },
      orderBook: null,
      topQuote: staleQuote,
      quotesByCoin: { DOGE: staleQuote },
    });

    const { rerender } = render(<OrderTicketPanel />);

    // 1. Market buy MUST be disabled against 74s-old ask
    const submitBtn = screen.getByTestId('submit-order-btn') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.textContent).toContain('Waiting for Ask Quote');

    // Direct store-level Market submission with 74s-old timestamp MUST also fail with 0 fills
    const directMarket = usePaperStore.getState().placeMarketOrder({
      coin: 'DOGE',
      side: 'long',
      sizeUsd: 10,
      leverage: 5,
      maxLeverage: 10,
      szDecimals: 0,
      executionPrice: 0.15,
      builderFeeBps: 0,
      quoteTimestamp: now - 74_000,
      quoteReceivedAt: now,
    });
    expect(directMarket.ok).toBe(false);
    expect(usePaperStore.getState().positions.DOGE).toBeUndefined();

    // 2. Crossing $10 Limit buy @ 0.15 on 74s-old quote MUST produce zero immediate fills
    fireEvent.click(screen.getByTestId('ordertype-limit-btn'));
    fireEvent.change(screen.getByTestId('limit-price-input'), { target: { value: '0.15' } });
    fireEvent.change(screen.getByTestId('order-size-input'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('submit-order-btn'));
    expect(usePaperStore.getState().positions.DOGE).toBeUndefined();
    expect(usePaperStore.getState().tradeHistory).toHaveLength(0);

    // 3. Deliver genuinely fresh DOGE quote -> Market buy enables and fills 66 DOGE @ 0.15
    const freshQuote = {
      ...staleQuote,
      timestamp: Date.now(),
      receivedAt: Date.now(),
      bidReceivedAt: Date.now(),
      askReceivedAt: Date.now(),
    };
    act(() => {
      useMarketStore.setState({
        topQuote: freshQuote,
        quotesByCoin: { DOGE: freshQuote },
      });
    });
    rerender(<OrderTicketPanel />);

    fireEvent.click(screen.getByTestId('ordertype-market-btn'));
    fireEvent.change(screen.getByTestId('order-size-input'), { target: { value: '10' } });

    // Derived Quantity field MUST use executable floored lot count: 66 (never 67) (v0.2 UI P2-2)
    expect((screen.getByTestId('order-qty-input') as HTMLInputElement).value).toBe('66');

    fireEvent.click(screen.getByTestId('submit-order-btn'));
    expect(usePaperStore.getState().positions.DOGE?.sizeCoins).toBe(66);
    expect(usePaperStore.getState().positions.DOGE?.entryPrice).toBe(0.15);
  });

  it('snaps percentage slider to 5 labeled stops (step 25) and clears stale selection on edit or $ chip (v0.2 UI P2-3)', () => {
    const now = Date.now();
    const quote = {
      coin: 'BTC',
      bestBid: 100,
      bestBidSize: 1000,
      bestAsk: 100,
      bestAskSize: 1000,
      midPrice: 100,
      spread: 0,
      spreadPct: 0,
      timestamp: now,
      receivedAt: now,
      bidReceivedAt: now,
      askReceivedAt: now,
    };
    useMarketStore.setState({
      feedMode: 'live',
      effectiveFeed: 'live',
      status: 'live',
      activeCoin: 'BTC',
      markets: {
        BTC: {
          coin: 'BTC',
          markPrice: 100,
          midPrice: 100,
          lastPrice: 100,
          bestBid: 100,
          bestAsk: 100,
          prevDayPrice: 100,
          change24hPct: 0,
          fundingRate: 0,
          openInterestUsd: 1_000_000,
          volume24hUsd: 5_000_000,
          maxLeverage: 40,
          szDecimals: 4,
          singleTierMaxNotionalUsd: 150_000_000,
        },
      },
      orderBook: null,
      topQuote: quote,
      quotesByCoin: { BTC: quote },
    });

    render(<OrderTicketPanel />);

    const slider = screen.getByTestId('size-pct-slider') as HTMLInputElement;
    expect(slider.min).toBe('0');
    expect(slider.max).toBe('100');
    expect(slider.step).toBe('25');

    // Select 100% -> slider is 100 and 100% button is pressed
    const pct100Btn = screen.getByTestId('size-pct-100');
    fireEvent.click(pct100Btn);
    expect(slider.value).toBe('100');
    expect(pct100Btn.getAttribute('aria-pressed')).toBe('true');

    // Clicking $100 chip MUST clear stale 100% selection & slider
    fireEvent.click(screen.getByText('$100'));
    expect(slider.value).toBe('0');
    expect(pct100Btn.getAttribute('aria-pressed')).toBe('false');

    // Re-select 100%, then manually enter $37 -> MUST clear stale 100% selection & slider
    fireEvent.click(pct100Btn);
    expect(slider.value).toBe('100');
    fireEvent.change(screen.getByTestId('order-size-input'), { target: { value: '37' } });
    expect(slider.value).toBe('0');
    expect(pct100Btn.getAttribute('aria-pressed')).toBe('false');

    // Re-select 100%, then manually edit Quantity -> MUST clear stale 100% selection & slider
    fireEvent.click(pct100Btn);
    expect(slider.value).toBe('100');
    fireEvent.change(screen.getByTestId('order-qty-input'), { target: { value: '2' } });
    expect(slider.value).toBe('0');
    expect(pct100Btn.getAttribute('aria-pressed')).toBe('false');

    // 10% shortcut button remains functional
    const pct10Btn = screen.getByTestId('size-pct-10');
    fireEvent.click(pct10Btn);
    expect(pct10Btn.getAttribute('aria-pressed')).toBe('true');
  });

  it('checks multi-level Market brackets against the weighted entry and executes a valid bracket', () => {
    setupDogeAsks(0.19937);
    render(<OrderTicketPanel />);
    fireEvent.change(screen.getByTestId('order-size-input'), { target: { value: '1.01' } });
    fireEvent.click(screen.getByTestId('toggle-tpsl-btn'));
    const submit = screen.getByTestId('submit-order-btn') as HTMLButtonElement;
    // The top ask is 0.19937, but buying the five available lots costs 0.20000 per lot.
    fireEvent.change(screen.getByTestId('tp-price-input'), { target: { value: '0.1998' } });
    expect(submit.disabled).toBe(true);
    expect(screen.getByTestId('bracket-validation-error').textContent).toContain('above entry price');
    fireEvent.change(screen.getByTestId('tp-price-input'), { target: { value: '0.2' } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('tp-price-input'), { target: { value: '0.201' } });
    fireEvent.change(screen.getByTestId('sl-price-input'), { target: { value: '0.1998' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    const position = usePaperStore.getState().positions.DOGE;
    expect(position).toMatchObject({ sizeCoins: 5, tpPrice: 0.201, slPrice: 0.1998 });
    expect(position?.entryPrice).toBeCloseTo(0.2, 12);
  });

  it('enables and fills two-ask Market buys at $1.00000 and $1.00002 while disabling $0.99998 (P2)', () => {
    // 1. 0.19936 -> 2*0.19936 + 3*0.20042 = $0.99998 -> submit button DISABLED
    setupDogeAsks(0.19936);
    const { rerender } = render(<OrderTicketPanel />);
    fireEvent.change(screen.getByTestId('order-size-input'), { target: { value: '1.01' } });
    expect((screen.getByTestId('submit-order-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(usePaperStore.getState().positions.DOGE).toBeUndefined();

    // 2. 0.19937 -> 2*0.19937 + 3*0.20042 = $1.00000 -> submit ENABLED and fills 5 DOGE!
    act(() => setupDogeAsks(0.19937));
    rerender(<OrderTicketPanel />);
    const btnExact = screen.getByTestId('submit-order-btn') as HTMLButtonElement;
    expect(btnExact.disabled).toBe(false);
    fireEvent.click(btnExact);
    // Both asks are consumed at this timestamp; a second buy has no executable depth.
    expect(btnExact.disabled).toBe(true);
    expect(usePaperStore.getState().positions.DOGE?.sizeCoins).toBe(5);
    expect(usePaperStore.getState().tradeHistory.reduce((a, f) => a + f.feeUsd, 0)).toBeCloseTo(
      0.00045,
      9,
    );

    // 3. 0.19938 -> 2*0.19938 + 3*0.20042 = $1.00002 -> submit ENABLED and fills 5 DOGE!
    act(() => setupDogeAsks(0.19938));
    rerender(<OrderTicketPanel />);
    const btnAbove = screen.getByTestId('submit-order-btn') as HTMLButtonElement;
    expect(btnAbove.disabled).toBe(false);
    fireEvent.click(btnAbove);
    expect(usePaperStore.getState().positions.DOGE?.sizeCoins).toBe(5);
    expect(usePaperStore.getState().tradeHistory.reduce((a, f) => a + f.feeUsd, 0)).toBeCloseTo(
      0.000450009,
      9,
    );
  });
});
