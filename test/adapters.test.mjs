import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAdapters,
  exchanges,
  fetchPublicMarkets,
  fetchPortfolioSnapshot,
  executeFlatten,
  executeCancelAll,
  PanicJournal,
} from '../dist/index.js';
import { cases } from './sdk-cases.mjs';

for (const exchange of exchanges)
  test(exchange + ' SDK market, account, cancellation and IOC payloads', async (t) => {
    const spec = cases[exchange],
      calls = [];
    const clients = spec.clients.map((methods) =>
      Object.fromEntries(
        Object.entries(methods).map(([name, value]) => [
          name,
          async (params) => {
            calls.push({ name, params });
            return typeof value === 'function' ? value(params) : structuredClone(value);
          },
        ]),
      ),
    );
    const env = Object.fromEntries(
      [
        'API_KEY',
        'API_SECRET',
        'API_PASSPHRASE',
        'PRIVATE_KEY',
        'ACCOUNT_ADDRESS',
        'FUTURES_API_KEY',
        'FUTURES_API_SECRET',
      ].map((s) => [exchange.toUpperCase() + '_' + s, '<injected>']),
    );
    const opts = { exchanges: [exchange], clients: { [exchange]: clients } };
    const publicRules = await fetchPublicMarkets({
      adapters: createAdapters({ ...opts, env: {} }),
      symbols: ['ETH'],
    });
    assert.deepEqual(
      publicRules.map((r) => [r.market, r.price]),
      [
        ['spot', '100'],
        ['perp', '100'],
      ],
    );
    const adapters = createAdapters({ ...opts, env });
    const snap = await fetchPortfolioSnapshot({ adapters });
    assert.equal(snap.status[0].ok, true);
    assert.equal(snap.positions[0].baseSize, spec.baseSize);
    assert.equal(snap.balances.find((b) => b.asset === 'ETH').usdValue, '100');
    assert.deepEqual(
      snap.orders.map((o) => [o.market, o.orderId, o.remaining]),
      [
        ['spot', '11', '2'],
        ['perp', '22', '2'],
      ],
    );
    assert.equal(snap.orders[1].reduceOnly, true);
    const dir = await mkdtemp(join(tmpdir(), 'sdk-actions-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const journal = new PanicJournal(join(dir, 'journal.jsonl'));
    const optsLive = { adapters, live: true, confirm: true, journal };
    const preview = await executeFlatten({ adapters, journal });
    assert.equal(preview.plan[0].reduceOnly, true);
    assert.ok(calls.every((c) => c.name !== spec.close[0] && !spec.cancel.includes(c.name)));
    const close = await executeFlatten(optsLive);
    assert.equal(close.receipts[0].orderId, '33');
    const request = calls.find((c) => c.name === spec.close[0]).params;
    for (const [key, value] of Object.entries(spec.close[1])) assert.equal(request[key], value, key);
    const cancel = await executeCancelAll({ ...optsLive, includeUnscoped: true });
    assert.deepEqual(
      cancel.receipts.map((r) => r.orderId),
      ['11', '22'],
    );
    assert.deepEqual(
      calls.filter((c) => spec.cancel.includes(c.name)).map((c) => c.name),
      spec.cancel,
    );
  });

test('Gate requests fractional contract precision through the real keyless SDK transport', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let contractsRead = false;
  globalThis.fetch = async (url, init) => {
    assert.equal(init.method, 'GET');
    assert.equal(init.headers['X-Gate-Size-Decimal'], '1');
    assert.ok(!Object.keys(init.headers).some((key) => ['key', 'sign'].includes(key.toLowerCase())));
    const route = new URL(url).pathname;
    let data = [];
    if (route.endsWith('/futures/usdt/contracts')) {
      contractsRead = true;
      data = [
        { ...cases.gateio.clients[0].getFuturesContracts[0], enable_decimal: true, order_size_min: '0.1' },
      ];
    } else assert.match(route, /\/spot\/(tickers|currency_pairs)$/);
    return Response.json(data);
  };
  const adapters = createAdapters({ exchanges: ['gateio'], env: {} });
  const rows = await fetchPublicMarkets({ adapters, markets: ['perp'] });
  assert.equal(contractsRead, true);
  assert.equal(rows[0].minSize, '0.1');
  assert.equal(rows[0].step, '0.1');
});
