import test from 'node:test';
import assert from 'node:assert/strict';
import {joinSearches,refreshSearches} from '../supabase/functions/capflare-scan/searches.js';
import {searchRank,trendingTokens} from '../web/search-rank.js';
import {discoverPage,discoveryList,discoveryDetail} from '../web/discover-ui.js';
import {withBackupRanks} from '../web/monitor.js';
import {alertState,eventLog} from '../web/outcomes.js';
import {ageLabel,feedHealth} from '../web/health.js';

const minute=60000;
const now=Date.UTC(2026,11,14,12);
const address='So11111111111111111111111111111111111111112';
const eth='0x'+'a'.repeat(40);
const id='solana:'+address;
const t={id,address,chain:'solana'};
const platforms={solana:address,ethereum:eth,'binance-smart-chain':eth,'polygon-pos':'malformed'};
const directory=[{id:'alpha',platforms}];
const trend=(...names)=>({coins:names.map(id=>({item:{id,symbol:'same'}}))});
const previous=joinSearches(trend('beta','alpha'),directory,now-15*minute);
const searches=joinSearches(trend('alpha','beta'),directory,now,previous);

test('CoinGecko joins by provider ID and platform contract, preserving global order',()=>{
  assert.equal(Object.keys(searches.byId).length,3);
  const rank=searchRank(t,{searches},now);
  assert.equal(rank.rank,1);
  assert.equal(rank.previousRank,2);
  assert.equal(searchRank({...t,address:address.toLowerCase()},{searches},now),null);
  assert.equal(searchRank({...t,chain:'ethereum'},{searches},now),null);
  assert.equal(trendingTokens({searches},now).length,3);
  assert.equal(trendingTokens({searches},now+21*minute).length,0);
  assert.equal(trendingTokens({searches},now-1).length,0);
  const collision=joinSearches(trend('alpha','beta'),[...directory,{id:'beta',platforms}],now);
  assert.deepEqual(collision.byId,{});
});

test('refresh caches search results, retains age on failure and stops serving expired data',async ctx=>{
  const request=ctx.mock.method(globalThis,'fetch',async()=>new Response(null,{status:429}));
  assert.equal(await refreshSearches(searches,now+5*minute),searches);
  assert.equal(request.mock.callCount(),0);
  const delayed=await refreshSearches(searches,now+15*minute);
  assert.equal(delayed.delayed,true);
  assert.equal(delayed.at,now);
  assert.equal(await refreshSearches(delayed,now+21*minute),null);
});

test('unavailable trading list can use only an unexpired same-contract collector rank',()=>{
  const rank={source:'Jupiter',window:'5m',at:now-minute,rank:13};
  const report={trends:{[id]:{ranks:[rank],boosted:true}}};
  const warnings=['Jupiter coverage is limited.'];
  const out=withBackupRanks(t,report,warnings,now);
  assert.equal(out.attention.ranks[0].at,rank.at);
  assert.ok(out.boosted);
  assert.equal(withBackupRanks(t,report,warnings,now+3*minute),t);
  assert.equal(withBackupRanks(t,report,[],now),t);
  const local={...t,attention:{ranks:[{...rank,rank:21,at:now}]}};
  assert.equal(withBackupRanks(local,report,warnings,now),local);
  const wrong={...t,address:eth};
  assert.equal(withBackupRanks(wrong,report,warnings,now),wrong);
});
const market={...t,symbol:'<a>',name:'Test',price:1,marketCap:20000,liquidity:7000,observedAt:now,score:47,
  volume:{m5:5000},change:{m5:3},stage:'Watch',eligible:true,discovery:{score:67,stage:'Sustained',eligible:true,
    reasons:['Repeated buying'],warnings:[],parts:[['Demand',17,20]],penalty:3,samples:3,span:6*minute}};
test('the discovery view escapes token names, shows search timestamps and never treats attention as a buy signal',()=>{
  const bad={...market,discovery:{...market.discovery,stage:'Excluded',eligible:false,score:0}};
  const report={searches};
  const list=discoveryList([bad],report,now);
  assert.equal(list.markets.length,0);
  assert.equal(list.active.length,0);
  assert.equal(list.trends.length,1);
  const page=discoverPage({list,report,limit:10,star:()=>'',tab:'trends',more:()=>'',now});
  assert.match(page.results,/&lt;a&gt;/);
  assert.match(page.results,/CoinGecko/);
  assert.match(page.results,/↑1/);
  assert.doesNotMatch(page.results,/undefined|NaN|<a>/);
  const html=discoveryDetail(market,report,now);
  assert.match(html,/24h/);
  assert.match(html,/coins\/alpha/);
  assert.match(html,/3 readings over 6m/);
  assert.equal(discoveryList([bad],report,now+21*minute).trends.length,0);
});
test('sustained alerts use the discovery score and skip stale or ineligible readings',()=>{
  const settings={enabled:true,mode:'discovery',threshold:62,onlySaved:true};
  const check=(t,stamp=now)=>alertState([t],settings,{},()=>true,new Map(),new Map(),stamp).fresh;
  const event=eventLog(check(market)[0],now);
  assert.deepEqual([event.stage,event.score,event.reason],['Sustained',67,'Repeated buying']);
  assert.equal(check({...market,discovery:{...market.discovery,stage:'Building'}}).length,0);
  assert.equal(check(market,now+3*minute).length,0);
});
test('provider health separates limited responses, old snapshots and recent samples',()=>{
  assert.equal(ageLabel(3600),'3s ago');
  assert.equal(ageLabel(-1),'Time unavailable');
  const html=feedHealth({sources:['Jupiter'],warnings:['Jupiter coverage is limited.']},
    {report:{asOf:now-10*minute,searches}},now);
  assert.match(html,/Limited/);
  assert.match(html,/Delayed · 10m ago/);
  assert.doesNotMatch(html,/NaN|undefined/);
});
