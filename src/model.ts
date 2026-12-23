import { Decimal } from 'decimal.js';

export const exchanges = [
  'gateio',
  'kucoin',
  'coinbase',
  'hyperliquid',
  'kraken',
  'htx',
  'binance',
  'bybit',
  'okx',
  'bitget',
] as const;
export type Exchange = (typeof exchanges)[number];
export type Market = 'spot' | 'perp';
export type Side = 'buy' | 'sell';
export type Numeric = string | number;
export const D = Decimal.clone({ precision: 60 });
export function dec(n: Numeric) {
  const d = new D(n);
  if (!d.isFinite()) throw new Error('Invalid finite decimal');
  return d;
}
export function positive(n: Numeric) {
  const d = dec(n);
  if (!d.gt(0)) throw new Error('Expected a positive decimal');
  return d;
}
export const usdQuote = (q: string) => ['USD', 'USDT', 'USDC'].includes(q);
export interface Instrument {
  exchange: Exchange;
  market: Market;
  symbol: string;
  base: string;
  quote: string;
  price: string;
  tick: string;
  step: string;
  multiplier: string;
  minSize: string;
  minNotional: string;
  /** Optional venue-specific instrument key and price-dependent tick bands. */
  assetId?: number;
  ticks?: { above: string; tick: string }[];
  significantFigures?: number;
}
export interface Balance {
  exchange: Exchange;
  asset: string;
  free: string;
  locked: string;
  total: string;
  usdValue: string | null;
}
export interface Position {
  exchange: Exchange;
  symbol: string;
  base: string;
  side: 'long' | 'short';
  contracts: string;
  baseSize: string;
  entryPrice: string;
  markPrice: string;
  notionalUsd: string;
  unrealizedPnlUsd: string;
  leverage: string | null;
  liquidationPrice: string | null;
  mode?: string;
}
export interface OpenOrder {
  exchange: Exchange;
  market: Market;
  symbol: string;
  orderId: string;
  clientOrderId: string | null;
  side: Side;
  type: string;
  price: string | null;
  quantity: string;
  filled: string;
  remaining: string;
  quantityUnit: 'base' | 'quote' | 'contracts';
  reduceOnly: boolean;
  createdAt: string | null;
  marginMode?: 'isolated' | 'cross';
}
export interface Account {
  balances: Balance[];
  positions: Position[];
  orders: OpenOrder[];
}
export interface Selection {
  exchanges?: readonly Exchange[];
  symbols?: readonly string[];
  markets?: readonly Market[];
}
export type Cancel = Pick<
  OpenOrder,
  'exchange' | 'market' | 'symbol' | 'orderId' | 'clientOrderId' | 'marginMode'
> & { assetId?: number };
export interface Close {
  exchange: Exchange;
  market: 'perp';
  symbol: string;
  positionSize: string;
  side: Side;
  quantity: string;
  limitPrice: string;
  estimatedNotional: string;
  riskNotional: string;
  reduceOnly: true;
  timeInForce: 'IOC';
  mode?: string;
  assetId?: number;
}
export interface Adapter {
  exchange: Exchange;
  authenticated: boolean;
  canRead?: boolean;
  markets(selection?: Selection): Promise<Instrument[]>;
  account(instruments: Instrument[]): Promise<Account>;
  cancel(order: Cancel): Promise<string>;
  close(order: Close): Promise<string>;
}
export interface Exposure {
  base: string;
  netBase: string;
  grossBase: string;
  netUsd: string | null;
  grossUsd: string | null;
}
export interface Snapshot extends Account {
  asOf: string;
  instruments: Instrument[];
  exposure: Exposure[];
  totalEquityUsd: string | null;
  totalUnrealizedPnlUsd: string;
  status: { exchange: Exchange; ok: boolean; error?: string }[];
}
export function matches(
  selection: Selection,
  item: { exchange: Exchange; symbol: string; base?: string; market: Market },
) {
  return (
    (!selection.exchanges || selection.exchanges.includes(item.exchange)) &&
    (!selection.markets || selection.markets.includes(item.market)) &&
    (!selection.symbols ||
      selection.symbols.some(
        (s) => s.toUpperCase() === item.symbol.toUpperCase() || s.toUpperCase() === item.base?.toUpperCase(),
      ))
  );
}
