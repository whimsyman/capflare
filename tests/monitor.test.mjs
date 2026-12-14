import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildSeries} from '../web/plots.js';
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
