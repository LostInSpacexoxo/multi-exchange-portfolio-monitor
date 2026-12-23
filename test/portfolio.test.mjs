import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fixtureAdapters,fetchPortfolioSnapshot,fetchPublicMarkets,aggregateExposure,planFlatten,planCancelAll,executeFlatten,executeCancelAll,PanicJournal} from '../dist/index.js';

const run=promisify(execFile);
const fixture='fixtures/portfolio.json';
const adapters=await fixtureAdapters(fixture);
const snap=await fetchPortfolioSnapshot({adapters});
async function journal(t) {
  const dir=await mkdtemp(join(tmpdir(),'portfolio-check-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return new PanicJournal(join(dir,'journal.jsonl'));
}

test('snapshot values positions in base units, aggregates signed USD delta and isolates unavailable venues',async()=>{
  assert.equal(snap.totalEquityUsd,'4143.2572');
  assert.equal(snap.totalUnrealizedPnlUsd,'3.2572');
  assert.deepEqual(snap.exposure[0],{base:'BTC',netBase:'0.0215',grossBase:'0.0285',netUsd:'1375.65',grossUsd:'1824.35'});
  const both={...snap,positions:[...snap.positions,{...snap.positions[0],exchange:'bybit',side:'long'}]};
  assert.equal(aggregateExposure(both)[0].netBase,'0.025');
  const broken={...adapters[1],account:async()=>{throw new Error('sensitive raw request');}};
  const partial=await fetchPortfolioSnapshot({adapters:[adapters[0],broken]});
  assert.equal(partial.positions.length,1);
  assert.equal(partial.totalEquityUsd,null);
  assert.deepEqual(partial.status[1],{exchange:'bybit',ok:false,error:'account data unavailable'});
  const filtered=await fetchPublicMarkets({adapters,symbols:['btc'],markets:['perp']});
  assert.equal(filtered.length,1);
  const scope=await fetchPortfolioSnapshot({adapters,symbols:['BTC_USDT']});
  assert.deepEqual(scope.balances.map(b=>b.asset),['BTC']);
});

test('plan rounds price inside the protection band, floors sizes and fails on dust',()=>{
  const [short,long]=planFlatten(snap);
  assert.deepEqual([short.side,short.quantity,short.limitPrice],['buy','35','64260.2']);
  assert.deepEqual([long.side,long.quantity,long.limitPrice],['sell','0.12','3193.35']);
  const small=structuredClone(snap);
  small.positions[1].contracts='0.129999';
  assert.equal(planFlatten(small)[1].quantity,'0.12');
  for(const [k,v] of [['minSize','0.2'],['minNotional','500']]) {
    const s=structuredClone(small);
    s.instruments.at(-1)[k]=v;
    assert.throws(()=>planFlatten(s),/minimum/);
  }
  for(const bps of ['NaN','-1','10000']) assert.throws(()=>planFlatten(snap,{protectionBps:bps}));
  assert.equal(planCancelAll(snap,{symbols:['btc'],markets:['spot'],clientIdPrefix:'desk-'}).length,1);
});

test('dry runs, complete-plan guards, durable intent and replay protection',async t=>{
  const j=await journal(t);
  const sent=[];
  const mocked=adapters.map(a=>({...a,authenticated:true,close:async o=>{
    const intent=(await j.read()).find(r=>r.event==='intent');
    assert.ok(intent);sent.push(o);return 'receipt';
  },cancel:async o=>{sent.push(o);return o.orderId;}}));
  const options={adapters:mocked,journal:j,actionId:'exercise'};
  await executeFlatten(options);
  assert.deepEqual((await j.read()).map(r=>r.event),['dry-run']);
  await assert.rejects(executeFlatten({...options,live:true}),/confirm/);
  await assert.rejects(executeFlatten({...options,adapters,live:true,confirm:true}),/credentials/);
  const live={...options,live:true,confirm:true};
  for(const caps of [{maxOrders:1},{maxOrders:-1},{maxNotional:'380'},{maxTotalNotional:'600'},{allowSymbols:['BTC']},{allowExchanges:['gateio']}])
    await assert.rejects(executeFlatten({...live,...caps}));
  await assert.rejects(executeCancelAll(live),/prefix/);
  await assert.rejects(executeCancelAll({...live,includeUnscoped:true,maxOrders:2}),/cap/);
  assert.equal(sent.length,0);
  const r=await executeFlatten(live);
  assert.equal(r.receipts.length,2);
  assert.ok(sent.every(o=>o.reduceOnly&&o.timeInForce==='IOC'));
  await assert.rejects(executeFlatten(live),/already consumed/);
  await assert.rejects(executeCancelAll({...live,includeUnscoped:true}),/already consumed/);
  const cancel=await executeCancelAll({...live,actionId:'scoped',clientIdPrefix:'desk-',allowSymbols:['BTC','ETH']});
  assert.equal(cancel.plan.length,2);
});

test('ambiguous submissions stop the run and never serialize the SDK error',async t=>{
  const j=await journal(t);
  const a={...adapters[0],authenticated:true,close:async()=>{throw new Error('private request contents');}};
  const o={adapters:[a],journal:j,actionId:'ambiguous',live:true,confirm:true};
  assert.equal((await executeFlatten(o)).receipts[0].outcome,'unknown');
  assert.doesNotMatch(await readFile(j.path,'utf8'),/private request contents/);
  await assert.rejects(executeFlatten(o),/already consumed/);
  await writeFile(j.path,'{"event":','utf8');
  await assert.rejects(executeFlatten(o),/Incomplete journal/);
});

test('multiple OS processes can reserve a shared live action only once',async t=>{
  const j=await journal(t);
  const program=`import {PanicJournal} from './dist/index.js';
    const j=new PanicJournal(process.argv[1]);
    console.log(await j.record({action:'flatten',actionId:'same',event:'intent',plan:[]}));`;
  const outputs=await Promise.all(Array.from({length:6},()=>run(process.execPath,['--input-type=module','-e',program,j.path])));
  assert.equal(outputs.filter(r=>r.stdout.trim()==='true').length,1);
  assert.equal((await j.read()).length,1);
});

test('CLI snapshot, bounded watch, previews, journal status and strict parsing',async t=>{
  const j=await journal(t);
  const cli=async (...args)=>(await run(process.execPath,['dist/cli.js',...args])).stdout;
  assert.match(await cli('--help'),/cancel-all/);
  assert.match(await cli('snapshot','--fixture',fixture),/4143.2572/);
  const watch=await cli('watch','--fixture',fixture,'--format','json','--iterations','2','--interval-sec','0.001');
  assert.equal(watch.trim().split('\n').map(s=>JSON.parse(s)).length,2);
  for(const cmd of ['cancel-all','flatten']) {
    assert.match(await cli(cmd,'--fixture',fixture,'--journal',j.path,'--action-id',cmd),/DRY RUN/);
  }
  assert.equal(JSON.parse(await cli('status','--fixture',fixture,'--journal',j.path,'--format','json')).length,2);
  await assert.rejects(cli('flatten','--live','--confirm','--fixture',fixture,'--journal',j.path),/credentials/);
  await assert.rejects(cli('flatten','--max-order','1'),/Unknown option/);
});
