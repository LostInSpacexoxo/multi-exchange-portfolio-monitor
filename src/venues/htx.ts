import type { SpotClient,FuturesClient } from '@siebly/htx-api';
import { Book,id,instrument,mid,numbered,numberArg,pages,quantum,signed,sub,type Driver } from './common.js';
export function htx(s:SpotClient,p:FuturesClient):Driver {
  return {
    async markets() {
      const [spot,t,contracts,m]=await Promise.all([s.getMarketSymbolsSettings(),s.getTickers(),p.getLinearSwapContractInfo(),p.getLinearSwapTickers({business_type:'swap'})]);
      const mids=new Map(t.data.map(x=>[x.symbol,mid(x.bid,x.ask)]));
      const marks=new Map(m.ticks.map(x=>[x.contract_code,mid(x.bid?.[0],x.ask?.[0])]));
      return [...spot.data.filter(i=>i.state==='online').flatMap(i=>instrument('htx','spot',i.symbol,i.bc!.toUpperCase(),i.qc!.toUpperCase(),mids.get(i.symbol),
        quantum(i.pp!),quantum(i.ap!),1,i.lominoa??i.minoa,i.minov)),...contracts.data.filter(i=>i.contract_status===1 && i.contract_code.endsWith('-USDT')).flatMap(i=>instrument(
          'htx','perp',i.contract_code,i.symbol,'USDT',marks.get(i.contract_code),i.price_tick,1,i.contract_size))];
    },
    async account(markets) {
      const b=new Book('htx',markets);
      const [accounts,wallet,pos,orders]=await Promise.all([s.getAccounts(),p.getLinearSwapCrossAccountInfo(),p.getLinearSwapCrossPositions(),
        numbered(async page=>(await p.getLinearSwapCrossOpenOrders({page_index:page,page_size:50})).data.orders,50)]);
      for(const account of accounts.data.filter(x=>x.type==='spot'&&x.state==='working')) {
        const a=await s.getAccountBalance({accountId:account.id});
        a.data.list.forEach(x=>b.balance(x.currency.toUpperCase(),x.type==='trade'?x.balance:0,x.type==='trade'?0:x.balance));
        const rows=await pages(async from=>{const r=(await s.getOpenOrders({'account-id':id(account.id),size:500,from,direct:'next'})).data;return {rows:r,next:r.length===500?id(r.at(-1)?.id):undefined};});
        rows.forEach(x=>b.order('spot',x.symbol,id(x.id),x['client-order-id'],x.type.split('-')[0]!,x.type,x.price??null,x.amount!,x['filled-amount'],false,x['created-at']));
      }
      wallet.data.filter(x=>x.margin_asset==='USDT').forEach(x=>b.balance(x.margin_asset,x.withdraw_available,sub(x.margin_static,x.withdraw_available)));
      pos.data.filter(x=>x.contract_code.endsWith('-USDT')).forEach(x=>b.position(x.contract_code,signed(x.volume,x.direction),x.cost_open,x.profit_unreal,x.lever_rate,x.liquidation_price,x.position_mode+'/'+x.lever_rate));
      orders.filter(x=>x.contract_code.endsWith('-USDT')).forEach(x=>b.order('perp',x.contract_code,id(x.order_id_str??x.order_id),x.client_order_id==null?null:id(x.client_order_id),
        x.direction,x.order_price_type,x.price,x.volume,x.trade_volume,x.reduce_only===1||x.offset==='close',x.created_at));
      return b;
    },
    async cancel(o) {
      if(o.market==='spot') return id((await s.cancelOrderById({orderId:o.orderId,symbol:o.symbol})).data);
      const r=await p.cancelLinearSwapCrossOrder({contract_code:o.symbol,order_id:o.orderId});
      if(r.data.successes!==o.orderId) throw new Error('HTX cancel rejected');
      return o.orderId;
    },
    async close(o) {
      const [mode,leverage]=o.mode?.split('/')??[];
      const {data:r}=await p.submitLinearSwapCrossOrder({contract_code:o.symbol,direction:o.side,volume:numberArg(o.quantity),price:o.limitPrice,
        lever_rate:numberArg(leverage!),order_price_type:'ioc',offset:mode==='single_side'?'both':'close',reduce_only:1});
      return id(r.order_id_str??r.order_id);
    }
  };
}
