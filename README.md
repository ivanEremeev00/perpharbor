# PerpHarbor — White-Label Perp DEX & Hyperliquid Trading Terminal

[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)

A clean-room, production-grade, MIT-licensed starter kit for launching branded **Hyperliquid** and perpetual DEX trading frontends. Zero paid charting licenses, zero custodial backend required, live WebSocket market data out of the box, and instant white-label re-branding.

Select **Hyperliquid** or **Lighter** in the terminal header. **Live** reads the selected mainnet from the browser. **Demo** starts a local synthetic feed. All orders and balances belong to the local Paper simulator.

## Highlights

- **Permissive Runtime OSS Stack:** All bundled browser runtime dependencies (`react`, `react-dom`, `scheduler`, `zustand`, `lightweight-charts`, `fancy-canvas`, `dockview`, `dockview-core`, `dockview-react`, `lucide-react`) are licensed under **MIT, Apache-2.0, or ISC**. Third-party copyright, license, and TradingView attribution notices are shipped in [`public/THIRD_PARTY_NOTICES.txt`](public/THIRD_PARTY_NOTICES.txt) (emitted to `dist/THIRD_PARTY_NOTICES.txt` and linked in the UI).
  - *Build-time dev tooling note:* Development/build-only packages in `devDependencies` (Vite, Tailwind CSS v4 / Lightning CSS, Vitest toolchain) include build-only transitive packages under MPL-2.0 (`lightningcss`) and BlueOak-1.0.0 (`graceful-fs`, `lru-cache`). They execute only at build/test time and are not redistributed in the built browser bundle.
- **Single-File White-Label Config (`src/config/brand.config.ts`):** Brand name, monogram, theme preset, accent color, curated markets, and optional Hyperliquid Builder Code settings live in one file. Ships with neutral defaults (`builderAddress: ""`, `builderFeeBps: 0`); hosted demos can opt in via `VITE_BUILDER_ADDRESS` and `VITE_BUILDER_FEE_BPS` (capped at Hyperliquid's `10 bps` perp builder limit).
- **Live `Try Your Brand` Panel:** Let prospective buyers or stakeholders test their own exchange name, switch between 4 institutional themes (**Obsidian Amber**, **Hyper Emerald**, **Editorial Light**, **Cobalt Pro**), tune accent colors & Builder Fee bps (`0–10 bps`) live, and copy a valid, compiler-checked `brand.config.ts` snippet in 1 click.
- **Pluggable Exchange Feed Adapter (`src/adapters/`):**
  - `HyperliquidPublicAdapter` connects directly from the browser to Hyperliquid mainnet REST (`metaAndAssetCtxs`, `candleSnapshot`) and WebSocket (`allMids`, `l2Book`, `bbo`, `trades`, `candle`, `activeAssetCtx`) with session/symbol/interval-scoped cancellation, bounded request timeouts, idempotent reconnect backoff, authoritative L2 depth (separate BBO top quote), and reconnect candle backfill.
  - `LighterPublicAdapter` discovers active linear perpetuals with `orderBookDetails`, loads up to 480 historical trade candles, and subscribes to `order_book`, `trade`, `market_stats` and `candle` for the native market ID. The adapter verifies the nonce chain, removes zero-size levels and requests a new snapshot on gaps. The chart merges REST history with streaming OHLCV, including the two bars sent at rollover. [Lighter WebSocket reference](https://docs.lighter.xyz/api/websocket) · [Candles](https://docs.lighter.xyz/api/candlesticks/candles)
  - Lighter prices use the market tick, sizes use base lots, volume and open interest use the published quote-value fields. The header displays estimated hourly funding. Its desktop tooltip includes the most recent settled hourly rate when available. [Market details](https://docs.lighter.xyz/api/orders/orderbookdetails) · [Funding](https://docs.lighter.xyz/trading/funding)
  - `SimulatedFeedAdapter` powers offline/demo mode with 120ms orderbook depth ticks, live trade tape, and multi-timeframe OHLCV candles.
- **Isolated Paper Execution Engine (`src/engine/`):**
  - New Paper accounts start with $10,000 per venue, market and feed mode. Choosing a different market switches the ledger along with its balance, positions, resting orders, fills and consumed depth. The selected market advances while the terminal is open with fresh depth. A disconnect, broken sequence or book older than 30 seconds pauses fills until a valid book arrives. Demo is selected explicitly.
  - Existing Hyperliquid v2 accounts are imported on first access. The original and a byte-for-byte backup remain in browser storage. Positions, reservations, fills and consumed quotes follow their symbols. Because v2 recorded a single free-cash balance, it is divided equally among the markets represented in that ledger. A ledger with no market records assigns its balance to BTC. Layout and branding use their existing storage keys.
  - The market selector includes archived Paper accounts. You can inspect balances, positions and fills, and cancel resting orders to release their reserve. Archived markets have no executable prices. Active markets pause in tabs where they are unselected.
  - Account writes use an origin-wide Web Lock per persisted ledger in a secure browser context. Confirmed fills are persisted before they appear. A storage error blocks the change. Close and risk exits sweep available displayed depth and retain any residual position. Reverse requires depth for both legs.
  - Lighter Paper applies the public base/quote minima to maker orders. The simulator has a $1 minimum for opening orders. It uses the exchange maximum order value, lot, tick, leverage, maintenance margin and published maker/taker fees. Funding is informational. Paper estimates isolated settlement and does not model queue priority at the venue or credit/debit funding.
  - Hyperliquid single-tier isolated liquidation math (`mmr = 1 / (2 * maxLeverage)` with side-specific denominator), Hyperliquid Tier-0 fee schedule (`4.5 bps` taker / `1.5 bps` maker + optional `0–10 bps` builder fee), strict side/entry TP/SL bracket validation with gap-through fill pricing, marketable-limit immediate taker execution, FIFO price-time priority for resting limits with snapshotted fee terms, atomic preflighted Reverse, and unified isolated close settlement.
- **Full Institutional Trade Screen:**
  - Desktop (`>= 900px`): Drag a panel tab or its header to dock it. Chart stays visible. The **Layout** menu switches between Standard, Left Ticket, and Focus Chart, locks the workspace, or resets the selected preset. The layout is saved locally.
  - Mobile (`< 900px`): Zero-overflow tabbed layout (`Chart`, `Order Book`, `Trade`, `Positions`) with cross-tab click-to-limit handoff.

## Quick Start

```bash
npm install
npm run dev
```

### Verification & Production Build

```bash
npm run typecheck   # tsc --noEmit (strict mode)
npm test            # Vitest unit & regression test suite
npm run build       # Production bundle + dist/THIRD_PARTY_NOTICES.txt
npm run preview     # Serve dist/ locally
```

### Browser verification

With the production preview running, point `CHROMIUM_PATH` at a Chromium executable or install the matching browser with `npx playwright-core install chromium`. The two independent scenarios run in fresh browser profiles and require public mainnet access.

```bash
npm run test:browser -- live
npm run test:browser -- switch
```

Run `node scripts/paper-browser.mjs` against the same preview for deterministic concurrent-tab, archive, storage failure, and mobile checks. The script intercepts public market traffic locally.

Set `TERMINAL_URL` if the preview uses another address. The default is `http://127.0.0.1:4173`.

## White-Label Customization

Edit [`src/config/brand.config.ts`](src/config/brand.config.ts) (or set `VITE_BUILDER_ADDRESS` and `VITE_BUILDER_FEE_BPS` for hosted deployments):

```ts
export const brandConfig: BrandConfig = {
  brandName: "YourDex",
  tagline: "Institutional Perpetual Futures Terminal",
  logoAccent: "YD",
  defaultTheme: "obsidian", // "obsidian" | "emerald" | "editorial" | "cobalt"
  accentColor: "#f59e0b",
  builderAddress: "",       // optional 0x... Hyperliquid builder address
  builderFeeBps: 0,         // 0..10 bps (0.00%..0.10%)
  defaultMarkets: ["BTC", "ETH", "SOL", "HYPE", "ARB", "SUI", "DOGE", "XRP"],
  ctaLabel: "White-Label",
  ctaUrl: "https://tgharbor.fyi/services/white-label-perp-dex-terminal/",
  githubUrl: "https://github.com/ivanEremeev00/perpharbor",
};
```

## Swapping Exchange Adapters

Register a venue label in `VENUES`, add its factory to `MarketFeedController`, and implement the `MarketFeedAdapter` interface in [`src/adapters/types.ts`](src/adapters/types.ts):

```ts
export interface MarketFeedAdapter {
  readonly id: string;
  readonly label: string;
  connect(coin: string, timeframe: Timeframe, callbacks: FeedCallbacks): void;
  subscribeMarket(coin: string, timeframe: Timeframe): void;
  disconnect(): void;
}
```

## License & Notices

MIT — see [LICENSE](LICENSE) and [public/THIRD_PARTY_NOTICES.txt](public/THIRD_PARTY_NOTICES.txt).
