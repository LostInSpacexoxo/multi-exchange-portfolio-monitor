import type { RestClient } from 'gateio-api';
import { dec } from '../model.js';
import { Book, abs, id, instrument, mid, numbered, numberArg, quantum, signed, sub, type Driver } from './common.js';
const settle = 'usdt' as const;
export function gateio(c: RestClient): Driver {
  return {
    async markets() {
      const [pairs,tickers,contracts] = await Promise.all([c.getSpotCurrencyPairs(),c.getSpotTicker(),
        numbered(page=>c.getFuturesContracts({settle,limit:100,offset:(page-1)*100}),100)]);
      const prices = new Map(tickers.map(t=>[t.currency_pair,mid(t.highest_bid,t.lowest_ask)]));
      return [...pairs.filter(i=>i.trade_status==='tradable').flatMap(i=>instrument('gateio','spot',id(i.id),id(i.base),id(i.quote),
        prices.get(id(i.id)),quantum(i.precision!),quantum(i.amount_precision!),1,i.min_base_amount,i.min_quote_amount)),
        ...contracts.filter(i=>i.type==='direct' && !i.in_delisting).flatMap(i=>instrument('gateio','perp',id(i.name),id(i.name).split('_')[0]!,
          'USDT',i.mark_price,i.order_price_round!,i.enable_decimal?i.order_size_min!:1,i.quanto_multiplier!,i.order_size_min))];
    },
    async account(markets) {
      const b=new Book('gateio',markets);
      const [spot,fut,positions,groups,orders] = await Promise.all([c.getSpotAccounts(),c.getFuturesAccount({settle}),
        numbered(page=>c.getFuturesPositions({settle,holding:true,limit:100,offset:(page-1)*100}),100),
        c.getSpotOpenOrders({account:'spot',limit:100}),numbered(page=>c.getFuturesOrders({settle,status:'open',limit:100,offset:(page-1)*100}),100)]);
      spot.forEach(x=>b.balance(id(x.currency),x.available!,x.locked!));
      b.balance(fut.currency,fut.available,sub(fut.total,fut.available));
      positions.forEach(x=>b.position(id(x.contract),x.size!,x.entry_price!,x.unrealised_pnl,x.leverage,x.liq_price,x.mode));
      for (const g of groups) {
        const list=g.total>g.orders.length ? await numbered(page=>c.getSpotOrders({currency_pair:g.currency_pair,status:'open',page,limit:100}),100):g.orders;
        list.forEach(x=>b.order('spot',x.currency_pair,id(x.id),x.text,x.side,x.type??'limit',x.price??null,x.amount,x.filled_amount??sub(x.amount,x.left!),false,x.create_time_ms));
      }
      orders.forEach(x=>b.order('perp',x.contract,id(x.id),x.text,dec(x.size).gt(0)?'buy':'sell','limit',x.price??null,abs(x.size),
        sub(abs(x.size),abs(x.left!)),x.is_reduce_only??x.reduce_only??false,x.create_time && x.create_time*1000));
      return b;
    },
    async cancel(o) {return id((await (o.market==='spot'?c.cancelSpotOrder({order_id:o.orderId,currency_pair:o.symbol}):c.cancelFuturesOrder({settle,order_id:o.orderId}))).id);},
    async close(o) {return id((await c.submitFuturesOrder({settle,contract:o.symbol,size:numberArg(signed(o.quantity,o.side)),price:o.limitPrice,tif:'ioc',reduce_only:true})).id);}
  };
}
