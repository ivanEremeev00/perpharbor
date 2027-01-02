import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const scenario = process.argv[2] ?? 'live';
const origin = process.env.TERMINAL_URL ?? 'http://127.0.0.1:4173';
assert.ok(['live', 'switch'].includes(scenario), 'Choose live or switch');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(25_000);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const ui = (id) => page.getByTestId(id);
const observed = new Set();
page.on('websocket', (socket) => {
  socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string') return;
    const frame = JSON.parse(payload);
    observed.add(new URL(socket.url()).hostname + '/' + (frame.type ?? frame.channel));
  });
});
async function ready() {
  await ui('orderbook-bid-row').first().waitFor();
  await ui('orderbook-ask-row').first().waitFor();
  await ui('chart-ohlcv-overlay').waitFor();
  await ui('ordertype-market-btn').click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="submit-order-btn"]')?.disabled === false,
  );
}
async function selectMarket(coin) {
  await ui('coin-selector-trigger').click();
  await ui('coin-option-' + coin).click();
  await ready();
}
async function count(tab, expected) {
  await page.waitForFunction(([tab, expected]) => {
    const badge = document.querySelector('[data-testid="dock-tab-' + tab + '"] span:last-child');
    return badge && Number(badge.textContent) === expected;
  }, [tab, expected]);
  assert.match((await ui('dock-tab-' + tab).innerText()).trim(), new RegExp('\\b' + expected + '$'));
}
async function openPaper(side, usd) {
  await ui('ordertype-market-btn').click();
  await ui('side-' + side + '-btn').click();
  await ui('order-size-input').fill(String(usd));
  await ui('submit-order-btn').click();
  await ui('chart-position-pill').waitFor();
  assert.match(await ui('chart-position-pill').innerText(), new RegExp(side, 'i'));
}
try {
  if (scenario === 'live') {
    // Capture the real client socket so the scenario can interrupt just this tab.
    await page.addInitScript(() => {
      const NativeSocket = window.WebSocket;
      window.WebSocket = class extends NativeSocket {
        constructor(url, ...args) {
          super(url, ...args);
          if (new URL(url).hostname === 'mainnet.zklighter.elliot.ai') window.lighterPublicSocket = this;
        }
      };
    });
  }
  await page.goto(origin);
  await ready();
  if (scenario === 'live') {
    assert.ok(observed.has('api.hyperliquid.xyz/l2Book'));
    const history = page.waitForResponse(
      (r) => r.url().includes('mainnet.zklighter.elliot.ai/api/v1/candles?') && r.ok(),
    );
    await ui('venue-selector').selectOption('lighter');
    const bars = (await (await history).json()).c;
    assert.ok(bars.length > 100 && bars.every((b) => b.c > 0));
    await ready();
    assert.match(await ui('header-mark-price').innerText(), /\$[\d,]+\.\d/);
    await ui('orderbook-panel').getByRole('button', { name: 'Trades', exact: true }).click();
    await ui('orderbook-panel')
      .getByText(/^\d\d:\d\d:\d\d$/)
      .first()
      .waitFor();
    await ui('orderbook-panel').getByRole('button', { name: 'Book', exact: true }).click();
    const backfill = page.waitForResponse(
      (r) => r.url().includes('mainnet.zklighter.elliot.ai/api/v1/candles?') && r.ok(),
    );
    await page.evaluate(() => window.lighterPublicSocket.close(1000));
    await ui('feed-outage-banner').waitFor();
    assert.equal(await ui('submit-order-btn').isDisabled(), true);
    assert.equal(await ui('orderbook-ask-row').count(), 0);
    assert.ok((await (await backfill).json()).c.length > 100);
    await ready();
    await ui('tf-btn-1m').click();
    await ui('chart-ohlcv-overlay').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await ui('mobile-tab-book').click();
    await ui('orderbook-ask-row').first().waitFor();
    assert.equal(await ui('venue-selector').inputValue(), 'lighter');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    for (const kind of [
      'subscribed/order_book',
      'update/order_book',
      'subscribed/trade',
      'subscribed/market_stats',
      'subscribed/candle',
    ]) {
      assert.ok(observed.has('mainnet.zklighter.elliot.ai/' + kind), kind);
    }
    console.log(
      `Public mainnets, Lighter REST history (${bars.length} bars), WS depth, trades, mark, candles, interrupted connection, fresh snapshot/backfill and mobile book passed.`,
    );
  } else {
    await ui('try-your-brand-btn').click();
    await ui('brand-name-input').fill('Harbor Test');
    await ui('theme-preset-emerald').click();
    await ui('brand-drawer-close').click();
    await ui('layout-menu-trigger').click();
    await ui('layout-preset-left-ticket').click();
    await ready();
    await openPaper('short', 250);
    await ui('venue-selector').selectOption('lighter');
    await ready();
    await count('positions', 0);
    await count('history', 0);
    await openPaper('long', 500);
    await ui('ordertype-limit-btn').click();
    const mark = Number((await ui('header-mark-price').innerText()).replace(/[$,]/g, ''));
    await ui('limit-price-input').fill(String(Math.floor(mark * 0.6) + 0.1));
    await ui('submit-order-btn').click();
    await count('orders', 1);
    const lighterLedger = await page.evaluate(
      () =>
        Object.entries(localStorage).find(
          ([key]) => key.startsWith('perpharbor.paper.v3.lighter.') && !key.endsWith('.demo'),
        )?.[1],
    );
    assert.ok(lighterLedger);
    await selectMarket('ETH');
    for (const tab of ['positions', 'orders', 'history']) await count(tab, 0);
    assert.match(await ui('paper-total-equity').innerText(), /10,000\.00/);
    await ui('feed-toggle-demo').click();
    assert.equal(
      await ui('paper-account-source')
        .innerText()
        .then((s) => s.toLowerCase()),
      'demo paper',
    );
    await ui('feed-toggle-live').click();
    await ready();
    await selectMarket('BTC');
    await count('positions', 1);
    await count('orders', 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await ui('venue-selector').selectOption('hyperliquid');
    await ui('mobile-tab-positions').click();
    await count('positions', 1);
    await count('orders', 0);
    await ui('venue-selector').selectOption('lighter');
    await page.reload();
    assert.equal(await ui('venue-selector').inputValue(), 'lighter');
    await ui('mobile-tab-book').click();
    await ui('orderbook-ask-row').first().waitFor();
    await ui('mobile-tab-positions').click();
    await count('positions', 1);
    await count('orders', 1);
    const restored = await page.evaluate(() => JSON.parse(localStorage.getItem('perpharbor.paper.v3.lighter.1')));
    const previous = JSON.parse(lighterLedger);
    // Risk checks can advance this watermark on a fresh public mark after reselection.
    assert.ok((restored.accounts.live.positions.BTC.lastMarkAt ?? 0) >= (previous.accounts.live.positions.BTC.lastMarkAt ?? 0));
    delete restored.accounts.live.positions.BTC.lastMarkAt;
    delete previous.accounts.live.positions.BTC.lastMarkAt;
    assert.deepEqual(restored, previous);
    await page.setViewportSize({ width: 1440, height: 1000 });
    assert.equal(await ui('brand-name-display').innerText(), 'Harbor Test');
    await ui('layout-menu-trigger').click();
    assert.equal(await ui('layout-preset-left-ticket').getAttribute('aria-pressed'), 'true');
    assert.equal(
      await page.evaluate(() => JSON.parse(localStorage.getItem('perpharbor.brand.v1')).themeId),
      'emerald',
    );
    console.log(
      'Local Paper BTC long/short, resting limit, ETH balance, demo, mobile switch/reload, brand, theme and dock preset passed.',
    );
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
