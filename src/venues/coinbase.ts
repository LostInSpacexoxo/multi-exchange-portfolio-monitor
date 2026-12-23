import type { CBAdvancedTradeClient,CBAdvancedTradeGlobalClient } from 'coinbase-api';
import { dec } from '../model.js';
import { Book,id,instrument,numberArg,numbered,pages,signed,sub,type Driver } from './common.js';
const currency='USDC';
export function coinbase(s:CBAdvancedTradeClient,p:CBAdvancedTradeGlobalClient):Driver {
  return {
    async markets() {
      const [spot,contracts,tickers]=await Promise.all([numbered(async page=>(await s.getPublicProducts({product_type:'SPOT',limit:250,offset:(page-1)*250})).products,250),
        p.getInstruments({currency,kind:'future'}),p.getBookSummaryByCurrency({currency,kind:'future'})]);
      const marks=new Map(tickers.map(x=>[x.instrument_name,x.mark_price]));
      return [...spot.filter(i=>!i.trading_disabled&&!i.is_disabled).flatMap(i=>instrument('coinbase','spot',i.product_id,i.base_currency_id,i.quote_currency_id,
        i.mid_market_price,i.price_increment||i.quote_increment,i.base_increment,1,i.base_min_size,i.quote_min_size)),
        ...contracts.filter(i=>i.is_active&&i.instrument_type==='linear'&&i.settlement_currency===currency&&i.settlement_period==='perpetual').flatMap(i=>{
          const rules=instrument('coinbase','perp',i.instrument_name,i.base_currency,currency,marks.get(i.instrument_name),i.tick_size,
            dec(i.qty_tick_size??i.contract_size).div(i.contract_size).toFixed(),i.contract_size,dec(i.min_trade_amount).div(i.contract_size).toFixed());
          const bands=i.tick_size_steps;
          const ticks=(Array.isArray(bands)?bands:bands?[bands]:[]).map(b=>({above:dec(b.above_price).toFixed(),tick:dec(b.tick_size).toFixed()}));
          return rules.map(m=>({...m,ticks}));
        })];
    },
    async account(markets) {
      const b=new Book('coinbase',markets);
      const [accounts,wallet,positions,orders,futures]=await Promise.all([
        pages(async cursor=>{const r=await s.getAccounts({cursor,limit:250});return {rows:r.accounts,next:r.has_next?id(r.cursor):undefined};}),
        p.getAccountSummary({currency}),p.getPositions({currency,kind:'future'}),
        pages(async cursor=>{const r=await s.getOrders({product_type:'SPOT',order_status:['OPEN'],cursor});return {rows:r.orders,next:r.has_next?id(r.cursor):undefined};}),
        p.getOpenOrdersByCurrency({currency,kind:'future'})]);
      accounts.forEach(x=>b.balance(x.currency,x.available_balance.value,x.hold.value));
      b.balance(currency,wallet.available_funds,sub(wallet.balance,wallet.available_funds));
      const rule=(symbol:string)=>{
        const i=markets.find(m=>m.market==='perp'&&m.symbol===symbol);
        if(!i) throw new Error('Missing Coinbase perpetual rules');
        return i;
      };
      positions.filter(x=>x.instrument_name.endsWith('_USDC-PERPETUAL')&&x.direction!=='zero').forEach(x=>b.position(x.instrument_name,
        signed(dec(x.size_currency!).div(rule(x.instrument_name).multiplier).toFixed(),x.direction),x.average_price,x.floating_profit_loss_usd??x.floating_profit_loss,x.leverage,x.estimated_liquidation_price));
      orders.forEach(x=>{
        const cfg=Object.values(x.order_configuration).find(v=>v && typeof v==='object');
        if(!cfg) throw new Error('Unknown Coinbase order configuration');
        b.order('spot',x.product_id,x.order_id,x.client_order_id,x.side,x.order_type,cfg.limit_price??null,cfg.base_size,x.filled_size,false,x.created_time);
      });
      futures.filter(x=>x.instrument_name.endsWith('_USDC-PERPETUAL')).forEach(x=>b.order('perp',x.instrument_name,x.order_id,x.label,x.direction,x.order_type,
        typeof x.price==='number'?x.price:null,dec(x.amount!).div(rule(x.instrument_name).multiplier).toFixed(),
        dec(x.filled_amount??0).div(rule(x.instrument_name).multiplier).toFixed(),x.reduce_only??false,x.creation_timestamp));
      return b;
    },
    async cancel(o) {
      if(o.market==='perp') return id((await p.cancelOrder({order_id:o.orderId})).order_id);
      const r=(await s.cancelOrders({order_ids:[o.orderId]})).results[0];
      if(!r?.success) throw new Error('Coinbase cancel rejected');
      return id(r.order_id);
    },
    async close(o) {
      const params={instrument_name:o.symbol,contracts:numberArg(o.quantity),price:numberArg(o.limitPrice),type:'limit',reduce_only:true,time_in_force:'immediate_or_cancel'} as const;
      const r=await (o.side==='buy'?p.submitBuy(params):p.submitSell(params));
      if(r.order.order_state==='rejected') throw new Error('Coinbase order rejected');
      return id(r.order.order_id);
    }
  };
}
