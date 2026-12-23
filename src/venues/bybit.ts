import type { RestClientV5 } from 'bybit-api';
import { Book,id,instrument,mid,pages,signed,sub,type Driver } from './common.js';
function result<T>(r:{retCode:number;result:T}) {
  if(r.retCode!==0) throw new Error('Bybit request rejected');
  return r.result;
}
export function bybit(c:RestClientV5):Driver {
  return {
    async markets() {
      const [spot,linear,st,pt]=await Promise.all([c.getInstrumentsInfo({category:'spot'}),
        pages(async cursor=>{const r=result(await c.getInstrumentsInfo({category:'linear',cursor}));return {rows:r.list,next:r.nextPageCursor};}),
        c.getTickers({category:'spot'}),c.getTickers({category:'linear'})]);
      const mids=new Map(result(st).list.map(x=>[x.symbol,mid(x.bid1Price,x.ask1Price)]));
      const marks=new Map(result(pt).list.map(x=>[x.symbol,x.markPrice]));
      return [...result(spot).list.filter(i=>i.status==='Trading').flatMap(i=>instrument('bybit','spot',i.symbol,i.baseCoin,i.quoteCoin,mids.get(i.symbol),
        i.priceFilter.tickSize,i.lotSizeFilter.basePrecision,1,i.lotSizeFilter.minOrderQty,i.lotSizeFilter.minOrderAmt)),
        ...linear.filter(i=>i.status==='Trading' && i.contractType==='LinearPerpetual' && i.settleCoin==='USDT').flatMap(i=>instrument('bybit','perp',i.symbol,
          i.baseCoin,i.quoteCoin,marks.get(i.symbol),i.priceFilter.tickSize,i.lotSizeFilter.qtyStep,1,i.lotSizeFilter.minOrderQty,i.lotSizeFilter.minNotionalValue))];
    },
    async account(markets) {
      const b=new Book('bybit',markets);
      const wallet=result(await c.getWalletBalance({accountType:'UNIFIED'}));
      wallet.list.flatMap(x=>x.coin).forEach(x=>b.balance(x.coin,sub(x.walletBalance,x.locked||0),x.locked||0));
      const positions=await pages(async cursor=>{const r=result(await c.getPositionInfo({category:'linear',settleCoin:'USDT',cursor}));return {rows:r.list,next:r.nextPageCursor};});
      positions.filter(x=>x.side==='Buy'||x.side==='Sell').forEach(x=>b.position(x.symbol,signed(x.size,x.side),x.avgPrice,x.unrealisedPnl,x.leverage,x.liqPrice,String(x.positionIdx)));
      for(const category of ['spot','linear'] as const) {
        const orders=await pages(async cursor=>{const r=result(await c.getActiveOrders({category,settleCoin:category==='linear'?'USDT':undefined,cursor}));return {rows:r.list,next:r.nextPageCursor};});
        orders.forEach(x=>b.order(category==='spot'?'spot':'perp',x.symbol,x.orderId,x.orderLinkId,x.side,x.orderType,x.price,x.qty,x.cumExecQty||0,x.reduceOnly,x.createdTime));
      }
      return b;
    },
    async cancel(o) {return id(result(await c.cancelOrder({category:o.market==='spot'?'spot':'linear',symbol:o.symbol,orderId:o.orderId})).orderId);},
    async close(o) {return id(result(await c.submitOrder({category:'linear',symbol:o.symbol,side:o.side==='buy'?'Buy':'Sell',orderType:'Limit',timeInForce:'IOC',
      positionIdx:o.mode==='1'?1:o.mode==='2'?2:0,reduceOnly:true,qty:o.quantity,price:o.limitPrice})).orderId);}
  };
}
