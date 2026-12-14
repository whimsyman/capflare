import test from 'node:test';
import assert from 'node:assert/strict';
import {collectSetups,evaluateLive,rankedSetups} from '../web/radar.js';
import {measure,defaults,DAY} from '../web/signals.js';
import {alertState,eventLog} from '../web/outcomes.js';
import {inspectSeries,candleSeries,buildSeries,capBaseline} from '../web/plots.js';

const minute=60000,now=Date.UTC(2026,1,1);
const token=(at=now,patch={})=>measure({id:'solana:one',address:'one',symbol:'ONE',chain:'solana',
  source:'DEX Screener',pairAddress:'pool',price:1,marketCap:70000,liquidity:14000,
  createdAt:now-DAY,volume:{m5:4500,h1:20000},change:{m5:.2,h1:4,h6:10,h24:8},
  buys:{m5:45},sells:{m5:15},jupiter:{updatedAt:at,holders:420,traders:50,numBuys:44,numSells:16,
    buyVolume:3300,sellVolume:1200,organicBuyers:6,holderChange:2,liquidityChange:4,volumeChange:200},...patch},at);

test('radar keeps an independent entry basis and records downsides, including after an asset drops out',()=>{
  const t=token();
  const {state,report}=collectSetups([t],{},now);
  assert.equal(t.setup.stage,'Early');
  assert.equal(report.signals.length,1);
  assert.equal(report.signals[0].price,1);
  assert.equal(report.signals[0].score,t.setup.score);
  assert.equal(state.keep[0].id,t.id);
  const closed=collectSetups([token(now+DAY,{price:.2,marketCap:14000,liquidity:2000})],state,now+DAY);
  assert.equal(closed.state.keep.length,0);
  assert.equal(closed.report.signals.length,1);
  assert.equal(closed.report.stats.halved,1);
  assert.equal(closed.report.stats.settled,1);
  assert.equal(closed.report.signals[0].low,.2);
  assert.equal(closed.report.signals[0].current,.2);
  assert.equal(closed.report.stats.winners,0);
});
test('history is bounded to the same pool, source, and past thirty minutes',()=>{
  let state;
  for(let i=0;i<16;i++){
    const at=now+i*3*minute;
    state=collectSetups([token(at,{price:1+i/1000})],state,at).state;
  }
  const trail=state.trails['solana:one'];
  assert.equal(trail[2].length,11);
  const at=now+48*minute,t=token(at);
  const setup=evaluateLive(t,trail,[],at);
  assert.equal(setup.sampleCount,10);
  assert.equal(setup.breakout,1.015);
  assert.equal(setup.support,1.006);
  assert.equal(evaluateLive({...t,pairAddress:'other'},trail,[],at).sampleCount,0);
  assert.equal(evaluateLive({...t,source:'other'},trail,[],at).sampleCount,0);
  assert.equal(evaluateLive(t,trail,[],at+180_000).stage,'Excluded');
});
test('the cloud setup log and range ignore stale prices even after a successful scan',()=>{
  const fresh=token();
  const first=collectSetups([fresh],{},now);
  const stale=token(now+DAY,{priceAt:now+DAY-3*minute,price:4});
  const scan=collectSetups([stale],first.state,now+DAY);
  assert.equal(stale.eligible,false);
  assert.equal(stale.setup.stage,'Excluded');
  assert.equal(scan.report.signals[0].current,1);
  assert.equal(scan.report.stats.settled,0);
  assert.equal(scan.state.trails[stale.id],undefined);
  const late=collectSetups([token(now+DAY+6*minute)],scan.state,now+DAY+6*minute);
  assert.equal(late.report.stats.missed,1);
  assert.equal(late.report.stats.settled,0);
  assert.equal(late.report.signals.length,2);
});
test('cloud trails use price times and cannot include future, repeated or conflicting marks',()=>{
  const first=token(now,{priceAt:now-90_000});
  const {state}=collectSetups([first],{},now);
  const trail=state.trails[first.id];
  assert.equal(trail[2][0][0],now-90_000);
  const replay=token(now+10_000,{priceAt:now-90_000});
  assert.equal(evaluateLive(replay,trail,[],now+10_000).sampleCount,0);
  assert.deepEqual(collectSetups([replay],state,now+10_000).state.trails[first.id],trail);
  const bad=token(now+minute,{reference:{source:'Jupiter',price:1.8,at:now+minute}});
  const conflict=collectSetups([bad],state,now+minute);
  assert.equal(conflict.state.trails[first.id],undefined);
  assert.equal(conflict.state.log[0].last,now);
});
test('only Early qualifies for setup notifications, preserving watchlist danger alerts',()=>{
  const settings={enabled:true,mode:'setups',threshold:55,danger:true};
  const cooldowns=new Map();
  const t=token();collectSetups([t],{},now);
  const developing={...t,setup:{...t.setup,score:95,stage:'Building'}};
  const excluded={...t,setup:{...t.setup,eligible:false,stage:'Excluded'}};
  assert.deepEqual(rankedSetups([developing,excluded,t]),[t,developing]);
  const check=(rows,prior)=>alertState(rows,settings,defaults,()=>true,prior,cooldowns,now);
  const start=check([developing],null);
  assert.equal(start.active.size,0);
  const change=check([t],start.active);
  assert.equal(change.fresh.length,1);
  const event=eventLog(change.fresh[0],now);
  assert.equal(event.stage,'Early');
  assert.equal(event.score,t.setup.score);
  assert.equal(check([t],new Map()).fresh.length,0);
  assert.equal(check([{...t,stage:'Danger'}],change.active).fresh[0].stage,'Danger');
});
test('line gaps have no hover value and no extra observations',()=>{
  const row=token();
  const points=[-56,-53,-25,-22,-5].map(n=>({time:now+n*minute,price:1+n/1000}));
  const series=buildSeries(row,1,'price',points,[],[]);
  assert.equal(series.segments.length,3);
  assert.equal(series.measured,6);
  assert.equal(inspectSeries(series.points,now-40*minute,series.gap),null);
  assert.equal(inspectSeries(series.points,now-22*minute,series.gap).time,now-22*minute);
  assert.equal(inspectSeries(series.points,now-59*minute,series.gap),null);
});
test('candles require genuine highs and lows and completed bars in the selected window',()=>{
  const bar={price:1,open:2,low:.5,high:2,volume:150};
  const input=[{...bar,time:now-2*minute},{...bar,time:now-6*minute},
    {...bar,time:now-3*minute,low:1.1},{...bar,time:now+minute},{time:now-4*minute,price:4}];
  assert.equal(candleSeries(token(),1/12,input).points.length,1);
  assert.equal(candleSeries(token(),1,input).points.length,2);
});

test('market cap change uses a real prior cap near the selected period even when price is unchanged',()=>{
  const t=token();
  const points=[{time:now-4*minute,cap:100000},{time:now-5*minute,cap:35000},
    {time:now-61*minute,cap:140000},{time:now-6*60*minute,price:2,cap:null}];
  assert.equal(capBaseline(t,1/12,points).change,100);
  assert.equal(capBaseline(t,1,points).change,-50);
  assert.equal(capBaseline(t,6,points),null);
  assert.equal(capBaseline(t,24,points),null);
});
