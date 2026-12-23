import type { MainClient, USDMClient } from 'binance';
import { Book, id, instrument, mid, numberArg, sub, type Driver } from './common.js';

export function binance(spot: MainClient, perp: USDMClient): Driver {
  return {
    async markets() {
      const [s,p,books,marks] = await Promise.all([spot.getExchangeInfo(),perp.getExchangeInfo(),spot.getSymbolOrderBookTicker(),perp.getMarkPrice()]);
      const prices = new Map((Array.isArray(books)?books:[books]).map(b=>[b.symbol,mid(b.bidPrice,b.askPrice)]));
      const mark = new Map(marks.map(m=>[m.symbol,m.markPrice]));
      return [...s.symbols,...p.symbols].flatMap(i=>{
        const futures = 'contractType' in i;
        if (i.status !== 'TRADING' || (futures && (i.contractType!=='PERPETUAL' || i.marginAsset!=='USDT'))) return [];
        const price = i.filters.find(f=>f.filterType==='PRICE_FILTER');
        const lot = i.filters.find(f=>f.filterType==='LOT_SIZE');
        const min = i.filters.find(f=>f.filterType==='NOTIONAL' || f.filterType==='MIN_NOTIONAL');
        if (!price || !lot) return [];
        return instrument('binance',futures?'perp':'spot',i.symbol,i.baseAsset,i.quoteAsset,futures?mark.get(i.symbol):prices.get(i.symbol),
          price.tickSize,lot.stepSize,1,lot.minQty,min && 'notional' in min ? min.notional : min?.minNotional);
      });
    },
    async account(markets) {
      const book = new Book('binance',markets);
      const [a,b,p,s,f] = await Promise.all([spot.getAccountInformation(),perp.getBalance(),perp.getPositions(),spot.getOpenOrders(),perp.getAllOpenOrders()]);
      a.balances.forEach(x=>book.balance(x.asset,x.free,x.locked));
      b.forEach(x=>book.balance(x.asset,x.availableBalance,sub(x.balance,x.availableBalance)));
      p.filter(x=>x.symbol.endsWith('USDT')).forEach(x=>book.position(x.symbol,x.positionAmt,x.entryPrice,x.unRealizedProfit,x.leverage,x.liquidationPrice,x.positionSide));
      s.forEach(x=>book.order('spot',x.symbol,x.orderId,x.clientOrderId,x.side,x.type,x.price,x.origQty,x.executedQty,false,x.time));
      f.filter(x=>x.symbol.endsWith('USDT')).forEach(x=>book.order('perp',x.symbol,x.orderId,x.clientOrderId,x.side,x.type,x.price,x.origQty,x.executedQty,x.reduceOnly,x.time));
      return book;
    },
    async cancel(o) { return id((await (o.market==='spot'?spot:perp).cancelOrder({symbol:o.symbol,orderId:numberArg(o.orderId)})).orderId); },
    async close(o) {
      if (o.mode && o.mode!=='BOTH') throw new Error('Reduce-only requires one-way mode');
      return id((await perp.submitNewOrder({symbol:o.symbol,side:o.side==='buy'?'BUY':'SELL',type:'LIMIT',timeInForce:'IOC',
        price:numberArg(o.limitPrice),quantity:numberArg(o.quantity),reduceOnly:'true'})).orderId);
    }
  };
}
