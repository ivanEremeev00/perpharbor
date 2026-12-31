# PerpHarbor — White-Label Perp DEX & Hyperliquid Trading Terminal

[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)

A clean-room, production-grade, MIT-licensed starter kit for launching branded **Hyperliquid** and perpetual DEX trading frontends. Zero paid charting licenses, zero custodial backend required, live WebSocket market data out of the box, and instant white-label re-branding.

## Highlights

- **Permissive Runtime OSS Stack:** All bundled browser runtime dependencies (`react`, `react-dom`, `scheduler`, `zustand`, `lightweight-charts`, `fancy-canvas`, `dockview`, `dockview-core`, `dockview-react`, `lucide-react`) are licensed under **MIT, Apache-2.0, or ISC**. Third-party copyright, license, and TradingView attribution notices are shipped in [`public/THIRD_PARTY_NOTICES.txt`](public/THIRD_PARTY_NOTICES.txt) (emitted to `dist/THIRD_PARTY_NOTICES.txt` and linked in the UI).
  - *Build-time dev tooling note:* Development/build-only packages in `devDependencies` (Vite, Tailwind CSS v4 / Lightning CSS, Vitest toolchain) include build-only transitive packages under MPL-2.0 (`lightningcss`) and BlueOak-1.0.0 (`graceful-fs`, `lru-cache`). They execute only at build/test time and are not redistributed in the built browser bundle.
- **Single-File White-Label Config (`src/config/brand.config.ts`):** Brand name, monogram, theme preset, accent color, curated markets, and optional Hyperliquid Builder Code settings live in one file. Ships with neutral defaults (`builderAddress: ""`, `builderFeeBps: 0`); hosted demos can opt in via `VITE_BUILDER_ADDRESS` and `VITE_BUILDER_FEE_BPS` (capped at Hyperliquid's `10 bps` perp builder limit).
- **Live `Try Your Brand` Panel:** Let prospective buyers or stakeholders test their own exchange name, switch between 4 institutional themes (**Obsidian Amber**, **Hyper Emerald**, **Editorial Light**, **Cobalt Pro**), tune accent colors & Builder Fee bps (`0–10 bps`) live, and copy a valid, compiler-checked `brand.config.ts` snippet in 1 click.
- **Pluggable Exchange Feed Adapter (`src/adapters/`):**
  - `HyperliquidPublicAdapter` connects directly from the browser to Hyperliquid mainnet REST (`metaAndAssetCtxs`, `candleSnapshot`) and WebSocket (`allMids`, `l2Book`, `bbo`, `trades`, `candle`, `activeAssetCtx`) with session/symbol/interval-scoped cancellation, bounded request timeouts, idempotent reconnect backoff, authoritative L2 depth (separate BBO top quote), and reconnect candle backfill.
  - `SimulatedFeedAdapter` powers offline/demo mode with 120ms orderbook depth ticks, live trade tape, and multi-timeframe OHLCV candles.
- **Isolated Paper Execution Engine (`src/engine/`):**
  - Separate persisted `$10,000` paper accounts per feed source (`Live HL` vs `Demo`) — switching feeds or experiencing a live outage never liquidates or settles Live paper positions at Demo prices.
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

## License & Notices

MIT — see [LICENSE](LICENSE) and [public/THIRD_PARTY_NOTICES.txt](public/THIRD_PARTY_NOTICES.txt).
