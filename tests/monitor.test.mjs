import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildSeries} from '../web/plots.js';
import {createMonitor} from '../web/monitor.js';
import {comparison,reliableQuote} from '../web/freshness.js';
import {measure} from '../web/signals.js';
import {activeEntries,alertState,followSignals,stats,priority} from '../web/outcomes.js';
import {DAY,HOUR,defaults} from '../web/signals.js';
const start=Date.UTC(2026,11,14);
const asset={
  id:'solana:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',chain:'solana',address:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  stage:'Watch',score:43,earlyScore:72,eligible:true,volume:{m5:4000},change:{m5:-1,h1:5,h6:9,h24:3},
  buys:{m5:25},sells:{m5:5},price:1,marketCap:30000,liquidity:15000,observedAt:start
};
const point=(minutes,price,cap)=>({time:start-60_000*minutes,price,cap});
const quote=(elapsed,patch={})=>({...asset,observedAt:start+elapsed,...patch});

test('the selected window sets both the axis limits and the included observations',()=>{
  const data=[point(800,9),point(220,8),point(20,2),point(4,3)];
  for(const [range,count] of [[1/12,2],[1,3],[6,4],[24,5]]){
    const s=buildSeries(asset,range,'price',data,[],[]);
    assert.equal(s.start,start-range*HOUR);
    assert.equal(s.points.length,count);
    assert.equal(s.end,start);
    assert.equal(s.points.at(-1).x,1);
    assert.ok(s.points.every(p=>p.x>=0&&p.x<=1));
  }
});
test('newly collected quotes do not stretch over unobserved hours unless zoom is explicit',()=>{
  const local=[point(14,.9),point(6,1.1)];
  const s=buildSeries(asset,6,'price',local,[],[]);
  assert.equal(s.measured,3);
  assert.equal(s.partial,true);
  assert.ok(s.points[0].x>.95);
  assert.ok(s.segments.length>1);
  const fit=buildSeries(asset,6,'price',local,[],[],true,true);
  assert.equal(fit.start,local[0].time);
  assert.equal(fit.points[0].x,0);
});
test('cap charts use actual observed cap and ignore candle-only prices',()=>{
  const s=buildSeries(asset,6,'cap',[point(20,2,45000)],[point(45,3)],[point(30,3,50000),point(35,7,null)]);
  assert.deepEqual(s.points.map(p=>p.value),[50000,45000,30000]);
  assert.equal(s.max,50000);
  assert.equal(s.min,30000);
  assert.equal(buildSeries(asset,6,'price',[],[],[]).points.length,1);
});
test('early alerts work on flat or negative prices, with baseline and per-stage cooldown',()=>{
  const settings={mode:'all',enabled:true,threshold:55,danger:true};
  const cooldowns=new Map();
  let prior=null;
  function check(tokens,ms){
    const result=alertState(tokens,settings,defaults,()=>true,prior,cooldowns,start+ms);
    prior=result.active;
    return result.fresh.length;
  }
  assert.equal(check([asset],0),0);
  check([],1000);
  assert.equal(check([asset],2000),1);
  assert.equal(check([asset],3000),0);
  check([],4000);
  assert.equal(check([asset],5000),0);
  assert.equal(check([{...asset,stage:'Accelerating'}],6000),1);
  const danger={...asset,stage:'Danger',eligible:false,liquidity:1};
  assert.equal(check([danger],7000),1);
  assert.ok(priority(asset)>priority(danger));
});
test('early entries retain temporary peaks, $1M crossing, and later losses',()=>{
  const e=followSignals([],[asset],start);
  assert.equal(e.length,1);
  assert.equal(e[0].score,72);
  followSignals(e,[quote(15*60_000,{price:101,marketCap:3e6})],start+15*60_000);
  followSignals(e,[quote(HOUR,{price:.3,marketCap:9000,stage:'Danger'})],start+HOUR);
  followSignals(e,[quote(DAY,{price:.4,marketCap:12000})],start+DAY);
  assert.equal(e[0].checkpoints[15],101);
  assert.equal(e[0].checkpoints[60],.3);
  assert.equal(e[0].dangerAt,start+HOUR);
  const s=stats(e,start+DAY);
  assert.equal(s.settled,1);
  assert.equal(s.halved,1);
  assert.equal(s.million,1);
  assert.equal(s.median,-.6);
  assert.deepEqual(s.hits,[1,1,1,1]);
});
test('missing outcomes cannot be reclassified as successes',()=>{
  const e=followSignals([],[asset],start);
  const next=followSignals(e,[quote(DAY+600_000,{price:200})],start+DAY+600_000);
  const summary=stats(next,start+DAY+600_000);
  assert.equal(summary.missed,1);
  assert.equal(summary.settled,0);
  assert.equal(summary.hits[0],0);
});

test('enriching an earlier quote never advances the checkpoint or the 24h close',()=>{
  const log=followSignals([],[asset],start+5000);
  assert.equal(log[0].start,start);
  for(const elapsed of [15*60_000,HOUR,6*HOUR,DAY]){
    const early=quote(elapsed-5000,{price:1.1});
    followSignals(log,[early],early.observedAt);
    followSignals(log,[early],start+elapsed+2000);
    assert.equal(log[0].last,early.observedAt);
    assert.equal(log[0].checkpoints[elapsed/60_000],undefined);
    assert.equal(log[0].final,undefined);
    const fresh=quote(elapsed+10000,{price:1.2});
    followSignals(log,[fresh],start+elapsed+15000);
    if(elapsed<DAY) assert.equal(log[0].checkpoints[elapsed/60_000],1.2);
    else assert.equal(log[0].final,true);
    assert.equal(log[0].last,fresh.observedAt);
  }
  assert.equal(activeEntries(log,start+DAY+15000).length,0);
});

test('ignore old or duplicated provider prices, allow identical prices at new timestamps',()=>{
  const log=followSignals([],[asset],start);
  const due=start+HOUR;
  followSignals(log,[quote(HOUR,{priceAt:due-1000,price:1.2})],due);
  followSignals(log,[quote(HOUR+1000,{priceAt:due-1000,price:5})],due+1000);
  assert.equal(log[0].last,due);
  assert.equal(log[0].peak,1.2);
  assert.equal(log[0].checkpoints[60],undefined);
  followSignals(log,[quote(HOUR+2000,{priceAt:due+1000,price:1.2})],due+2000);
  assert.equal(log[0].checkpoints[60],1.2);
  const old=quote(DAY,{priceAt:start+DAY-1,price:3});
  followSignals(log,[old],start+DAY);
  assert.equal(log[0].final,undefined);
  const delayed=quote(DAY+300_000,{price:5});
  const next=followSignals(log,[delayed],start+DAY+305_000);
  assert.equal(next.length,1);
  assert.equal(next[0].final,true);
  assert.equal(next[0].current,5);
  assert.equal(next[0].peak,3);
});

test('stale, future and missing timestamps cannot open or close a watch or trigger an alert',()=>{
  const settings={mode:'all',enabled:true,threshold:55,danger:true};
  const log=followSignals([],[asset],start);
  for(const patch of [{observedAt:undefined},{observedAt:start+DAY+1000},{observedAt:start+DAY-121000},
    {priceAt:start+DAY-180000},{source:'Jupiter',staleFlow:true}]){
    const t=quote(DAY,{price:20,...patch});
    assert.equal(followSignals([],[t],start+DAY).length,0);
    followSignals(log,[t],start+DAY);
    assert.equal(log[0].last,start);
    assert.equal(log[0].current,1);
    assert.equal(alertState([t],settings,defaults,()=>true,new Map(),new Map(),start+DAY).fresh.length,0);
  }
});

const monitor=()=>createMonitor({get:(_,value)=>value,store:()=>{}});
const pool='0x'+'b'.repeat(40);
function market(i,now=Date.now()-30_000){
  const address='0x'+i.toString(16).padStart(40,'0');
  return measure({...asset,id:'base:'+address,chain:'base',address,
    source:'DEX Screener',pairAddress:pool,priceAt:now,createdAt:now-DAY},now);
}
function dexResponse(addresses,at,price=2){
  return Response.json(addresses.map(address=>({
    chainId:'base',baseToken:{address,symbol:'TEST'},pairAddress:pool,
    priceUsd:price,marketCap:60000,liquidity:{usd:10000},volume:{m5:12}
  })),{headers:{date:new Date(at).toUTCString()}});
}
test('rapid batches include the open market, highlights and absent watched contracts within 24 slots',async t=>{
  const rows=Array.from({length:32},(_,i)=>market(i));
  const watched=market(50);
  const requested=[];
  const feed=monitor();
  t.mock.method(globalThis,'fetch',async url=>{
    const addresses=new URL(url).pathname.split('/').at(-1).split(',');
    requested.push(...addresses);
    return dexResponse(addresses,Date.now());
  });
  const highlights=rows.slice(-4,-1);
  const result=await feed.fast(rows,[watched],rows.at(-1),defaults,false,highlights);
  assert.equal(requested.length,24);
  assert.equal(feed.fastCount,24);
  assert.equal(result.length,33);
  for(const t of [rows.at(-1),...highlights,watched]){
    assert.ok(requested.includes(t.address));
    const current=result.find(r=>r.id===t.id);
    assert.equal(current.price,2);
    assert.equal(current.marketCap,60000);
    assert.equal(current.volume.m5,12);
    assert.equal(current.buys.m5,null);
    assert.equal(current.change.h1,null);
    assert.equal(current.observedAt,feed.lastFast);
  }
});

test('a cached priority response cannot re-date or roll back a fresher market snapshot',async t=>{
  const feed=monitor();
  const now=Math.floor(Date.now()/1000)*1000;
  const row=market(100,now-10_000);
  let at=now-30_000;
  t.mock.method(globalThis,'fetch',async()=>dexResponse([row.address],at));
  for(at of [now-30_000,now-10_000,now-180_000]){
    const [result]=await feed.fast([row],[],row,defaults);
    assert.equal(result.price,1);
    assert.equal(result.observedAt,row.observedAt);
    assert.equal(result.priceAt,row.priceAt);
  }
  assert.equal(feed.fastCount,0);
  assert.equal(feed.fastFailed,true);
});

const mint='zK42Z'+'1'.repeat(34)+'pump';
const sol='So11111111111111111111111111111111111111112';
function solanaMarket(at,patch={}){
  return measure({...asset,chain:'solana',address:mint,id:'solana:'+mint,source:'Jupiter',
    price:.0189,priceAt:at,jupiter:{updatedAt:at},...patch},at);
}
function solanaDex(at){
  return Response.json([{chainId:'solana',baseToken:{address:mint,symbol:'TEST'},
    pairAddress:sol,priceUsd:.0007697,liquidity:{usd:10000},marketCap:46000}],
    {headers:{date:new Date(at).toUTCString()}});
}

test('provider switches compare the same mint in both directions without blending statistics',async t=>{
  t.mock.method(Date,'now',()=>start);
  const feed=monitor(),prior=solanaMarket(start-15_000);
  let dex=true;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('/tokens/v1/'))return dex?solanaDex(start-5000):Response.json([]);
    if(url.includes('/tokens/v2/search'))return Response.json([{id:mint,usdPrice:.0189,
      mcap:980000,updatedAt:new Date(start).toISOString()}]);
    return Response.json({});
  });
  const [poolQuote]=await feed.fast([prior],[],prior,defaults);
  assert.deepEqual(poolQuote.reference,{source:'Jupiter',at:start-15_000,price:.0189});
  assert.equal(poolQuote.price,.0007697);
  assert.equal(poolQuote.marketCap,46000);
  assert.equal(comparison(poolQuote).conflict,true);
  assert.equal(reliableQuote(poolQuote),false);
  dex=false;
  const [fallback]=await feed.fast([poolQuote],[],poolQuote,defaults);
  assert.deepEqual(fallback.reference,{source:'DEX Screener',at:start-5000,price:.0007697});
  assert.equal(fallback.source,'Jupiter');
  assert.equal(fallback.marketCap,980000);
  assert.equal(reliableQuote(fallback),false);
});

test('a direct, time-aligned reference wins over a previous provider price',async t=>{
  t.mock.method(Date,'now',()=>start);
  const feed=monitor(),prior=solanaMarket(start-15_000);
  t.mock.method(globalThis,'fetch',async url=>url.includes('/tokens/v1/')?solanaDex(start):
    Response.json({[sol]:{blockId:1000},[mint]:{blockId:995,usdPrice:.00077}}));
  const [row]=await feed.fast([prior],[],prior,defaults);
  assert.equal(row.reference.price,.00077);
  assert.equal(row.reference.block,995);
  assert.equal(reliableQuote(row),true);
});

test('an older cross-provider response checks the retained primary without re-dating it',async t=>{
  t.mock.method(Date,'now',()=>start);
  const feed=monitor(),prior=solanaMarket(start-5000);
  t.mock.method(globalThis,'fetch',async url=>url.includes('/tokens/v1/')?solanaDex(start-20_000):Response.json({}));
  const [row]=await feed.fast([prior],[],prior,defaults);
  assert.equal(row.source,'Jupiter');
  assert.equal(row.observedAt,prior.observedAt);
  assert.equal(row.price,prior.price);
  assert.equal(row.reference.at,start-20_000);
  assert.equal(reliableQuote(row),false);
});

test('same-provider, mismatched-contract and stale primary quotes cannot become references',async t=>{
  t.mock.method(Date,'now',()=>start);
  const feed=monitor(),current=solanaMarket(start);
  t.mock.method(globalThis,'fetch',async url=>url.includes('/tokens/v1/')?solanaDex(start):Response.json({}));
  for(const patch of [{address:mint.replace('Z','z')},{chain:'base'},{source:'DEX Screener'},
    {priceAt:start-91_000},{priceAt:start-121_000},{jupiter:{updatedAt:start-180_000}}]){
    const prior=solanaMarket(start-15_000,patch);
    // Only the open contract is requested, even if a cached row has an inconsistent ID.
    const [row]=await feed.fast([prior],[],current,defaults,true);
    assert.equal(row.reference,undefined);
    assert.equal(reliableQuote(row),true);
  }
});

test('full scans preserve newer priority prices and only retain missing watched quotes until expiry',async t=>{
  const feed=monitor(),now=Date.now();
  const newer=market(101,now-5000),missing=market(102),expired=market(103,now-180_000);
  const other=market(104);
  const enriched=Promise.withResolvers();
  t.mock.method(globalThis,'fetch',async url=>{
    const path=new URL(url).pathname;
    if(path.startsWith('/tokens/v1/'))return dexResponse([newer.address,other.address],now-15_000);
    if(path.endsWith('/capflare-scan'))return Response.json({asOf:now,version:2,signals:[]});
    if(path.endsWith('.json'))return Response.json({events:[],trades:[],hot:[],new:[],graduations:[]});
    if(path.includes('/networks/'))return Response.json({included:[],data:[]});
    return Response.json([]);
  });
  const {tokens}=await feed.scan([missing,expired,other],[],newer,[],enriched.resolve,[newer,missing,expired,other]);
  await enriched.promise;
  assert.equal(tokens.length,3);
  assert.equal(tokens.find(t=>t.id===newer.id).observedAt,newer.observedAt);
  assert.equal(tokens.find(t=>t.id===newer.id).price,1);
  assert.equal(tokens.find(t=>t.id===missing.id).observedAt,missing.observedAt);
  assert.equal(tokens.find(t=>t.id===other.id).price,2);
  assert.ok(!tokens.some(t=>t.id===expired.id));
});

test('the active chart refreshes only a newer price for its exact DEX pool, keeping the prior cross-check clock',async ctx=>{
  const t=market(710,start-15000);
  ctx.mock.method(Date,'now',()=>start);
  const feed=monitor();
  const reference={source:'Jupiter',at:start-16000,price:1.13};
  const prior={...t,reference};
  let at=start-20000,pair=pool;
  const calls=[];
  ctx.mock.method(globalThis,'fetch',async url=>{
    calls.push(url);
    const r=dexResponse([t.address],at,1.16);
    const body=await r.json();
    body[0].pairAddress=pair;
    return Response.json(body,{headers:r.headers});
  });
  assert.equal(await feed.focus(prior),null);
  at=start;
  pair='0x'+'a'.repeat(40);
  assert.equal(await feed.focus(prior),null);
  pair=pool;
  const row=await feed.focus(prior);
  assert.equal(row.price,1.16);
  assert.equal(row.priceAt,start);
  assert.deepEqual(row.reference,reference);
  assert.equal(await feed.focus(row),null);
  assert.equal(await feed.focus({...row,source:'Jupiter'}),null);
  assert.equal(calls.length,4);
  assert.ok(calls.every(url=>url.endsWith('/tokens/v1/base/'+t.address)));
});

test('a priority result arriving during a slower scan cannot be rolled back by the scan',async ctx=>{
  const t=market(711,start-30000);
  ctx.mock.method(Date,'now',()=>start);
  const feed=monitor();
  const late=Promise.withResolvers();
  const sent=Promise.withResolvers();
  let pending=true;
  ctx.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('/tokens/v1/')){
      if(pending){pending=false;sent.resolve();return late.promise;}
      return dexResponse([t.address],start,1.3);
    }
    if(url.endsWith('/capflare-scan'))return Response.json({asOf:start,version:2,signals:[]});
    if(url.includes('pumpdata.fun'))return Response.json({events:[],trades:[],hot:[],new:[],graduations:[]});
    if(url.includes('/networks/'))return Response.json({included:[],data:[]});
    return Response.json([]);
  });
  let rows=[t];
  const full=feed.scan([t],[],t,[],()=>{},rows,()=>rows);
  await sent.promise;
  rows=[await feed.focus(t)];
  assert.equal(rows[0].price,1.3);
  late.resolve(dexResponse([t.address],start-10000,1.2));
  const result=await full;
  assert.equal(result.tokens[0].price,1.3);
  assert.equal(result.tokens[0].priceAt,start);
});
