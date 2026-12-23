import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  fixtureAdapters,
  fetchPortfolioSnapshot,
  fetchPublicMarkets,
  aggregateExposure,
  planFlatten,
  planCancelAll,
  executeFlatten,
  executeCancelAll,
  PanicJournal,
} from '../dist/index.js';

const run = promisify(execFile);
const fixture = 'fixtures/portfolio.json';
const adapters = await fixtureAdapters(fixture);
const snap = await fetchPortfolioSnapshot({ adapters });
async function journal(t) {
  const dir = await mkdtemp(join(tmpdir(), 'portfolio-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return new PanicJournal(join(dir, 'journal.jsonl'));
}

test('snapshot values positions in base units, aggregates signed USD delta and isolates unavailable venues', async () => {
  assert.equal(snap.totalEquityUsd, '4143.2572');
  assert.equal(snap.totalUnrealizedPnlUsd, '3.2572');
  assert.deepEqual(snap.exposure[0], {
    base: 'BTC',
    netBase: '0.0215',
    grossBase: '0.0285',
    netUsd: '1375.65',
    grossUsd: '1824.35',
  });
  const both = {
    ...snap,
    positions: [...snap.positions, { ...snap.positions[0], exchange: 'bybit', side: 'long' }],
  };
  assert.equal(aggregateExposure(both)[0].netBase, '0.025');
  const broken = {
    ...adapters[1],
    account: async () => {
      throw new Error('sensitive raw request');
    },
  };
  const partial = await fetchPortfolioSnapshot({ adapters: [adapters[0], broken] });
  assert.equal(partial.positions.length, 1);
  assert.equal(partial.totalEquityUsd, null);
  assert.deepEqual(partial.status[1], { exchange: 'bybit', ok: false, error: 'account data unavailable' });
  const filtered = await fetchPublicMarkets({ adapters, symbols: ['btc'], markets: ['perp'] });
  assert.equal(filtered.length, 1);
  const scope = await fetchPortfolioSnapshot({ adapters, symbols: ['BTC_USDT'] });
  assert.deepEqual(
    scope.balances.map((b) => b.asset),
    ['BTC'],
  );
});

test('plan rounds price inside the protection band, floors sizes and fails on dust', () => {
  const [short, long] = planFlatten(snap);
  assert.deepEqual([short.side, short.quantity, short.limitPrice], ['buy', '35', '64260.2']);
  assert.deepEqual([long.side, long.quantity, long.limitPrice], ['sell', '0.12', '3193.35']);
  const small = structuredClone(snap);
  small.positions[1].contracts = '0.129999';
  assert.equal(planFlatten(small)[1].quantity, '0.12');
  for (const [k, v] of [
    ['minSize', '0.2'],
    ['minNotional', '500'],
  ]) {
    const s = structuredClone(small);
    s.instruments.at(-1)[k] = v;
    assert.throws(() => planFlatten(s), /minimum/);
  }
  for (const bps of ['NaN', '-1', '10000']) assert.throws(() => planFlatten(snap, { protectionBps: bps }));
  assert.equal(
    planCancelAll(snap, { symbols: ['btc'], markets: ['spot'], clientIdPrefix: 't-desk-' }).length,
    1,
  );
});

test('dry runs, complete-plan guards, durable intent and replay protection', async (t) => {
  const j = await journal(t);
  const sent = [];
  const mocked = adapters.map((a) => ({
    ...a,
    authenticated: true,
    close: async (o) => {
      const intent = (await j.read()).find((r) => r.event === 'intent');
      assert.ok(intent);
      sent.push(o);
      return 'receipt';
    },
    cancel: async (o) => {
      sent.push(o);
      return o.orderId;
    },
  }));
  const options = { adapters: mocked, journal: j, actionId: 'exercise' };
  await executeFlatten(options);
  assert.deepEqual(
    (await j.read()).map((r) => r.event),
    ['dry-run'],
  );
  await assert.rejects(executeFlatten({ ...options, live: true }), /confirm/);
  await assert.rejects(executeFlatten({ ...options, adapters, live: true, confirm: true }), /credentials/);
  const live = { ...options, live: true, confirm: true };
  for (const caps of [
    { maxOrders: 1 },
    { maxOrders: -1 },
    { maxNotional: '380' },
    { maxTotalNotional: '600' },
    { allowSymbols: ['BTC'] },
    { allowExchanges: ['gateio'] },
  ])
    await assert.rejects(executeFlatten({ ...live, ...caps }));
  await assert.rejects(executeCancelAll(live), /prefix/);
  await assert.rejects(executeCancelAll({ ...live, includeUnscoped: true, maxOrders: 2 }), /cap/);
  assert.equal(sent.length, 0);
  const r = await executeFlatten(live);
  assert.equal(r.receipts.length, 2);
  assert.ok(sent.every((o) => o.reduceOnly && o.timeInForce === 'IOC'));
  await assert.rejects(executeFlatten(live), /already consumed/);
  await assert.rejects(executeCancelAll({ ...live, includeUnscoped: true }), /already consumed/);
  const cancel = await executeCancelAll({
    ...live,
    actionId: 'scoped',
    clientIdPrefix: 't-desk-',
    allowSymbols: ['BTC', 'ETH'],
  });
  assert.equal(cancel.plan.length, 2);
});

test('ambiguous submissions stop the run and never serialize the SDK error', async (t) => {
  const j = await journal(t);
  const a = {
    ...adapters[0],
    authenticated: true,
    close: async () => {
      throw new Error('private request contents');
    },
  };
  const o = { adapters: [a], journal: j, actionId: 'ambiguous', live: true, confirm: true };
  assert.equal((await executeFlatten(o)).receipts[0].outcome, 'unknown');
  assert.doesNotMatch(await readFile(j.path, 'utf8'), /private request contents/);
  await assert.rejects(executeFlatten(o), /already consumed/);
  await writeFile(j.path, '{"event":', 'utf8');
  await assert.rejects(executeFlatten(o), /Incomplete journal/);
});

test('multiple OS processes can reserve a shared live action only once', async (t) => {
  const j = await journal(t);
  const program = `import {PanicJournal} from './dist/index.js';
    const j=new PanicJournal(process.argv[1]);
    console.log(await j.record({action:'flatten',actionId:'same',event:'intent',plan:[]}));`;
  const outputs = await Promise.all(
    Array.from({ length: 6 }, () => run(process.execPath, ['--input-type=module', '-e', program, j.path])),
  );
  assert.equal(outputs.filter((r) => r.stdout.trim() === 'true').length, 1);
  assert.equal((await j.read()).length, 1);
});

test('CLI snapshot, bounded watch, previews, journal status and strict parsing', async (t) => {
  const j = await journal(t);
  const cli = async (...args) => (await run(process.execPath, ['dist/cli.js', ...args])).stdout;
  assert.match(await cli('--help'), /cancel-all/);
  assert.match(await cli('snapshot', '--fixture', fixture), /4143.2572/);
  const watch = await cli(
    'watch',
    '--fixture',
    fixture,
    '--format',
    'json',
    '--iterations',
    '2',
    '--interval-sec',
    '0.001',
  );
  assert.equal(
    watch
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s)).length,
    2,
  );
  for (const cmd of ['cancel-all', 'flatten']) {
    assert.match(await cli(cmd, '--fixture', fixture, '--journal', j.path, '--action-id', cmd), /DRY RUN/);
  }
  assert.equal(
    JSON.parse(await cli('status', '--fixture', fixture, '--journal', j.path, '--format', 'json')).length,
    2,
  );
  await assert.rejects(
    cli('flatten', '--live', '--confirm', '--fixture', fixture, '--journal', j.path),
    /credentials/,
  );
  await assert.rejects(cli('flatten', '--max-order', '1'), /Unknown option/);
});

test('spot crosses value through venue-local marks and unavailable USD values stay null', async () => {
  const { Book, instrument } = await import('../dist/venues/common.js');
  const markets = [
    ...instrument({
      exchange: 'gateio',
      market: 'spot',
      symbol: 'ALT_ETH',
      base: 'ALT',
      quote: 'ETH',
      price: '0.004',
      tick: '0.00001',
      step: '1',
    }),
    ...instrument({
      exchange: 'gateio',
      market: 'spot',
      symbol: 'ETH_USDT',
      base: 'ETH',
      quote: 'USDT',
      price: '2500',
      tick: '0.1',
      step: '0.001',
    }),
  ];
  const b = new Book('gateio', markets);
  b.balance('ALT', '7', '2');
  b.balance('MISSING', '1', '0');
  assert.equal(markets.length, 2);
  assert.equal(b.balances[0].usdValue, '90');
  assert.equal(b.balances[1].usdValue, null);
});

test('price-dependent ticks preserve protection across magnitude changes', () => {
  const s = structuredClone(snap);
  const i = s.instruments.at(-1);
  Object.assign(i, { significantFigures: 5, tick: '0.00001', price: '100.201234' });
  assert.equal(planFlatten(s)[1].limitPrice, '99.951');
  Object.assign(i, {
    significantFigures: undefined,
    ticks: [{ above: '100', tick: '0.5' }],
    price: '100.89',
  });
  assert.equal(planFlatten(s)[1].limitPrice, '101');
  s.positions[1].side = 'short';
  Object.assign(i, { tick: '0.01', ticks: [{ above: '100.03', tick: '0.5' }], price: '100.07' });
  assert.equal(planFlatten(s, { protectionBps: '0' })[1].limitPrice, '100');
});

test('an exited process leaves its intent consumed and a dead writer cannot block status', async (t) => {
  const j = await journal(t);
  const program = `import {PanicJournal} from './dist/index.js';
    import {writeFile} from 'node:fs/promises';
    const j=new PanicJournal(process.argv[1]);
    await j.record({action:'flatten',actionId:'interrupted',event:'intent',plan:[]});
    await writeFile(j.path+'.locks/choosing-'+process.pid+'-aa','');
    process.exit(19);`;
  await assert.rejects(
    run(process.execPath, ['--input-type=module', '-e', program, j.path]),
    (e) => e.code === 19,
  );
  assert.equal((await j.read())[0].event, 'intent');
  assert.equal(
    await j.record({ action: 'flatten', actionId: 'interrupted', event: 'intent', plan: [] }),
    false,
  );
});

test('journal persists only normalized fields even for untyped callers', async (t) => {
  const j = await journal(t);
  await j.record({
    action: 'cancel-all',
    actionId: 'project',
    event: 'dry-run',
    plan: [
      {
        exchange: 'gateio',
        market: 'spot',
        symbol: 'BTC_USDT',
        orderId: '1',
        clientOrderId: null,
        headers: { authorization: '<placeholder>' },
      },
    ],
    error: { request: '<placeholder>' },
  });
  assert.doesNotMatch(await readFile(j.path, 'utf8'), /placeholder|authorization|headers|error/);
});

test('default caps reject the entire batch before the first private write', async (t) => {
  const j = await journal(t);
  const a = adapters[1];
  const [spot, perp] = await a.markets();
  const original = await a.account([spot, perp]);
  async function attempt(count, size, action) {
    const symbols = Array.from({ length: count }, (_, i) => 'TEST' + i);
    const mock = {
      ...a,
      authenticated: true,
      markets: async () => symbols.map((symbol) => ({ ...perp, symbol })),
      account: async () => ({
        balances: [],
        positions: symbols.map((symbol) => ({ ...original.positions[0], symbol, contracts: size })),
        orders: symbols.map((symbol, i) => ({ ...original.orders[0], symbol, orderId: String(i) })),
      }),
      cancel: assert.fail,
      close: assert.fail,
    };
    return action({ adapters: [mock], live: true, confirm: true, includeUnscoped: true, journal: j });
  }
  await assert.rejects(attempt(51, '0.01', executeCancelAll), /Order cap/);
  await assert.rejects(attempt(21, '0.01', executeFlatten), /Order cap/);
  await assert.rejects(attempt(1, '0.16', executeFlatten), /Per-order notional/);
  await assert.rejects(attempt(5, '0.15', executeFlatten), /Total notional/);
  assert.deepEqual(await j.read(), []);
});
