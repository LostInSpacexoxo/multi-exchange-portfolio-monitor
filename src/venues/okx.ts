import type { RestClient } from 'okx-api';
import { dec } from '../model.js';
import { Book,id,instrument,mid,pages,signed,sub,type Driver } from './common.js';
function receipt(rows:{sCode:string;ordId:string}[]) {
  if(rows[0]?.sCode!=='0') throw new Error('OKX request rejected');
  return id(rows[0].ordId);
}
export function okx(c:RestClient):Driver {
  return {
    async markets() {
      const [s,p,t,m]=await Promise.all([c.getInstruments({instType:'SPOT'}),c.getInstruments({instType:'SWAP'}),c.getTickers({instType:'SPOT'}),c.getMarkPrice({instType:'SWAP'})]);
      const mids=new Map(t.map(x=>[x.instId,mid(x.bidPx,x.askPx)]));
      const marks=new Map((m as {instId:string;markPx:string}[]).map(x=>[x.instId,x.markPx]));
      return [...s.filter(i=>i.state==='live').flatMap(i=>instrument('okx','spot',i.instId,i.baseCcy,i.quoteCcy,mids.get(i.instId),i.tickSz,i.lotSz,1,i.minSz)),
        ...p.filter(i=>i.state==='live' && i.ctType==='linear' && i.settleCcy==='USDT').flatMap(i=>instrument('okx','perp',i.instId,i.ctValCcy,i.settleCcy,
          marks.get(i.instId),i.tickSz,i.lotSz,dec(i.ctVal).times(i.ctMult||1).toFixed(),i.minSz))];
    },
    async account(markets) {
      const b=new Book('okx',markets);
      const [wallet,positions]=await Promise.all([c.getBalance(),c.getPositions({instType:'SWAP'})]);
      wallet.flatMap(x=>x.details).forEach(x=>b.balance(x.ccy,x.availBal||0,sub(x.cashBal,x.availBal||0)));
      positions.filter(x=>x.instId.endsWith('-USDT-SWAP')).forEach(x=>b.position(x.instId,x.posSide==='net'?x.pos:signed(x.pos,x.posSide),x.avgPx,x.upl,x.lever,x.liqPx,x.mgnMode+'/'+x.posSide));
      for(const instType of ['SPOT','SWAP'] as const) {
        const orders=await pages(async after=>{const rows=await c.getOrderList({instType,after,limit:'100'});return {rows,next:rows.length===100?rows.at(-1)?.ordId:undefined};});
        orders.filter(x=>instType==='SPOT'||x.instId.endsWith('-USDT-SWAP')).forEach(x=>b.order(instType==='SPOT'?'spot':'perp',x.instId,x.ordId,x.clOrdId,x.side,x.ordType,x.px,x.sz,x.accFillSz,String(x.reduceOnly)==='true',x.cTime));
      }
      return b;
    },
    async cancel(o) {return receipt(await c.cancelOrder({instId:o.symbol,ordId:o.orderId}));},
    async close(o) {
      const [margin,pos]=o.mode?.split('/')??[];
      return receipt(await c.submitOrder({instId:o.symbol,tdMode:margin==='isolated'?'isolated':'cross',posSide:pos==='long'||pos==='short'?pos:'net',
        side:o.side,ordType:'ioc',sz:o.quantity,px:o.limitPrice,reduceOnly:true}));
    }
  };
}
