import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const origin = process.env.TERMINAL_URL ?? 'http://127.0.0.1:4173';
const legacy = await readFile(new URL('./fixtures/paper-v2.json', import.meta.url), 'utf8');
const original = JSON.parse(legacy).accounts.live;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const btc = {
  market_id: 1, symbol: 'BTC', market_type: 'perp', status: 'active', multiplier: '1',
  mark_price: '100', min_base_amount: '0.00007', min_quote_amount: '10', order_quote_limit: '500000',
  supported_price_decimals: 1, supported_size_decimals: 5, min_initial_margin_fraction: 200,
  maintenance_margin_fraction: 120, taker_fee: '0', maker_fee: '0',
  daily_price_change: 0, daily_quote_token_volume: 100, open_interest_usd: 100,
};
const accountKey = 'perpharbor.paper.v3.lighter.1';
const pageErrors = [];
await context.addInitScript(({ legacy }) => {
  if (!localStorage.getItem('perpharbor.market.selection.v1')) {
    localStorage.setItem('perpharbor.market.selection.v1', JSON.stringify({
      venue: 'lighter', feedMode: 'live', activeCoin: 'BTC', activeTimeframe: '15m',
    }));
    localStorage.setItem('perpharbor.paper.v2', legacy);
  }
}, { legacy });
await context.route(/^https:\/\//, route => {
  const url = new URL(route.request().url());
  if (url.pathname.endsWith('/orderBookDetails')) return route.fulfill({ json: { code: 200, order_book_details: [btc] } });
  if (url.pathname.endsWith('/candles')) return route.fulfill({ json: { code: 200, r: url.searchParams.get('resolution'),
    c: [{ t: Math.floor(Date.now() / 900000) * 900000, o: 100, c: 100, h: 101, l: 99, v: 0.001 }] } });
  if (url.pathname === '/info') {
    const meta = [{ universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }] }, [{ markPx: '100', midPx: '100' }]];
    return route.fulfill({ json: route.request().postDataJSON().type === 'metaAndAssetCtxs' ? meta : [] });
  }
  return route.abort();
});

async function terminal() {
  const page = await context.newPage();
  const sockets = [];
  const messages = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.setDefaultTimeout(7000);
  await page.routeWebSocket(/^wss:/, ws => {
    sockets.push(ws);
    ws.onMessage(raw => messages.push({ ws, ...JSON.parse(raw.toString()) }));
  });
  const ui = id => page.getByTestId(id);
  async function waitSubscription(channel, since = 0) {
    await until(() => messages.slice(since).some(m => m.channel === channel && m.type === 'subscribe'));
  }
  const book = (nonce, begin, bids, asks, timestamp = Date.now()) => {
    const levels = rows => rows.map(([p, q]) => ({ price: String(p), size: String(q) }));
    sockets.at(-1).send(JSON.stringify({ type: (begin === null ? 'subscribed' : 'update') + '/order_book',
      channel: 'order_book:1', timestamp, order_book: { nonce, begin_nonce: begin ?? 0, last_updated_at: timestamp * 1000,
        bids: levels(bids), asks: levels(asks) } }));
  };
  const stats = (timestamp, mark) => sockets.at(-1).send(JSON.stringify({ channel: 'market_stats:1',
    type: 'update/market_stats', timestamp, market_stats: { market_id: 1, symbol: 'BTC', mark_price: String(mark) } }));
  const account = () => page.evaluate(key => JSON.parse(localStorage.getItem(key))?.accounts.live, accountKey);
  const size = async usd => {
    await ui('ordertype-market-btn').click();
    await ui('order-size-input').fill(String(usd));
  };
  const submit = () => ui('submit-order-btn').click();
  await page.goto(origin);
  await waitSubscription('order_book/1');
  return { page, ui, sockets, messages, waitSubscription, book, stats, account, size, submit };
}
async function until(predicate) {
  const end = Date.now() + 7000;
  while (!await predicate()) {
    if (Date.now() > end) throw Error('Timed out waiting for ' + predicate);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
try {
  const [a, b] = await Promise.all([terminal(), terminal()]);
  const initialTime = Date.now();
  for (const t of [a, b]) t.book(10, null, [[99, 20]], [[100, 3]], initialTime);
  await Promise.all([a.size(100), b.size(200)]);
  // Queue both UI actions behind a third holder so the writers start from the same ledger.
  await a.page.evaluate(key => new Promise(ready => {
    void navigator.locks.request(key, () => new Promise(release => { window.releasePaperLock = release; ready(); }));
  }), accountKey);
  await Promise.all([a.submit(), b.submit()]);
  await until(() => a.page.evaluate(async () => (await navigator.locks.query()).pending.length >= 2));
  await a.page.evaluate(() => window.releasePaperLock());
  await until(async () => (await a.account())?.positions.BTC?.sizeCoins === 3);
  const combined = await a.account();
  assert.equal(combined.tradeHistory.length, 2);
  assert.equal(new Set(combined.tradeHistory.map(f => f.id)).size, 2);
  assert.deepEqual(combined.tradeHistory.map(f => f.sizeCoins).sort(), [1, 2]);
  assert.equal(combined.cashBalance + combined.positions.BTC.margin, 10000);
  await until(async () => /\b3(?:\.0+)? BTC/.test(await b.ui('position-row-BTC').innerText()));
  await b.page.close();
  const idx = a.messages.length;
  await a.page.reload();
  await a.waitSubscription('order_book/1', idx);
  assert.deepEqual((await a.account()).tradeHistory, combined.tradeHistory);
  a.book(20, null, [[99, 20]], [[100, 3]]);
  await a.size(100);
  await until(() => a.ui('submit-order-btn').isDisabled());
  const connections = a.sockets.length;
  a.book(21, 20, [[99, 19]], []);
  await a.ui('tf-btn-1m').click();
  await a.waitSubscription('candle/1/1m');
  assert.equal(a.sockets.length, connections);
  assert.ok(await a.ui('submit-order-btn').isDisabled());
  const markTime = Date.now();
  a.stats(markTime, 103);
  await until(async () => (await a.account()).positions.BTC.lastMarkAt === markTime);
  a.stats(markTime - 2000, 70);
  a.book(22, 21, [[99, 0.001]], []);
  await until(async () => (await a.ui('orderbook-bid-row').first().innerText()).includes('0.001'));
  await a.ui('close-position-BTC').click();
  await until(async () => (await a.account()).tradeHistory.length === 3);
  const partial = await a.account();
  assert.equal(partial.tradeHistory[0].price, 99);
  assert.equal(partial.tradeHistory[0].sizeCoins, 0.001);
  assert.equal(partial.positions.BTC.sizeCoins, 2.999);
  assert.equal(partial.positions.BTC.lastMarkAt, markTime);
  assert.equal(partial.tradeHistory.some(f => f.action === 'liquidation'), false);
  await a.ui('reverse-position-BTC').click();
  await until(async () => /depth/i.test(await a.ui('dock-action-feedback').innerText()));
  assert.deepEqual(await a.account(), partial);
  const time = Date.now();
  a.book(23, 22, [[99, 1]], [[102, 3]], time);
  a.book(24, 23, [], [[100, 0]], time - 1);
  await a.ui('feed-outage-banner').waitFor();
  assert.equal(await a.ui('orderbook-ask-row').count(), 0);
  assert.ok(await a.ui('submit-order-btn').isDisabled());
  console.log('Concurrent tabs, reload, consumed ask across reconnect and interval, stale mark, partial Close, atomic Reverse and regressing book passed.');

  await a.ui('venue-selector').selectOption('hyperliquid');
  await a.ui('position-row-BTC').waitFor();
  await until(() => a.messages.some(m => m.subscription?.type === 'l2Book' && m.method === 'subscribe'));
  const opened = a.sockets.length;
  for (let i = 0; i < 32; i++) await a.ui(i % 2 ? 'tf-btn-1m' : 'tf-btn-15m').click();
  assert.equal(a.sockets.length, opened);
  console.log('32 offline Hyperliquid interval changes reused the original socket.');
  await a.page.setViewportSize({ width: 320, height: 740 });
  async function chooseArchive(coin) {
    await a.ui('coin-selector-trigger').click();
    const menu = await a.ui('market-menu').boundingBox();
    assert.ok(menu && menu.x >= 0 && menu.x + menu.width <= 320);
    await a.ui('coin-option-' + coin).click();
    await a.page.getByText(coin + ' is archived.', { exact: false }).waitFor();
  }
  await chooseArchive('ETH');
  await a.ui('mobile-tab-trade').click();
  await a.ui('archived-paper').waitFor();
  assert.equal(await a.ui('submit-order-btn').count(), 0);
  await a.ui('mobile-tab-positions').click();
  await a.ui('dock-tab-orders').click();
  await a.ui('open-order-row-ETH').getByRole('button', { name: 'Cancel' }).click();
  const ethKey = 'perpharbor.paper.v3.hyperliquid.ETH';
  await a.ui('open-order-row-ETH').waitFor({ state: 'detached' });
  const eth = await a.page.evaluate(key => JSON.parse(localStorage.getItem(key)).accounts.live, ethKey);
  const order = original.openOrders[0];
  assert.ok(Math.abs(eth.cashBalance - (original.cashBalance / 3 + order.reservedMargin + order.reservedFee)) < 1e-8);
  assert.equal(eth.openOrders.length, 0);
  await chooseArchive('SOL');
  await a.ui('dock-tab-history').click();
  assert.equal(await a.ui('history-row').count(), 2);
  await a.page.reload();
  await a.page.getByText('SOL is archived.', { exact: false }).waitFor();
  await a.ui('mobile-tab-trade').click();
  assert.match(await a.ui('archived-paper').innerText(), /3,294\.59/);
  assert.equal(await a.page.evaluate(() => localStorage.getItem('perpharbor.paper.v2')), legacy);
  assert.equal(await a.page.evaluate(() => localStorage.getItem('perpharbor.paper.backup.v2')), legacy);
  assert.equal(await a.page.evaluate(key => JSON.parse(localStorage.getItem(key)).accounts.live.cashBalance, ethKey), eth.cashBalance);
  console.log('320px menu bounds, visible archive restrictions, migrated SOL cash/history, ETH cancellation/refund, reload and original v2 backup passed.');
  await a.ui('venue-selector').selectOption('lighter');
  await a.page.waitForFunction(() => document.querySelector('[data-testid="coin-selector-trigger"]').textContent.includes('BTC'));
  await until(() => a.messages.at(-1)?.channel?.includes('1/'));
  a.book(30, null, [[99, 5]], [[105, 5]]);
  await a.ui('mobile-tab-trade').click();
  await a.size(105);
  await a.page.evaluate(key => {
    const originalSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function(name, value) {
      if (name === key) throw new DOMException('Full', 'QuotaExceededError');
      originalSet.call(this, name, value);
    };
  }, accountKey);
  await a.submit();
  await a.ui('storage-recovered-banner').waitFor();
  assert.match(await a.ui('storage-recovered-banner').innerText(), /could not be saved/i);
  assert.deepEqual(await a.account(), partial);
  await a.page.reload();
  await a.ui('mobile-tab-positions').click();
  await a.ui('position-row-BTC').waitFor();
  assert.deepEqual(await a.account(), partial);
  await a.page.evaluate(key => localStorage.setItem(key, 'damaged fixture'), accountKey);
  await a.page.reload();
  await a.ui('storage-recovered-banner').waitFor();
  assert.match(await a.ui('storage-recovered-banner').innerText(), /damaged|could not be fully read/i);
  assert.equal(await a.page.evaluate(key => localStorage.getItem(key), accountKey), 'damaged fixture');
  console.log('Mobile quota failure retained the prior account after reload. Damaged v3 remained untouched.');
  assert.deepEqual(pageErrors, []);
} finally {
  await browser.close();
}
