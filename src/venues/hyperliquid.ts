import type { RestClient } from '@siebly/hyperliquid-api';
import { dec } from '../model.js';
import { Book,id,instrument,numberArg,quantum,sub,type Driver } from './common.js';
export function hyperliquid(c:RestClient):Driver {
  return {
    async markets() {
      const [[s,sc],[p,pc]]=await Promise.all([c.getSpotAssetContexts(),c.getPerpAssetContexts()]);
      const tokens=new Map(s.tokens.map(t=>[t.index,t]));
      const prices=new Map(sc.map(t=>[t.coin,t.midPx??t.markPx]));
      return [...s.universe.flatMap(i=>{
        const base=tokens.get(i.tokens[0])!, quote=tokens.get(i.tokens[1])!;
        return instrument('hyperliquid','spot',i.name,base.name,quote.name,prices.get(i.name),quantum(8-base.szDecimals),quantum(base.szDecimals),1,0,10)
          .map(m=>({...m,assetId:10000+i.index,significantFigures:5}));
      }),...p.universe.flatMap((i,index)=>i.isDelisted?[]:instrument('hyperliquid','perp',i.name,i.name,'USDC',pc[index]?.markPx,quantum(6-i.szDecimals),
        quantum(i.szDecimals),1,0,10).map(m=>({...m,assetId:index,significantFigures:5})))];
    },
    async account(markets) {
      const b=new Book('hyperliquid',markets);
      const [{spot,perp},orders,mode]=await Promise.all([c.getBalances(),c.getFrontendOpenOrders(),c.getUserAbstraction()]);
      spot.balances.forEach(x=>b.balance(x.coin,sub(x.total,x.hold),x.hold));
      let pnl=dec(0);
      perp.assetPositions.forEach(({position:x})=>{
        b.position(x.coin,x.szi,x.entryPx!,x.unrealizedPnl,x.leverage.value,x.liquidationPx);
        pnl=pnl.plus(x.unrealizedPnl);
      });
      if(mode!=='unifiedAccount' && mode!=='portfolioMargin') b.balance('USDC',perp.withdrawable,dec(perp.marginSummary.accountValue).minus(pnl).minus(perp.withdrawable).toFixed());
      orders.forEach(x=>{
        const market=markets.find(i=>i.symbol===x.coin)?.market;
        if(!market) throw new Error('Unrecognized Hyperliquid order instrument');
        b.order(market,x.coin,id(x.oid),x.cloid,x.side,x.orderType,x.limitPx,x.origSz,sub(x.origSz,x.sz),x.reduceOnly,x.timestamp);
      });
      return b;
    },
    async cancel(o) {
      const r=await c.cancelOrders({cancels:[{a:o.assetId??o.symbol,o:numberArg(o.orderId)}]});
      if(r.status!=='ok'||r.response.data.statuses[0]!=='success') throw new Error('Hyperliquid cancel rejected');
      return o.orderId;
    },
    async close(o) {
      const r=await c.submitLimitOrder({symbol:o.assetId??o.symbol,side:o.side,size:o.quantity,price:o.limitPrice,timeInForce:'IOC',reduceOnly:true});
      const status=r.status==='ok' && r.response.data.statuses[0];
      if(!status || !('filled' in status || 'resting' in status)) throw new Error('Hyperliquid order rejected');
      return id('filled' in status?status.filled.oid:status.resting.oid);
    }
  };
}
