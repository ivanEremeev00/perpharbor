# PerpHarbor — White-Label Perp DEX & Hyperliquid Trading Terminal

[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)

A clean-room, production-grade, MIT-licensed starter kit for launching branded **Hyperliquid** and perpetual DEX trading frontends. Zero paid charting licenses, zero custodial backend required, live WebSocket market data out of the box, and instant white-label re-branding.

## Highlights

- **100% Permissive OSS Stack:** Vite + React 19 + TypeScript (`strict: true`) + Tailwind CSS v4 + Zustand + [`lightweight-charts`](https://github.com/tradingview/lightweight-charts) (Apache-2.0) + [`dockview`](https://github.com/mathuo/dockview) (MIT) + `lucide-react` (ISC).
- **Single-File White-Label Config (`src/config/brand.config.ts`):** Brand name, monogram, theme preset, accent color, Hyperliquid Builder Code address & fee bps, curated markets, and external CTAs live in one file.
- **Live `Try Your Brand` Panel:** Let prospective buyers or stakeholders test their own exchange name, switch between 4 institutional themes (**Obsidian Amber**, **Hyper Emerald**, **Editorial Light**, **Cobalt Pro**), tune accent colors & Builder Fee bps live, and copy a ready `brand.config.ts` snippet in 1 click.
- **Pluggable Exchange Feed Adapter (`src/adapters/`):**
  - `HyperliquidPublicAdapter` connects directly from the browser to Hyperliquid mainnet REST (`metaAndAssetCtxs`, `candleSnapshot`) and WebSocket (`l2Book`, `trades`, `allMids`, `candle`) with clean resubscription, exponential backoff, and automatic fallback.
  - `SimulatedFeedAdapter` powers offline/demo mode with 120ms orderbook depth ticks, live trade tape, and multi-timeframe OHLCV candles.
- **Full Institutional Trade Screen:**
  - Desktop (`>= 900px`): Draggable/resizable `dockview` 4-panel workspace persisted to `localStorage` (Chart, Order Book & Trades, Order Ticket, Positions / Open Orders / Trade History) with 1-click Reset Layout.
  - Mobile (`< 900px`): Zero-overflow tabbed layout (`Chart`, `Order Book`, `Trade`, `Positions`).
  - Zero-wallet **Paper Execution Engine** ($10,000 persisted starting equity, Market & Limit orders, click-book-to-fill Limit price, live ticking uPnL/ROE%, chart horizontal Entry / Est. Liq / TP / SL lines, automatic limit fills & TP/SL triggers, Close & Reverse).

## Quick Start

```bash
npm install
npm run dev
```

### Verification & Production Build

```bash
npm run typecheck   # tsc --noEmit (strict mode)
npm test            # Vitest unit test suite
npm run build       # Production bundle in dist/
npm run preview     # Serve dist/ locally
```

## White-Label Customization

Edit [`src/config/brand.config.ts`](src/config/brand.config.ts):

```ts
export const brandConfig: BrandConfig = {
  brandName: 'YourDex',
  tagline: 'Institutional Perpetual Futures Terminal',
  logoAccent: 'YD',
  defaultTheme: 'obsidian', // 'obsidian' | 'emerald' | 'editorial' | 'cobalt'
  accentColor: '#f59e0b',
  builderAddress: '0x...',
  builderFeeBps: 3, // 0.03%
  defaultMarkets: ['BTC', 'ETH', 'SOL', 'HYPE', 'ARB', 'SUI', 'DOGE', 'XRP'],
  ctaLabel: 'White-Label',
  ctaUrl: 'https://tgharbor.fyi/services/hyperliquid-trading-bots/',
  githubUrl: 'https://github.com/ivanEremeev00/perpharbor',
};
```

## Swapping Exchange Adapters

Implement the `MarketFeedAdapter` interface in [`src/adapters/types.ts`](src/adapters/types.ts):

```ts
export interface MarketFeedAdapter {
  readonly id: string;
  readonly label: string;
  connect(coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void;
  subscribeMarket(coin: string, timeframe: Timeframe): void;
  disconnect(): void;
}
```

## Architecture

```text
src/
├── config/
│   ├── brand.config.ts      # Single-file white-label configuration + snippet export
│   └── themes.ts            # 4 curated institutional themes (3 dark + warm editorial light)
├── adapters/
│   ├── types.ts             # Pluggable MarketFeedAdapter interface & domain types
│   ├── hyperliquid.ts       # Hyperliquid public REST + WS adapter & parsers
│   ├── simulated.ts         # Deterministic-feel live perpetual futures simulator
│   └── index.ts             # Resilient feed controller with automatic fallback
├── engine/
│   ├── perpMath.ts          # Pure perpetual margin, liquidation, PnL, ROE%, fee math
│   └── paperStore.ts        # Persisted paper execution store (market/limit/TP/SL/reverse)
├── store/
│   ├── brandStore.ts        # Live white-label state + CSS custom property bridge
│   └── marketStore.ts       # Live ticker, L2 book, trades, candles & tick dispatch
└── components/
    ├── Header.tsx           # Compact 48px bar: brand, coin picker, live stats, feed toggle, Try Your Brand
    ├── CoinSelector.tsx     # Searchable perpetual market picker
    ├── BrandDrawer.tsx      # Real-time white-label customizer + 1-click config copy
    ├── DesktopWorkspace.tsx # Persisted Dockview 4-panel workspace
    ├── MobileWorkspace.tsx  # Responsive <900px zero-overflow layout
    ├── ChartPanel.tsx       # lightweight-charts candlesticks + volume + live Entry/Liq/TP/SL lines
    ├── OrderBookPanel.tsx   # L2 orderbook with depth bars + click-to-limit + live trade tape
    ├── OrderTicketPanel.tsx # Paper execution ticket with live margin/liq/builder-fee preview
    └── BottomDockPanel.tsx  # Ticking Positions, Open Orders, Trade History
```

## License

MIT — see [LICENSE](LICENSE).
