import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { installFeeds, terminal, until } from './fixtures/public-feeds.mjs';

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const errors = [];
async function scenario(name, venue, run) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  try {
    await installFeeds(context, venue, null, true);
    await run(await terminal(context, venue, errors), context);
    console.log(name + ' passed on ' + venue);
  } finally { await context.close(); }
}

function snapshot(tab, venue, timestamp = Date.now(), askSize = 20) {
  if (venue === 'lighter') tab.book(10, null, [[99, 20]], [[100, askSize]], timestamp);
  else tab.hlBook(timestamp, [[99, 20]], [[100, askSize]]);
}
async function buy(tab, usd, fills) {
  await tab.size(usd);
  await tab.submit();
  await until(async () => (await tab.account())?.tradeHistory.length === fills);
}
async function reload(tab, venue) {
  const since = tab.messages.length;
  await tab.page.reload();
  await tab.waitSubscription(venue === 'lighter' ? 'order_book/1' : 'l2Book', since);
}
async function choose(tab, coin) {
  await tab.ui('coin-selector-trigger').click();
  await tab.ui('coin-option-' + coin).click();
}
async function queued(tab, count) {
  await until(() => tab.page.evaluate(async count =>
    (await navigator.locks.query()).pending.length >= count, count));
}
const hlMark = (tab, mark) => tab.send({ channel: 'activeAssetCtx', data: {
  coin: 'BTC', ctx: { markPx: String(mark), midPx: '100', prevDayPx: '99' },
} });

try {
  for (const venue of ['lighter', 'hyperliquid']) {
    await scenario('Queued Close on a replaced position', venue, async (first, context) => {
      const second = await terminal(context, venue, errors);
      for (const tab of [first, second]) snapshot(tab, venue);
      await buy(first, 100, 1);
      await until(async () => /long/i.test(await second.ui('position-row-BTC').innerText()));
      await first.page.evaluate(key => new Promise(ready => {
        void navigator.locks.request(key, () => new Promise(resolve => { window.release = resolve; ready(); }));
      }), first.accountKey);
      await second.ui('reverse-position-BTC').click();
      await queued(first, 1);
      assert.match(await first.ui('position-row-BTC').innerText(), /long/i);
      await first.ui('close-position-BTC').click();
      await queued(first, 2);
      await first.page.evaluate(() => window.release());
      await until(async () => /position changed/i.test(await first.ui('dock-action-feedback').innerText()));
      const after = await first.account();
      assert.equal(after.tradeHistory.length, 3);
      assert.equal(after.positions.BTC.side, 'short');
      assert.equal(after.positions.BTC.sizeCoins, 1);
      await reload(second, venue);
      assert.deepEqual((await second.account()).tradeHistory, after.tradeHistory);
    });

    await scenario('Consumed absolute depth after decrease, reload and replenishment', venue, async tab => {
      snapshot(tab, venue, Date.now(), 3);
      await buy(tab, 300, 1);
      if (venue === 'lighter') tab.book(11, 10, [], [[100, 2]]);
      else tab.hlBook(Date.now(), [[99, 20]], [[100, 2]]);
      await tab.size(100);
      await until(() => tab.ui('submit-order-btn').isDisabled());
      await reload(tab, venue);
      if (venue === 'lighter') tab.book(12, null, [[99, 20]], [[100, 2], [102, 3]]);
      else tab.hlBook(Date.now(), [[99, 20]], [[100, 2], [102, 3]]);
      await tab.ui('orderbook-ask-row').first().waitFor();
      // A sweep skips the exhausted 100 and executes only at 102.
      await buy(tab, 102, 2);
      assert.equal((await tab.account()).tradeHistory[0].price, 102);
      if (venue === 'lighter') {
        tab.book(13, 12, [], [[100, 0]]);
        tab.book(14, 13, [], [[100, 1]]);
      } else {
        tab.hlBook(Date.now(), [[99, 20]], [[102, 3]]);
        tab.hlBook(Date.now() + 1, [[99, 20]], [[100, 1], [102, 3]]);
      }
      await buy(tab, 100, 3);
      assert.equal((await tab.account()).tradeHistory[0].price, 100);
    });

    await scenario('Inherited SL across averaging, rollover and fresh trigger', venue, async tab => {
      snapshot(tab, venue);
      await tab.ui('toggle-tpsl-btn').click();
      await tab.ui('sl-price-input').fill('95');
      await buy(tab, 100, 1);
      const older = Date.now();
      if (venue === 'lighter') tab.book(20, 10, [[99, 0], [79, 10]], [[100, 0], [80, 10]]);
      else tab.hlBook(Date.now(), [[79, 10]], [[80, 10]]);
      await tab.ui('sl-price-input').fill('');
      await buy(tab, 80, 2);
      let pos = (await tab.account()).positions.BTC;
      assert.deepEqual([pos.entryPrice, pos.slPrice, pos.sizeCoins], [90, 95, 2]);
      if (venue === 'lighter') tab.stats(older, 93);
      if (venue === 'lighter') await until(async () => /93/.test(await tab.ui('header-mark-price').innerText()));
      await reload(tab, venue);
      pos = (await tab.account()).positions.BTC;
      assert.deepEqual([pos.entryPrice, pos.slPrice, pos.sizeCoins], [90, 95, 2]);
      if (venue === 'lighter') {
        tab.book(21, null, [[92, 3]], [[94, 10]]);
        await tab.ui('orderbook-bid-row').first().waitFor();
        tab.stats(Date.now(), 93);
      } else {
        tab.hlBook(Date.now(), [[92, 3]], [[94, 10]]);
        await tab.ui('orderbook-bid-row').first().waitFor();
        hlMark(tab, 93);
      }
      await until(async () => (await tab.account()).tradeHistory.length === 3);
      const last = (await tab.account()).tradeHistory[0];
      assert.deepEqual([last.action, last.sizeCoins, last.price], ['sl', 2, 92]);
    });

    await scenario('Old snapshot across venue switch and reload', venue, async tab => {
      const start = Date.now() - 1500, end = start + 500;
      snapshot(tab, venue, start);
      if (venue === 'lighter') tab.book(20, 10, [], [[100, 0], [102, 5]], end);
      else tab.hlBook(end, [[99, 20]], [[102, 5]]);
      await until(async () => /102/.test(await tab.ui('orderbook-ask-row').first().innerText()));
      const other = venue === 'lighter' ? 'hyperliquid' : 'lighter';
      await tab.ui('venue-selector').selectOption(other);
      await tab.waitSubscription(other === 'lighter' ? 'order_book/1' : 'l2Book');
      await tab.ui('venue-selector').selectOption(venue);
      await tab.waitSubscription(venue === 'lighter' ? 'order_book/1' : 'l2Book');
      let since;
      for (const reset of [false, true]) {
        if (reset) await reload(tab, venue);
        since = tab.messages.length;
        snapshot(tab, venue, start);
        if (venue === 'lighter') await tab.page.getByText(/lost continuity/i).first().waitFor();
        else {
          hlMark(tab, 103); // following valid message is a barrier for the old book
          await until(async () => /103/.test(await tab.ui('header-mark-price').innerText()));
        }
        assert.equal(await tab.ui('orderbook-ask-row').count(), 0);
        await tab.size(100);
        assert.ok(await tab.ui('submit-order-btn').isDisabled());
      }
      if (venue === 'lighter') {
        await tab.waitSubscription('order_book/1', since);
        tab.book(21, null, [[99, 20]], [[102, 5]]);
      } else tab.hlBook(Date.now(), [[99, 20]], [[102, 5]]);
      await buy(tab, 102, 1);
      assert.equal((await tab.account()).tradeHistory[0].price, 102);
    });
  }

  await scenario('Old mark after adding size and setting SL', 'lighter', async tab => {
    snapshot(tab, 'lighter');
    await buy(tab, 100, 1);
    const old = Date.now();
    await tab.ui('toggle-tpsl-btn').click();
    await tab.ui('sl-price-input').fill('95');
    await buy(tab, 100, 2);
    tab.stats(old, 94);
    await until(async () => /94/.test(await tab.ui('header-mark-price').innerText()));
    assert.equal((await tab.account()).positions.BTC.sizeCoins, 2);
    tab.stats(Date.now(), 93);
    await until(async () => (await tab.account()).tradeHistory[0].action === 'sl');
    assert.equal((await tab.account()).tradeHistory[0].price, 99);
  });

  await scenario('WS mark wins over overlapping REST', 'hyperliquid', async tab => {
    let delayed;
    await tab.page.route('**/info', route => {
      if (route.request().postDataJSON().type === 'metaAndAssetCtxs' && !delayed) delayed = route;
      else return route.fallback();
    });
    await until(() => delayed);
    snapshot(tab, 'hyperliquid');
    await buy(tab, 100, 1);
    hlMark(tab, 103);
    await until(async () => (await tab.account()).positions.BTC?.lastMarkAt > 0);
    const after = await tab.account();
    await delayed.fulfill({ json: [{ universe: [{ name: 'BTC', szDecimals: 4, maxLeverage: 40 }] },
      [{ markPx: '70', midPx: '99', prevDayPx: '99' }]] });
    // The removed ETH market confirms the delayed directory was processed.
    await tab.ui('coin-selector-trigger').click();
    await tab.ui('coin-option-ETH').waitFor({ state: 'detached' });
    assert.match(await tab.ui('header-mark-price').innerText(), /103/);
    assert.deepEqual(await tab.account(), after);
  });

  await scenario('Future BBO rejection and recovery of a previously poisoned account', 'hyperliquid', async tab => {
    const t = Date.now();
    snapshot(tab, 'hyperliquid', t);
    tab.send({ channel: 'bbo', data: { coin: 'BTC', time: t + 3600000, bbo: [
      { px: '94', sz: '5', n: 1 }, { px: '95', sz: '5', n: 1 },
    ] } });
    await buy(tab, 100, 1);
    const before = await tab.account();
    assert.equal(before.tradeHistory[0].price, 100);
    assert.equal(before.consumedQuotes['BTC:ask'].timestamp, t);
    await tab.page.evaluate(({ key, t }) => {
      const envelope = JSON.parse(localStorage.getItem(key));
      const debit = envelope.accounts.live.consumedQuotes['BTC:ask'];
      debit.timestamp = t + 3600000;
      delete debit.revisions; // shape written by the previous version
      localStorage.setItem(key, JSON.stringify(envelope));
    }, { key: tab.accountKey, t });
    await reload(tab, 'hyperliquid');
    await until(async () => (await tab.account()).consumedQuotes['BTC:ask'].timestamp === 1);
    const repaired = await tab.account();
    assert.equal(repaired.cashBalance, before.cashBalance);
    assert.deepEqual(repaired.positions, before.positions);
    assert.deepEqual(repaired.tradeHistory, before.tradeHistory);
    assert.deepEqual(repaired.consumedQuotes['BTC:ask'].byPrice, before.consumedQuotes['BTC:ask'].byPrice);
    tab.hlBook(Date.now(), [[99, 10]], [[100, 1], [101, 2]]);
    await buy(tab, 101, 2);
    assert.equal((await tab.account()).tradeHistory[0].price, 101);
  });

  await scenario('32 live symbol changes on one fixture socket', 'hyperliquid', async tab => {
    const count = tab.sockets.length;
    for (let i = 0; i < 32; i++) {
      const coin = i % 2 ? 'BTC' : 'ETH', since = tab.messages.length;
      await choose(tab, coin);
      await tab.waitSubscription('l2Book', since);
      tab.hlBook(Date.now(), [[69, 5]], [[70, 5]], coin === 'BTC' ? 'ETH' : 'BTC');
      tab.hlBook(Date.now(), [[99, 5]], [[100, 5]], coin);
      await until(async () => /100/.test(await tab.ui('orderbook-ask-row').first().innerText()));
      assert.equal(tab.sockets.length, count);
    }
    await buy(tab, 100, 1);
    assert.equal((await tab.account()).tradeHistory[0].price, 100);
  });

  await scenario('HTTP 429 survives reload and resumes on a fresh snapshot', 'lighter', async tab => {
    snapshot(tab, 'lighter');
    await tab.ui('orderbook-bid-row').first().waitFor();
    let rateLimitedAt = 0;
    await tab.page.route('**/candles?**', route => {
      if (rateLimitedAt) return route.fallback();
      rateLimitedAt = Date.now();
      return route.fulfill({ status: 429, headers: { 'Retry-After': '4', 'Access-Control-Expose-Headers': 'Retry-After' }, body: '' });
    });
    await choose(tab, 'ETH');
    await tab.waitSubscription('order_book/0');
    await until(() => tab.page.evaluate(() => Number(sessionStorage.getItem('perpharbor.feed.cursor.lighter.retryAt')) > Date.now()));
    const resumeAt = await tab.page.evaluate(() => Number(sessionStorage.getItem('perpharbor.feed.cursor.lighter.retryAt')));
    assert.ok(resumeAt >= rateLimitedAt + 4000 && resumeAt < rateLimitedAt + 5000,
      'Retry-After 4 must be visible to the browser. Actual pause in ms: ' + (resumeAt - rateLimitedAt));
    await choose(tab, 'BTC');
    await tab.page.getByText(/HTTP 429.*resume/i).first().waitFor();
    await tab.page.reload();
    await tab.page.getByText(/HTTP 429.*resume/i).first().waitFor();
    assert.equal(await tab.ui('orderbook-bid-row').count(), 0);
    const since = tab.messages.length;
    await tab.waitSubscription('order_book/1', since);
    assert.ok(Date.now() - rateLimitedAt >= 4000);
    tab.book(21, null, [[99, 20]], [[102, 3]]);
    await buy(tab, 102, 1);
    assert.equal((await tab.account()).tradeHistory[0].price, 102);
  });

  await scenario('Silent ETH subscription times out with trading paused', 'lighter', async tab => {
    snapshot(tab, 'lighter');
    await tab.ui('orderbook-bid-row').first().waitFor();
    await choose(tab, 'ETH');
    await tab.waitSubscription('order_book/0');
    // Simulate a connected public stream that never sends its initial ETH snapshot.
    await tab.page.getByText(/waiting for a fresh lighter snapshot/i).first().waitFor({ timeout: 16_000 });
    assert.equal(await tab.ui('orderbook-bid-row').count(), 0);
    await tab.size(100);
    assert.ok(await tab.ui('submit-order-btn').isDisabled());
  });
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
