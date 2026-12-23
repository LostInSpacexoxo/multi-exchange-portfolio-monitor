import { readFile } from 'node:fs/promises';
import { exchanges,matches,type Adapter,type Exchange,type Instrument,type Market,type Side } from './model.js';
import { Book } from './venues/common.js';
interface Fixture {
  exchange:Exchange;
  instruments:Omit<Instrument,'exchange'>[];
  balances:{asset:string;free:string;locked:string}[];
  positions:{symbol:string;signedContracts:string;entryPrice:string;unrealizedPnlUsd:string;leverage:string;liquidationPrice:string}[];
  orders:{market:Market;symbol:string;orderId:string;clientOrderId:string|null;side:Side;type:string;price:string;quantity:string;filled:string;reduceOnly:boolean;createdAt:string}[];
}
export async function fixtureAdapters(path:string):Promise<Adapter[]> {
  const {venues}=JSON.parse(await readFile(path,'utf8')) as {venues:Fixture[]};
  const seen=new Set<string>();
  return venues.map(v=>{
    if(!exchanges.includes(v.exchange)||seen.has(v.exchange)) throw new Error('Invalid fixture exchange');
    seen.add(v.exchange);
    const instruments=v.instruments.map(i=>({...i,exchange:v.exchange}));
    return {exchange:v.exchange,authenticated:false,async markets(selection={}) {return instruments.filter(i=>matches(selection,i));},
      async account() {
        const b=new Book(v.exchange,instruments);
        v.balances.forEach(x=>b.balance(x.asset,x.free,x.locked));
        v.positions.forEach(x=>b.position(x.symbol,x.signedContracts,x.entryPrice,x.unrealizedPnlUsd,x.leverage,x.liquidationPrice));
        v.orders.forEach(x=>b.order(x.market,x.symbol,x.orderId,x.clientOrderId,x.side,x.type,x.price,x.quantity,x.filled,x.reduceOnly,x.createdAt));
        return b;
      },async cancel(){throw new Error('Offline fixture');},async close(){throw new Error('Offline fixture');}};
  });
}
