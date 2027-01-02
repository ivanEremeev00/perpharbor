import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { installFeeds, lighterDirectory, terminal, until } from './fixtures/public-feeds.mjs';

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const errors = [];
const rateLimit = {
  status: 429, headers: { 'Retry-After': '3', 'Access-Control-Expose-Headers': 'Retry-After' }, body: '',
};
const directoryRoute = '**/orderBookDetails?**';
async function choose(tab, coin) {
  await tab.ui('coin-selector-trigger').click();
  await tab.ui('coin-option-' + coin).click();
}
const ethAccount = tab => tab.page.evaluate(() => JSON.parse(localStorage.getItem('perpharbor.paper.v3.lighter.0'))?.accounts.live);
async function sendBook(tab, id, nonce) {
  tab.book(nonce, null, [[99, 5]], [[100, 5]], Date.now(), id);
  await tab.ui('orderbook-ask-row').first().waitFor();
}
async function withContext(test) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    await installFeeds(context, 'lighter', null, true);
    await test(context);
  } finally { await context.close(); }
}

try {
  await withContext(async context => {
    const tab = await terminal(context, 'lighter', errors);
    await choose(tab, 'ETH');
    await tab.waitSubscription('order_book/0');
    await sendBook(tab, 0, 10);
    await tab.size(100);
    await tab.submit();
    await until(async () => (await ethAccount(tab))?.positions.ETH?.sizeCoins === 1);
    const saved = await ethAccount(tab);
    const sinceEth = tab.messages.length;
    await choose(tab, 'BTC');
    await tab.waitSubscription('order_book/1', sinceEth);
    await sendBook(tab, 1, 10);

    const requests = [];
    await tab.page.route(directoryRoute, route => {
      requests.push(Date.now());
      return requests.length === 1 ? route.fulfill(rateLimit) : route.fallback();
    });
    const sinceBtc = tab.messages.length;
    const previousSockets = tab.sockets.length;
    await tab.page.reload();
    await tab.page.getByText(/HTTP 429.*resume/i).first().waitFor();
    await tab.ui('coin-selector-trigger').click();
    const option = tab.ui('coin-option-ETH');
    assert.match(await option.innerText(), /saved.*awaiting directory/i);
    await option.click();
    assert.equal(await tab.ui('archived-paper').count(), 0);
    assert.match(await tab.ui('feed-outage-banner').innerText(), /HTTP 429/);
    assert.deepEqual(await ethAccount(tab), saved);
    assert.equal(await tab.ui('orderbook-ask-row').count(), 0);
    assert.equal(await tab.ui('submit-order-btn').isDisabled(), true);
    await tab.waitSubscription('order_book/0', sinceBtc);
    assert.equal(requests.length, 2);
    assert.ok(requests[1] - requests[0] >= 3000);
    assert.equal(tab.sockets.length, previousSockets + 1);
    assert.equal(await tab.ui('submit-order-btn').isDisabled(), true);
    await sendBook(tab, 0, 20);
    await tab.ui('chart-ohlcv-overlay').waitFor();
    await tab.size(100);
    assert.equal(await tab.ui('submit-order-btn').isEnabled(), true);
    assert.deepEqual(await ethAccount(tab), saved);
    await tab.submit();
    await until(async () => (await ethAccount(tab))?.positions.ETH?.sizeCoins === 2);
    assert.equal((await ethAccount(tab)).tradeHistory.length, 2);
    console.log('Saved ETH kept its position during 429. The directory, live book, chart and a second Paper fill recovered without reload.');
  });

  await withContext(async context => {
    // Scale only the periodic directory timer. Retry-After, network delivery,
    // input, feed watchdogs and the production bundle run in real time.
    await context.addInitScript(() => {
      const schedule = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 300_000 ? 2000 : ms, ...args);
    });
    const requests = [];
    await context.route(directoryRoute, route => {
      requests.push(Date.now());
      if (requests.length === 2) return route.fulfill(rateLimit);
      const minQuote = requests.length === 1 ? '10' : '250';
      const markets = lighterDirectory(true).map(m => m.symbol === 'ETH' ? { ...m, min_quote_amount: minQuote } : m);
      return route.fulfill({ json: { code: 200, order_book_details: markets } });
    });
    const tab = await terminal(context, 'lighter', errors);
    await sendBook(tab, 1, 10);
    await tab.page.getByText(/HTTP 429.*resume/i).first().waitFor();
    const since = tab.messages.length;
    await choose(tab, 'ETH');
    assert.equal(await tab.ui('submit-order-btn').isDisabled(), true);
    await tab.waitSubscription('order_book/0', since);
    assert.ok(requests.length >= 3);
    assert.ok(requests[2] - requests[1] >= 3000);
    await sendBook(tab, 0, 20);
    await tab.ui('chart-ohlcv-overlay').waitFor();
    await tab.ui('ordertype-limit-btn').click();
    await tab.ui('limit-price-input').fill('95');
    await tab.ui('order-size-input').fill('50');
    await tab.page.getByText('Minimum order value is 250 USDC', { exact: true }).waitFor();
    assert.equal(await tab.ui('submit-order-btn').isDisabled(), true);
    assert.equal((await ethAccount(tab))?.openOrders.length ?? 0, 0);
    await tab.ui('order-size-input').fill('300');
    await tab.submit();
    await until(async () => (await ethAccount(tab))?.openOrders.length === 1);
    assert.ok((await ethAccount(tab)).openOrders[0].sizeUsd >= 250);
    await until(() => requests.length >= 4);
    assert.equal(tab.sockets.length, 2);
    assert.equal((await ethAccount(tab)).openOrders.length, 1);
    console.log('Periodic 429 and a switch to ETH recovered the 250 USDC maker minimum. Paper rejected 50, accepted 300 and the next directory refresh ran.');
  });
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
