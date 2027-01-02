const origin = process.env.TERMINAL_URL ?? 'http://127.0.0.1:4173';
const btc = {
  market_id: 1, symbol: 'BTC', market_type: 'perp', status: 'active', multiplier: '1',
  mark_price: '100', min_base_amount: '0.00007', min_quote_amount: '10', order_quote_limit: '500000',
  supported_price_decimals: 1, supported_size_decimals: 5, min_initial_margin_fraction: 200,
  maintenance_margin_fraction: 120, taker_fee: '0', maker_fee: '0',
  daily_price_change: 0, daily_quote_token_volume: 100, open_interest_usd: 100,
};

export function lighterDirectory(includeEth = false) {
  return includeEth ? [btc, { ...btc, market_id: 0, symbol: 'ETH' }] : [btc];
}

export async function installFeeds(context, venue, legacy, includeEth = false) {
  const markets = lighterDirectory(includeEth);
  await context.addInitScript(({ legacy, venue }) => {
    if (!localStorage.getItem('perpharbor.market.selection.v1')) {
      localStorage.setItem('perpharbor.market.selection.v1', JSON.stringify({
        venue, feedMode: 'live', activeCoin: 'BTC', activeTimeframe: '15m',
      }));
      if (legacy) localStorage.setItem('perpharbor.paper.v2', legacy);
    }
  }, { legacy, venue });
  await context.route(/^https:\/\//, route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/orderBookDetails')) return route.fulfill({ json: { code: 200, order_book_details: markets } });
    if (url.pathname.endsWith('/candles')) return route.fulfill({ json: { code: 200, r: url.searchParams.get('resolution'),
      c: [{ t: Math.floor(Date.now() / 900000) * 900000, o: 100, c: 100, h: 101, l: 99, v: 0.001 }] } });
    if (url.pathname === '/info') {
      const meta = [{ universe: markets.map(m => ({ name: m.symbol, szDecimals: 5, maxLeverage: 40 })) },
        markets.map(() => ({ markPx: '100', midPx: '100' }))];
      return route.fulfill({ json: route.request().postDataJSON().type === 'metaAndAssetCtxs' ? meta : [] });
    }
    return route.abort();
  });
}

export async function terminal(context, venue, pageErrors) {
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
    await until(() => messages.slice(since).some(m => m.ws === sockets.at(-1) && ((m.channel === channel && m.type === 'subscribe') ||
      (m.subscription?.type === channel && m.method === 'subscribe'))));
  }
  const book = (nonce, begin, bids, asks, timestamp = Date.now(), marketId = 1) => {
    const levels = rows => rows.map(([p, q]) => ({ price: String(p), size: String(q) }));
    sockets.at(-1).send(JSON.stringify({ type: (begin === null ? 'subscribed' : 'update') + '/order_book',
      channel: 'order_book:' + marketId, timestamp, order_book: { nonce, begin_nonce: begin ?? 0, last_updated_at: timestamp * 1000,
        bids: levels(bids), asks: levels(asks) } }));
  };
  const send = frame => sockets.at(-1).send(JSON.stringify(frame));
  const hlBook = (timestamp, bids, asks, coin = 'BTC') => {
    const levels = rows => rows.map(([p, q]) => ({ px: String(p), sz: String(q), n: 1 }));
    send({ channel: 'l2Book', data: { coin, time: timestamp, levels: [levels(bids), levels(asks)] } });
  };
  const stats = (timestamp, mark) => sockets.at(-1).send(JSON.stringify({ channel: 'market_stats:1',
    type: 'update/market_stats', timestamp, market_stats: { market_id: 1, symbol: 'BTC', mark_price: String(mark) } }));
  const accountKey = venue === 'lighter' ? 'perpharbor.paper.v3.lighter.1' : 'perpharbor.paper.v3.hyperliquid.BTC';
  const account = () => page.evaluate(key => JSON.parse(localStorage.getItem(key))?.accounts.live, accountKey);
  const size = async usd => {
    await ui('ordertype-market-btn').click();
    await ui('order-size-input').fill(String(usd));
  };
  const submit = () => ui('submit-order-btn').click();
  await page.goto(origin);
  await waitSubscription(venue === 'lighter' ? 'order_book/1' : 'l2Book');
  return { page, ui, send, hlBook, accountKey, sockets, messages, waitSubscription, book, stats, account, size, submit };
}
export async function until(predicate) {
  const end = Date.now() + 7000;
  while (!await predicate()) {
    if (Date.now() > end) throw Error('Timed out waiting for ' + predicate);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
