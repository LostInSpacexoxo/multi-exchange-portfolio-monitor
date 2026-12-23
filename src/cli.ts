#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import {
  exchanges,
  createAdapters,
  fetchPortfolioSnapshot,
  fixtureAdapters,
  executeCancelAll,
  executeFlatten,
  PanicJournal,
  type Exchange,
  type Market,
  type Snapshot,
} from './index.js';

const help = `multi-exchange-portfolio-monitor 0.1.0

  snapshot     Show balances, positions, open orders and exposure
  watch        Poll snapshots [--interval-sec 10] [--iterations N]
  cancel-all   Preview cancellations [--client-id-prefix TEXT]
  flatten      Preview reduce-only IOC closes [--protection-bps 25]
  status       Read journal records [--action-id ID]

Reads:   --fixture FILE --exchanges CSV --symbols CSV --markets spot,perp
Output:  --format table|json
Panic:   --journal FILE --action-id ID --live --confirm --max-orders N
         --allow-exchanges CSV --allow-symbols CSV
Cancel:  --include-unscoped (required live without a prefix)
Flatten: --max-notional USD --max-total-notional USD
`;
function table(rows: readonly object[], columns?: string[]) {
  if (!rows.length) return '(none)';
  const keys = columns ?? [
    ...new Set(
      rows.flatMap((row) =>
        Object.entries(row)
          .filter(([, value]) => value !== undefined)
          .map(([key]) => key),
      ),
    ),
  ];
  const cells = [
    keys,
    ...rows.map((row) => keys.map((k) => String((row as Record<string, unknown>)[k] ?? '-'))),
  ];
  const widths = keys.map((_, i) => cells.reduce((width, row) => Math.max(width, row[i]!.length), 0));
  return cells
    .map((row) =>
      row
        .map((v, i) => v.padEnd(widths[i]!))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}
function printSnapshot(s: Snapshot) {
  console.log(
    'Equity USD ' + (s.totalEquityUsd ?? 'unavailable') + '   Unrealized PnL USD ' + s.totalUnrealizedPnlUsd,
  );
  for (const [name, rows, keys] of [
    ['Balances', s.balances, ['exchange', 'asset', 'free', 'locked', 'total', 'usdValue']],
    [
      'Positions',
      s.positions,
      [
        'exchange',
        'symbol',
        'side',
        'contracts',
        'baseSize',
        'entryPrice',
        'markPrice',
        'notionalUsd',
        'unrealizedPnlUsd',
        'leverage',
        'liquidationPrice',
      ],
    ],
    [
      'Open orders',
      s.orders,
      [
        'exchange',
        'market',
        'symbol',
        'orderId',
        'clientOrderId',
        'side',
        'type',
        'price',
        'quantity',
        'quantityUnit',
        'filled',
        'remaining',
        'reduceOnly',
        'createdAt',
      ],
    ],
    ['Exposure', s.exposure, ['base', 'netBase', 'grossBase', 'netUsd', 'grossUsd']],
    ['Venues', s.status, ['exchange', 'ok', 'error']],
  ] as const)
    console.log('\n' + name + '\n' + table(rows, [...keys]));
}
function csv(value: string | undefined, allowed?: readonly string[]) {
  if (value === undefined) return undefined;
  const list = value.split(',').map((s) => s.trim());
  if (list.some((x) => !x || (allowed && !allowed.includes(x)))) throw new Error('Invalid selection');
  return list;
}
function count(s: string | undefined, min: number) {
  if (s === undefined) return undefined;
  const value = Number(s);
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(value) || value < min)
    throw new Error('Invalid integer option');
  return value;
}
async function main(args: string[]) {
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return;
  }
  const [cmd, ...flags] = args;
  if (!['snapshot', 'watch', 'cancel-all', 'flatten', 'status'].includes(cmd!))
    throw new Error('Unknown command');
  const panic = cmd === 'flatten' || cmd === 'cancel-all';
  const stringNames = [
    'format',
    'fixture',
    ...(cmd === 'status' ? [] : ['exchanges', 'symbols', 'markets']),
    ...(panic || cmd === 'status' ? ['journal', 'action-id'] : []),
    ...(panic ? ['max-orders', 'allow-exchanges', 'allow-symbols'] : []),
    ...(cmd === 'cancel-all' ? ['client-id-prefix'] : []),
    ...(cmd === 'flatten' ? ['protection-bps', 'max-notional', 'max-total-notional'] : []),
    ...(cmd === 'watch' ? ['iterations', 'interval-sec'] : []),
  ];
  const options: Record<string, { type: 'string' | 'boolean' }> = Object.fromEntries(
    stringNames.map((k) => [k, { type: 'string' }]),
  );
  if (panic) {
    options.live = { type: 'boolean' };
    options.confirm = { type: 'boolean' };
  }
  if (cmd === 'cancel-all') options['include-unscoped'] = { type: 'boolean' };
  const { values, tokens } = parseArgs({ args: flags, options, strict: true, tokens: true });
  if (new Set(tokens.map((t) => (t.kind === 'option' ? t.name : t.kind))).size !== tokens.length)
    throw new Error('Duplicate CLI option');
  if (Object.values(values).some((v) => typeof v === 'string' && !v.trim()))
    throw new Error('Empty CLI option');
  const str = (k: string) => values[k] as string | undefined;
  const format = str('format') ?? 'table';
  if (!['json', 'table'].includes(format)) throw new Error('Unknown format');
  const journal = new PanicJournal(str('journal'));
  if (cmd === 'status') {
    const rows = (await journal.read()).filter((r) => !str('action-id') || r.actionId === str('action-id'));
    console.log(
      format === 'json'
        ? JSON.stringify(rows, null, 2)
        : table(
            rows.map((r) => ({ ...r, orders: r.plan?.length })),
            ['at', 'action', 'actionId', 'event', 'orders', 'index', 'outcome', 'orderId'],
          ),
    );
    return;
  }
  const venues = csv(str('exchanges'), exchanges) as Exchange[] | undefined;
  const adapters = str('fixture')
    ? await fixtureAdapters(str('fixture')!)
    : createAdapters({ exchanges: venues });
  const read = {
    adapters,
    exchanges: venues,
    symbols: csv(str('symbols')),
    markets: csv(str('markets'), ['spot', 'perp']) as Market[] | undefined,
  };
  if (!panic) {
    const iterations = cmd === 'watch' ? (count(str('iterations'), 1) ?? Infinity) : 1;
    const interval = Number(str('interval-sec') ?? 10);
    if (!Number.isFinite(interval) || interval <= 0 || interval * 1000 > 2147483647)
      throw new Error('Invalid watch interval');
    for (let i = 0; i < iterations; i++) {
      const s = await fetchPortfolioSnapshot(read);
      if (format === 'json') console.log(JSON.stringify(s));
      else printSnapshot(s);
      process.exitCode = s.status.some((v) => !v.ok) ? 1 : 0;
      if (i + 1 < iterations) await delay(interval * 1000);
    }
    return;
  }
  const o = {
    ...read,
    journal,
    actionId: str('action-id'),
    live: values.live === true,
    confirm: values.confirm === true,
    includeUnscoped: values['include-unscoped'] === true,
    clientIdPrefix: str('client-id-prefix'),
    allowExchanges: csv(str('allow-exchanges'), exchanges) as Exchange[] | undefined,
    allowSymbols: csv(str('allow-symbols')),
    maxOrders: count(str('max-orders'), 0),
    maxNotional: str('max-notional'),
    maxTotalNotional: str('max-total-notional'),
    protectionBps: str('protection-bps'),
  };
  const r = await (cmd === 'flatten' ? executeFlatten(o) : executeCancelAll(o));
  if (format === 'json') console.log(JSON.stringify(r, null, 2));
  else {
    console.log((r.live ? 'LIVE' : 'DRY RUN') + ' ' + r.action + ' ' + r.actionId + '\n' + table(r.plan));
    if (r.receipts.length) console.log(table(r.receipts));
  }
  if (r.receipts.some((x) => x.outcome === 'unknown')) process.exitCode = 1;
}
main(process.argv.slice(2)).catch((e) => {
  console.error(e instanceof Error ? e.message : 'Command failed');
  process.exitCode = 1;
});
