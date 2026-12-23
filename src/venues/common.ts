import { dec, D, positive, usdQuote, type Account, type Exchange, type Instrument, type Market, type Numeric, type Side } from '../model.js';

export const quantum = (places: Numeric) => new D(10).pow(dec(places).neg()).toFixed();
export function mid(bid?: Numeric | null, ask?: Numeric | null) {
  if (bid == null || ask == null || !dec(bid || 0).gt(0) || !dec(ask || 0).gt(0)) return undefined;
  return dec(bid).plus(ask).div(2).toFixed();
}
export const abs = (n: Numeric) => dec(n).abs().toFixed();
export const sub = (a: Numeric,b: Numeric) => dec(a).minus(b).toFixed();
export function numberArg(n: string) {
  const v = Number(n);
  if (!Number.isFinite(v) || !dec(n).eq(String(v)) || (Number.isInteger(v) && !Number.isSafeInteger(v))) throw new Error('SDK numeric argument exceeds supported precision');
  return v;
}
export function id(v: unknown) {
  if ((typeof v !== 'string' || !v.length) && (typeof v !== 'number' || !Number.isSafeInteger(v))) throw new Error('Missing or unsafe exchange identifier');
  return String(v);
}
export function side(v: string): Side {
  if (/^(buy|long|b)$/i.test(v)) return 'buy';
  if (/^(sell|short|a)$/i.test(v)) return 'sell';
  throw new Error('Invalid side');
}
export function instrument(exchange: Exchange, market: Market, symbol: string, base: string, quote: string,
  price: Numeric | null | undefined, tick: Numeric, step: Numeric, multiplier: Numeric = 1, minSize: Numeric = step, minNotional: Numeric = 0): Instrument[] {
  if (!usdQuote(quote) || price == null || price === '' || !dec(price).gt(0)) return [];
  return [{exchange, market, symbol, base, quote, price: positive(price).toFixed(), tick: positive(tick).toFixed(),
    step: positive(step).toFixed(), multiplier: positive(multiplier).toFixed(), minSize: dec(minSize).toFixed(), minNotional: dec(minNotional).toFixed()}];
}
const optional = (n?: Numeric | null) => n == null || n === '' ? null : dec(n).toFixed();
export class Book implements Account {
  balances: Account['balances'] = [];
  positions: Account['positions'] = [];
  orders: Account['orders'] = [];
  private index: Map<string,Instrument>;
  constructor(readonly exchange: Exchange, readonly instruments: Instrument[]) {
    this.index = new Map(instruments.map(i => [i.market + ':' + i.symbol, i]));
  }
  balance(asset: string, free: Numeric, locked: Numeric) {
    const total = dec(free).plus(locked);
    if (total.isZero()) return;
    const px = usdQuote(asset) ? '1' : this.instruments.find(i=>i.market==='spot' && i.base===asset)?.price;
    this.balances.push({exchange:this.exchange,asset,free:dec(free).toFixed(),locked:dec(locked).toFixed(),
      total:total.toFixed(),usdValue:px ? total.times(px).toFixed() : null});
  }
  position(symbol: string, signedSize: Numeric, entry: Numeric, pnl?: Numeric | null, leverage?: Numeric | null, liquidation?: Numeric | null, mode?: string) {
    const signed = dec(signedSize);
    if (signed.isZero()) return;
    const i = this.index.get('perp:'+symbol);
    if (!i) throw new Error('Missing public position rules');
    const baseSize = signed.abs().times(i.multiplier);
    this.positions.push({exchange:this.exchange,symbol,base:i.base,side:signed.gt(0)?'long':'short',
      contracts:signed.abs().toFixed(),baseSize:baseSize.toFixed(),entryPrice:dec(entry).toFixed(),markPrice:i.price,
      notionalUsd:baseSize.times(i.price).toFixed(),unrealizedPnlUsd:optional(pnl) ?? dec(i.price).minus(entry).times(signed).times(i.multiplier).toFixed(),
      leverage:optional(leverage),liquidationPrice:optional(liquidation),mode});
  }
  order(market: Market, symbol: string, orderId: Numeric, clientId: string | null | undefined, direction: string,
    type: string, price: Numeric | null, quantity: Numeric, filled: Numeric, reduceOnly: boolean, time?: Numeric | null) {
    const remaining = dec(quantity).minus(filled);
    if (remaining.lt(0) || dec(filled).lt(0)) throw new Error('Invalid order quantities');
    this.orders.push({exchange:this.exchange,market,symbol,orderId:id(orderId),clientOrderId:clientId || null,
      side:side(direction),type,price:optional(price),quantity:dec(quantity).toFixed(),filled:dec(filled).toFixed(),
      remaining:remaining.toFixed(),reduceOnly,createdAt:time == null ? null : new Date(/^\d+(\.\d+)?$/.test(String(time)) ? Number(time) : time).toISOString()});
  }
}
export function signed(quantity: Numeric, direction: string) {
  return dec(quantity).abs().times(side(direction)==='buy'?1:-1).toFixed();
}
export async function pages<T>(read: (cursor?: string)=>Promise<{rows:T[]; next?:string}>) {
  const result:T[] = [], seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    result.push(...page.rows);
    cursor = page.next;
    if (cursor && seen.has(cursor)) throw new Error('Repeated pagination cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return result;
}
export async function numbered<T>(read:(page:number)=>Promise<T[]>, limit:number) {
  return pages<T>(async cursor => {
    const page = Number(cursor ?? 1);
    const rows = await read(page);
    return {rows,next:rows.length>=limit ? String(page+1) : undefined};
  });
}
export type Driver = Pick<import('../model.js').Adapter,'markets'|'account'|'cancel'|'close'>;
