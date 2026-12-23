import type { RestClientV2 } from 'bitget-api';
import { dec } from '../model.js';
import { Book,id,instrument,mid,pages,quantum,signed,sub,type Driver } from './common.js';
const productType='USDT-FUTURES' as const;
function data<T>(r:{code:string;data:T}) {if(r.code!=='00000') throw new Error('Bitget request rejected'); return r.data;}
export function bitget(c:RestClientV2):Driver {
  return {
    async markets() {
      const [s,p,t,m]=await Promise.all([c.getSpotSymbolInfo(),c.getFuturesContractConfig({productType}),c.getSpotTicker(),c.getFuturesAllTickers({productType})]);
      const mids=new Map(data(t).map(x=>[x.symbol,mid(x.bidPr,x.askPr)]));
      const marks=new Map(data(m).map(x=>[x.symbol,x.markPrice]));
      return [...data(s).filter(i=>i.status==='online').flatMap(i=>instrument('bitget','spot',i.symbol,i.baseCoin,i.quoteCoin,mids.get(i.symbol),quantum(i.pricePrecision),
        quantum(i.quantityPrecision),1,i.minTradeAmount,i.minTradeUSDT)),...data(p).filter(i=>i.symbolType==='perpetual' && i.symbolStatus==='normal').flatMap(i=>instrument('bitget','perp',i.symbol,
          i.baseCoin,i.quoteCoin,marks.get(i.symbol),dec(i.priceEndStep).times(quantum(i.pricePlace)).toFixed(),i.sizeMultiplier,1,i.minTradeNum,i.minTradeUSDT))];
    },
    async account(markets) {
      const b=new Book('bitget',markets);
      const [assets,wallet,positions]=await Promise.all([c.getSpotAccountAssets(),c.getFuturesAccountAssets({productType}),c.getFuturesPositions({productType,marginCoin:'USDT'})]);
      data(assets).forEach(x=>b.balance(x.coin,x.available,dec(x.frozen).plus(x.locked).toFixed()));
      data(wallet).forEach(x=>b.balance(x.marginCoin,x.available,sub(sub(x.accountEquity,x.unrealizedPL),x.available)));
      data(positions).forEach(x=>b.position(x.symbol,signed(x.total,x.holdSide),x.openPriceAvg,x.unrealizedPL,x.leverage,x.liquidationPrice,x.marginMode+'/'+x.posMode));
      const spot=await pages(async idLessThan=>{const rows=data(await c.getSpotOpenOrders({idLessThan,limit:'100'}));return {rows,next:rows.length===100?rows.at(-1)?.orderId:undefined};});
      spot.forEach(x=>b.order('spot',x.symbol,x.orderId,x.clientOid,x.side,x.orderType,x.priceAvg,x.size,x.baseVolume||0,false,x.cTime));
      const futures=await pages(async idLessThan=>{const r=data(await c.getFuturesOpenOrders({productType,idLessThan,limit:'100'}));const rows=r.entrustedList??[];return {rows,next:rows.length===100?r.endId:undefined};});
      futures.forEach(x=>b.order('perp',x.symbol,x.orderId,x.clientOid,x.side,x.orderType,x.price,x.size,x.baseVolume||0,(x as typeof x & {reduceOnly?:string}).reduceOnly==='YES'||x.tradeSide==='close',x.cTime));
      return b;
    },
    async cancel(o) {
      const r=o.market==='spot'?await c.spotCancelOrder({symbol:o.symbol,orderId:o.orderId}):await c.futuresCancelOrder({productType,symbol:o.symbol,orderId:o.orderId});
      return id(data(r).orderId);
    },
    async close(o) {
      const [margin,mode]=o.mode?.split('/')??[];
      if(mode==='hedge_mode') throw new Error('Reduce-only requires one-way mode');
      return id(data(await c.futuresSubmitOrder({productType,marginCoin:'USDT',symbol:o.symbol,marginMode:margin==='isolated'?'isolated':'crossed',
        side:o.side,orderType:'limit',force:'ioc',reduceOnly:'YES',size:o.quantity,price:o.limitPrice})).orderId);
    }
  };
}
