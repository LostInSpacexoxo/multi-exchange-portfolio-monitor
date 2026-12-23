import { randomUUID } from 'node:crypto';
import {
  D,
  dec,
  matches,
  positive,
  type Cancel,
  type Close,
  type Exchange,
  type Instrument,
  type Selection,
  type Snapshot,
} from './model.js';
import { fetchPortfolioSnapshot, selected, type ReadOptions } from './portfolio.js';
import { PanicJournal, type JournalEntry } from './journal.js';

export interface PanicOptions extends ReadOptions {
  live?: boolean;
  confirm?: boolean;
  includeUnscoped?: boolean;
  clientIdPrefix?: string;
  maxOrders?: number;
  allowExchanges?: readonly Exchange[];
  allowSymbols?: readonly string[];
  maxNotional?: string;
  maxTotalNotional?: string;
  protectionBps?: string;
  actionId?: string;
  journal?: PanicJournal;
}
function rule(snapshot: Snapshot, exchange: Exchange, symbol: string, market: string) {
  return snapshot.instruments.find(
    (i) => i.exchange === exchange && i.symbol === symbol && i.market === market,
  );
}
export function planCancelAll(snapshot: Snapshot, o: PanicOptions = {}): Cancel[] {
  return snapshot.orders.flatMap((order) => {
    const i = rule(snapshot, order.exchange, order.symbol, order.market);
    if (
      !matches(o, { ...order, base: i?.base }) ||
      (o.clientIdPrefix && !order.clientOrderId?.startsWith(o.clientIdPrefix))
    )
      return [];
    const { exchange, market, symbol, orderId, clientOrderId } = order;
    return [
      {
        exchange,
        market,
        symbol,
        orderId,
        clientOrderId,
        ...(order.marginMode ? { marginMode: order.marginMode } : {}),
        ...(i?.assetId === undefined ? {} : { assetId: i.assetId }),
      },
    ];
  });
}
function tickAt(i: Instrument, price: InstanceType<typeof D>) {
  let tick = positive(i.tick);
  for (const band of i.ticks ?? []) if (price.gte(band.above)) tick = D.max(tick, positive(band.tick));
  if (i.significantFigures) tick = D.max(tick, D.min(1, new D(10).pow(price.e - i.significantFigures + 1)));
  return tick;
}
export function planFlatten(snapshot: Snapshot, o: PanicOptions = {}): Close[] {
  const bps = dec(o.protectionBps ?? '25');
  if (bps.lt(0) || bps.gte(10000)) throw new Error('Protection must be in [0, 10000) basis points');
  return snapshot.positions.flatMap((p) => {
    if (!matches(o, { ...p, market: 'perp' })) return [];
    const i = rule(snapshot, p.exchange, p.symbol, 'perp');
    if (!i) throw new Error('Missing perpetual instrument rules');
    const side = p.side === 'long' ? 'sell' : 'buy';
    const mark = positive(i.price);
    const bound = mark.times(dec(1).plus(bps.div(10000).times(side === 'buy' ? 1 : -1)));
    const round = (tick: InstanceType<typeof D>) =>
      bound
        .div(tick)
        .toDecimalPlaces(0, side === 'buy' ? D.ROUND_FLOOR : D.ROUND_CEIL)
        .times(tick);
    let tick = tickAt(i, bound);
    let price = round(tick);
    // A sell limit can round into a coarser band. Never relax the tick again
    // when a buy limit rounds back into the previous band.
    let required = tickAt(i, price);
    while (required.gt(tick)) {
      tick = required;
      price = round(tick);
      required = tickAt(i, price);
    }
    const step = positive(i.step);
    const qty = positive(p.contracts).div(step).floor().times(step);
    const base = qty.times(positive(i.multiplier)),
      notional = base.times(price);
    if (price.lte(0) || qty.lte(0) || qty.lt(i.minSize) || notional.lt(i.minNotional))
      throw new Error(p.exchange + ' ' + p.symbol + ' is below venue minimum');
    return [
      {
        exchange: p.exchange,
        market: 'perp',
        symbol: p.symbol,
        positionSize: p.contracts,
        side,
        quantity: qty.toFixed(),
        limitPrice: price.toFixed(),
        estimatedNotional: notional.toFixed(),
        riskNotional: D.max(notional, base.times(mark)).toFixed(),
        reduceOnly: true,
        timeInForce: 'IOC',
        mode: p.mode,
        assetId: i.assetId,
      },
    ];
  });
}
async function execute(action: 'cancel-all' | 'flatten', o: PanicOptions) {
  const live = o.live === true,
    adapters = selected(o),
    journal = o.journal ?? new PanicJournal(),
    actionId = o.actionId ?? randomUUID();
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(actionId)) throw new Error('Invalid action ID');
  if (live) {
    if (o.confirm !== true) throw new Error('Live dispatch requires --confirm');
    if (action === 'cancel-all' && !o.clientIdPrefix?.trim() && o.includeUnscoped !== true)
      throw new Error('Live cancel requires a prefix or --include-unscoped');
    if (!adapters.length || adapters.some((a) => !a.authenticated))
      throw new Error('Live dispatch requires configured exchange credentials');
    if ((await journal.read()).some((r) => r.event === 'intent' && r.actionId === actionId))
      throw new Error('Action ID already consumed; inspect status');
  }
  const snapshot = await fetchPortfolioSnapshot({ ...o, adapters });
  if (snapshot.status.some((s) => !s.ok))
    throw new Error('Incomplete portfolio snapshot; inspect venue status');
  const plan = action === 'cancel-all' ? planCancelAll(snapshot, o) : planFlatten(snapshot, o);
  const seen = new Set<string>();
  for (const item of plan) {
    const key = JSON.stringify([
      item.exchange,
      item.market,
      item.symbol,
      'orderId' in item ? item.orderId : [item.side, item.mode],
    ]);
    if (seen.has(key)) throw new Error('Duplicate plan item');
    seen.add(key);
  }
  const maxOrders = o.maxOrders ?? (action === 'cancel-all' ? 50 : 20);
  if (!Number.isSafeInteger(maxOrders) || maxOrders < 0) throw new Error('Invalid order cap');
  if (live) {
    if (plan.length > maxOrders) throw new Error('Order cap exceeded');
    const allow: Selection = { exchanges: o.allowExchanges, symbols: o.allowSymbols };
    let total = dec(0);
    for (const item of plan) {
      if (!matches(allow, { ...item, base: rule(snapshot, item.exchange, item.symbol, item.market)?.base }))
        throw new Error('Plan exceeds allowlist');
      if ('riskNotional' in item) {
        if (
          (item.exchange === 'binance' && item.mode && item.mode !== 'BOTH') ||
          (item.exchange === 'bitget' && item.mode?.endsWith('/hedge_mode'))
        ) {
          throw new Error(item.exchange + ' requires one-way mode for explicit reduce-only orders');
        }
        if (dec(item.riskNotional).gt(positive(o.maxNotional ?? '500')))
          throw new Error('Per-order notional cap exceeded');
        total = total.plus(item.riskNotional);
      }
    }
    if (action === 'flatten' && total.gt(positive(o.maxTotalNotional ?? '2000')))
      throw new Error('Total notional cap exceeded');
  }
  const event = live ? 'intent' : 'dry-run';
  if (!(await journal.record({ action, actionId, event, plan })))
    throw new Error('Action ID already consumed; inspect status');
  const receipts: Omit<JournalEntry, 'at'>[] = [];
  if (live) {
    for (const [index, item] of plan.entries()) {
      const a = adapters.find((a) => a.exchange === item.exchange)!;
      const r: Omit<JournalEntry, 'at'> = { action, actionId, event: 'receipt', index, outcome: 'unknown' };
      // Never persist raw SDK errors, request headers, or signed payloads.
      try {
        r.orderId = 'orderId' in item ? await a.cancel(item) : await a.close(item);
        r.outcome = 'acknowledged';
      } catch {}
      await journal.record(r);
      receipts.push(r);
      if (r.outcome === 'unknown') break;
    }
  }
  return { actionId, action, live, plan, receipts };
}
export const executeCancelAll = (options: PanicOptions = {}) => execute('cancel-all', options);
export const executeFlatten = (options: PanicOptions = {}) => execute('flatten', options);
