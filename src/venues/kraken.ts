import type { SpotClient, DerivativesClient } from '@siebly/kraken-api';
import { dec } from '../model.js';
import { Book,id,instrument,mid,numberArg,quantum,signed,sub,type Driver } from './common.js';
const aliases:Record<string,string>={XBT:'BTC',XXBT:'BTC',XETH:'ETH',ZUSD:'USD',XXDG:'DOGE',XDG:'DOGE'};
const asset=(s:string)=>aliases[s]??s;
export function kraken(s:SpotClient,p:DerivativesClient):Driver {
  return {
    async markets() {
      const [spot,t,contracts,m]=await Promise.all([s.getAssetPairs(),s.getTicker(),p.getInstruments(),p.getTickers()]);
      const ticks=new Map(m.tickers.filter(x=>x.tag==='perpetual'&&!x.suspended).map(x=>[x.symbol,x]));
      return [...Object.entries(spot.result).flatMap(([key,i])=>{
        const price=t.result[key]??t.result[i.altname];
        const [base,quote]=i.wsname?.split('/')??[i.base,i.quote];
        return instrument('kraken','spot',i.altname,asset(base!),asset(quote!),price && mid(price.b[0],price.a[0]),i.tick_size??quantum(i.pair_decimals),quantum(i.lot_decimals),1,i.ordermin,i.costmin);
      }),...contracts.instruments.filter(i=>/^PF_/i.test(i.symbol)&&i.tradeable).flatMap(i=>{
        const t=ticks.get(i.symbol);
        if(!t) return [];
        const [base,quote]=t.pair.split(':').join('/').split('/');
        return instrument('kraken','perp',i.symbol,asset(i.base??base!),i.quote??quote!,t.markPrice,i.tickSize!,quantum(i.contractValueTradePrecision!),i.contractSize!);
      })];
    },
    async account(markets) {
      const b=new Book('kraken',markets);
      const [a,f,positions,o,po]=await Promise.all([s.getExtendedBalance(),p.getAccounts(),p.getOpenPositions(),s.getOpenOrders(),p.getOpenOrders()]);
      Object.entries(a.result).forEach(([key,x])=>b.balance(asset(key),sub(x.balance,x.hold_trade),x.hold_trade));
      Object.entries(f.accounts.flex?.currencies??{}).forEach(([key,x])=>b.balance(asset(key.toUpperCase()),x.quantity,0));
      positions.openPositions.filter(x=>/^PF_/i.test(x.symbol)).forEach(x=>b.position(x.symbol,signed(x.size,x.side),x.price,null,x.maxFixedLeverage));
      Object.entries(o.result.open).forEach(([key,x])=>b.order('spot',x.descr.pair,key,x.cl_ord_id,x.descr.type,x.descr.ordertype,x.descr.price,x.vol,x.vol_exec,x.reduce_only??false,x.opentm*1000));
      po.openOrders.filter(x=>/^PF_/i.test(x.symbol)).forEach(x=>b.order('perp',x.symbol,x.order_id,x.cliOrdId,x.side,x.orderType,x.limitPrice??null,
        dec(x.filledSize).plus(x.unfilledSize!).toFixed(),x.filledSize,x.reduceOnly,x.receivedTime));
      return b;
    },
    async cancel(o) {
      if(o.market==='spot') {
        const r=await s.cancelOrder({txid:o.orderId});
        if(r.result.count!==1) throw new Error('Kraken cancel rejected');
      } else if((await p.cancelOrder({order_id:o.orderId})).cancelStatus.status!=='cancelled') throw new Error('Kraken cancel rejected');
      return o.orderId;
    },
    async close(o) {
      const {sendStatus:r}=await p.submitOrder({symbol:o.symbol,side:o.side,orderType:'ioc',limitPrice:numberArg(o.limitPrice),size:numberArg(o.quantity),reduceOnly:true});
      if(!['placed','partiallyFilled','filled','cancelled'].includes(r.status)) throw new Error('Kraken order rejected');
      return id(r.order_id);
    }
  };
}
