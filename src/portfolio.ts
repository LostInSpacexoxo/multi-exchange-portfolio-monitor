import { createAdapters } from './adapters.js';
import {
  dec,
  matches,
  type Account,
  type Adapter,
  type Exposure,
  type Selection,
  type Snapshot,
} from './model.js';

export function aggregateExposure({
  balances,
  positions,
}: Pick<Account, 'balances' | 'positions'>): Exposure[] {
  const sums = new Map<string, Exposure>();
  function add(base: string, amount: string, value: string | null) {
    const row = sums.get(base) ?? { base, netBase: '0', grossBase: '0', netUsd: '0', grossUsd: '0' };
    row.netBase = dec(row.netBase).plus(amount).toFixed();
    row.grossBase = dec(row.grossBase).plus(dec(amount).abs()).toFixed();
    row.netUsd = row.netUsd === null || value === null ? null : dec(row.netUsd).plus(value).toFixed();
    row.grossUsd =
      row.grossUsd === null || value === null ? null : dec(row.grossUsd).plus(dec(value).abs()).toFixed();
    sums.set(base, row);
  }
  for (const b of balances) add(b.asset, b.total, b.usdValue);
  for (const p of positions) {
    const sign = p.side === 'long' ? 1 : -1;
    add(p.base, dec(p.baseSize).times(sign).toFixed(), dec(p.notionalUsd).times(sign).toFixed());
  }
  return [...sums.values()].sort((a, b) => a.base.localeCompare(b.base));
}
export interface ReadOptions extends Selection {
  adapters?: readonly Adapter[];
}
export function selected(options: ReadOptions) {
  const adapters = options.adapters ?? createAdapters({ exchanges: options.exchanges });
  if (options.exchanges?.some((x) => !adapters.some((a) => a.exchange === x)))
    throw new Error('Missing selected exchange adapter');
  return adapters.filter((a) => !options.exchanges || options.exchanges.includes(a.exchange));
}
export async function fetchPublicMarkets(options: ReadOptions = {}) {
  return (
    await Promise.all(
      selected(options).map(async (a) => {
        try {
          return await a.markets(options);
        } catch {
          throw new Error(a.exchange + ' public market data unavailable');
        }
      }),
    )
  ).flat();
}
export async function fetchPortfolioSnapshot(options: ReadOptions = {}): Promise<Snapshot> {
  const snapshot: Snapshot = {
    asOf: new Date().toISOString(),
    balances: [],
    positions: [],
    orders: [],
    instruments: [],
    exposure: [],
    totalEquityUsd: '0',
    totalUnrealizedPnlUsd: '0',
    status: [],
  };
  const results = await Promise.all(
    selected(options).map(async (a) => {
      if (a.canRead === false) return { exchange: a.exchange, error: 'missing account credentials' };
      let stage = 'public market data';
      try {
        const instruments = await a.markets();
        stage = 'account data';
        const account = await a.account(instruments);
        return { exchange: a.exchange, instruments, account };
      } catch {
        return { exchange: a.exchange, error: stage + ' unavailable' };
      }
    }),
  );
  for (const r of results) {
    if (!r.account) {
      snapshot.status.push({ exchange: r.exchange, ok: false, error: r.error });
      continue;
    }
    const instruments = r.instruments.filter((i) => matches(options, i));
    snapshot.instruments.push(...instruments);
    const bases = new Set([
      ...(options.symbols ?? []).map((s) => s.toUpperCase()),
      ...instruments.map((i) => i.base),
    ]);
    snapshot.balances.push(
      ...r.account.balances.filter(
        (b) =>
          (!options.symbols || bases.has(b.asset)) && (!options.markets || options.markets.includes('spot')),
      ),
    );
    snapshot.positions.push(...r.account.positions.filter((p) => matches(options, { ...p, market: 'perp' })));
    snapshot.orders.push(
      ...r.account.orders.filter((o) =>
        matches(options, {
          ...o,
          base: r.instruments.find((i) => i.market === o.market && i.symbol === o.symbol)?.base,
        }),
      ),
    );
    snapshot.status.push({ exchange: r.exchange, ok: true });
  }
  snapshot.exposure = aggregateExposure(snapshot);
  const pnl = snapshot.positions.reduce((s, p) => s.plus(p.unrealizedPnlUsd), dec(0));
  snapshot.totalUnrealizedPnlUsd = pnl.toFixed();
  snapshot.totalEquityUsd =
    snapshot.balances.some((b) => b.usdValue === null) || snapshot.status.some((s) => !s.ok)
      ? null
      : snapshot.balances.reduce((s, b) => s.plus(b.usdValue!), pnl).toFixed();
  return snapshot;
}
