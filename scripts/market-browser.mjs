import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const scenario = process.argv[2] ?? 'live';
const origin = process.env.TERMINAL_URL ?? 'http://127.0.0.1:4173';
assert.ok(['live', 'switch', 'switch-paced'].includes(scenario), 'Choose live, switch or switch-paced');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(25_000);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const ui = (id) => page.getByTestId(id);
const observed = new Set();
const timeline = [];
const streams = [];
const start = Date.now();
let step = 'initial market';
function record(event, details = {}) {
  timeline.push({ ms: Date.now() - start, step, event, ...details });
  if (timeline.length > 200) timeline.shift();
}
await page.exposeFunction('reportPublicFeedStatus', state => record('terminal status', state));
await page.addInitScript(() => {
  let previous, scheduled = false;
  function sample() {
    scheduled = false;
    const field = id => document.querySelector('[data-testid="' + id + '"]');
    const state = { venue: field('venue-selector')?.value, market: field('coin-selector-trigger')?.textContent,
      outage: field('feed-outage-banner')?.textContent, candleError: field('chart-panel')?.querySelector('[role="status"]')?.textContent };
    const signature = JSON.stringify(state);
    if (signature !== previous) {
      previous = signature;
      void window.reportPublicFeedStatus(state);
    }
  }
  new MutationObserver(() => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(sample);
    }
  }).observe(document, { childList: true, subtree: true, characterData: true });
});
const requests = new WeakMap();
page.on('request', req => {
  if (!['api.hyperliquid.xyz', 'mainnet.zklighter.elliot.ai'].includes(new URL(req.url()).hostname)) return;
  const url = new URL(req.url());
  const name = url.pathname === '/info' ? String(req.postDataJSON()?.type) :
    url.pathname + (url.searchParams.has('market_id') ? '/' + url.searchParams.get('market_id') : '');
  requests.set(req, { name, at: Date.now() });
  record('request', { name });
});
page.on('response', res => {
  const request = requests.get(res.request());
  if (request) record('response', { name: request.name, status: res.status(), retryAfter: res.headers()['retry-after'], duration: Date.now() - request.at });
});
page.on('requestfailed', req => {
  if (requests.has(req)) record('request failed', { name: requests.get(req).name, error: req.failure()?.errorText });
});
page.on('websocket', socket => {
  const id = streams.length;
  const stream = { id, host: new URL(socket.url()).hostname, channels: {} };
  streams.push(stream);
  record('socket', { id, host: stream.host });
  socket.on('close', () => record('socket closed', { id }));
  socket.on('socketerror', error => record('socket error', { id, error: String(error) }));
  socket.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string') return;
    const frame = JSON.parse(payload);
    if ([frame.method, frame.type].includes('subscribe')) record('subscribe', { id, channel: frame.subscription ?? frame.channel });
  });
  socket.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string') return;
    const frame = JSON.parse(payload);
    const kind = frame.type ?? frame.channel;
    observed.add(stream.host + '/' + kind);
    const channel = frame.channel ?? kind;
    const previous = stream.channels[channel];
    const book = frame.order_book;
    const time = book ? (book.last_updated_at / 1000 || frame.timestamp) : frame.data?.time;
    const sample = { type: kind, nonce: book?.nonce, begin: book?.begin_nonce, age: time ? Math.round(Date.now() - time) : undefined };
    if (!previous || kind?.startsWith('subscribed/') || (book && previous.nonce !== book.begin_nonce))
      record('frame', { id, channel, ...sample });
    stream.channels[channel] = { ...sample, count: (previous?.count ?? 0) + 1 };
  });
});
async function ready() {
  record('waiting for first bid');
  await ui('orderbook-bid-row').first().waitFor();
  record('first bid displayed');
  await ui('orderbook-ask-row').first().waitFor();
  await ui('chart-ohlcv-overlay').waitFor();
  await ui('ordertype-market-btn').click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="submit-order-btn"]')?.disabled === false,
  );
}
// A separate low-frequency workload. The strict switch scenario and its 25 s
// assertions stay identical; neither mode restarts a failed assertion or session.
let lastTransition = 0;
async function paceTransition() {
  if (scenario !== 'switch-paced') return;
  const wait = Math.max(0, lastTransition + 30_000 - Date.now());
  if (wait) {
    record('paced transition', { wait });
    await new Promise(resolve => setTimeout(resolve, wait));
  }
  lastTransition = Date.now();
}
async function selectMarket(coin) {
  await paceTransition();
  step = 'select ' + coin;
  record('market selection');
  await ui('coin-selector-trigger').click();
  await ui('coin-option-' + coin).click();
  await ready();
  record('market ready');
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
    await paceTransition();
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
    await paceTransition();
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
    await paceTransition();
    await ui('venue-selector').selectOption('lighter');
    await paceTransition();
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
} catch (error) {
  const state = await page.evaluate(() => {
    const element = id => document.querySelector('[data-testid="' + id + '"]');
    return { venue: element('venue-selector')?.value, market: element('coin-selector-trigger')?.textContent,
      outage: element('feed-outage-banner')?.textContent, bid: element('orderbook-bid-row')?.textContent,
      ask: element('orderbook-ask-row')?.textContent, submitDisabled: element('submit-order-btn')?.disabled };
  }).catch(String);
  record('failed', { state, error: error.message });
  throw error;
} finally {
  console.log(JSON.stringify({ scenario, started: new Date(start).toISOString(), timeline, streams }));
  await browser.close();
}
