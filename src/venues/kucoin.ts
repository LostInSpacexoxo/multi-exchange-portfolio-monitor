import type { SpotClient,FuturesClient } from 'kucoin-api';
import { randomUUID } from 'node:crypto';
import { Book,id,instrument,mid,numberArg,numbered,sub,type Driver } from './common.js';
export function kucoin(s:SpotClient,p:FuturesClient):Driver {
  return {
    async markets() {
      const [spot,tickers,contracts]=await Promise.all([s.getSymbols(),s.getTickers(),p.getSymbols()]);
      const prices=new Map((tickers.data.ticker as unknown as {symbol:string;buy:string;sell:string}[]).map(t=>[t.symbol,mid(t.buy,t.sell)]));
      return [...spot.data.filter(i=>i.enableTrading).flatMap(i=>instrument('kucoin','spot',i.symbol,i.baseCurrency,i.quoteCurrency,prices.get(i.symbol),
        i.priceIncrement,i.baseIncrement,1,i.baseMinSize,i.minFunds)),...contracts.data.filter(i=>!i.isInverse && i.settleCurrency==='USDT' && !i.expireDate)
        .flatMap(i=>instrument('kucoin','perp',i.symbol,i.baseCurrency==='XBT'?'BTC':i.baseCurrency,i.quoteCurrency,i.markPrice,i.tickSize,i.lotSize,i.multiplier))];
    },
    async account(markets) {
      const b=new Book('kucoin',markets);
      const [balances,futures,positions,symbols,orders]=await Promise.all([s.getBalances(),p.getBalance({currency:'USDT'}),p.getPositions({currency:'USDT'}),
        s.getHFActiveSymbols(),numbered(async page=>(await p.getOrders({status:'active',currentPage:page,pageSize:50} as Parameters<FuturesClient['getOrders']>[0])).data.items,50)]);
      balances.data.filter(x=>x.type==='trade'||x.type==='main').forEach(x=>b.balance(x.currency,x.available,x.holds));
      const f=futures.data;
      b.balance(f.currency,f.availableBalance,sub(sub(f.accountEquity,f.unrealisedPNL),f.availableBalance));
      positions.data.forEach(x=>b.position(x.symbol,x.currentQty,x.avgEntryPrice,x.unrealisedPnl,x.leverage,x.liquidationPrice,x.marginMode));
      for(const symbol of symbols.data.symbols) {
        const rows=await numbered(async page=>(await s.getHFActiveOrdersPaginated({symbol,pageNum:page,pageSize:100})).data.items,100);
        rows.forEach(x=>b.order('spot',symbol,x.id,x.clientOid,x.side,x.type,x.price,x.size,x.dealSize,false,x.createdAt));
      }
      orders.filter(x=>x.settleCurrency==='USDT').forEach(x=>b.order('perp',x.symbol,x.id,x.clientOid,x.side,x.type,x.price,x.size,x.dealSize,x.reduceOnly,x.createdAt));
      return b;
    },
    async cancel(o) {
      if(o.market==='spot') return id((await s.cancelHFOrder({orderId:o.orderId,symbol:o.symbol})).data.orderId);
      return id((await p.cancelOrderById({orderId:o.orderId})).data.cancelledOrderIds[0]);
    },
    async close(o) {return id((await p.submitOrder({clientOid:randomUUID(),symbol:o.symbol,side:o.side,size:numberArg(o.quantity),price:o.limitPrice,
      marginMode:o.mode==='ISOLATED'?'ISOLATED':'CROSS',type:'limit',reduceOnly:true,timeInForce:'IOC'})).data.orderId);}
  };
}
