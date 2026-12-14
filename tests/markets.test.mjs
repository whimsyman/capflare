import test from 'node:test';
import assert from 'node:assert/strict';
import {listingIds,currentListings,listingTokens} from '../web/listings.js';
import {refreshListings} from '../supabase/functions/capflare-scan/catalog.js';
import {isFreshQuote,comparison,reliableQuote} from '../web/freshness.js';
import {scanScope,findTokens,quoteInfo} from '../web/markets.js';
import {setupPage} from '../web/setup-ui.js';
import {crossedLevel} from '../web/levels.js';

const mint='So11111111111111111111111111111111111111112';
const address='0xaBcd012345670123456701234567012345670123';
const sol='solana:'+mint,eth='ethereum:'+address.toLowerCase();
const now=Date.now();
const q={id:sol,address:mint,chain:'solana',symbol:'SOL',price:1,observedAt:now,priceAt:now-500,source:'DEX Screener'};
const other={...q,id:eth,chain:'ethereum',address};
const link=(network,id)=>'<a class="row" href="/tokens/'+network+'/'+id+'">Example</a>';

test('directory only accepts actual Phantom token links with valid networks and contracts',()=>{
  const html=link('solana',mint)+link('bnb',address)+link('ethereum',address)+link('ethereum',address.toLowerCase())+
    link('solana','z'.repeat(44))+link('arbitrum',address)+link('base',address+'?foo')+
    '<a href="https://other.example/tokens/base/'+address+'"></a>';
  const ids=listingIds(html);
  assert.deepEqual(ids,[sol,'bsc:'+address.toLowerCase(),eth]);
  assert.deepEqual(listingTokens(currentListings({at:now,ids:[sol,eth,'foo:bad',null,sol,eth+':bad']},now)),[
    {chain:'solana',address:mint},{chain:'ethereum',address:address.toLowerCase()}]);
  assert.equal(currentListings({at:now-46*60_000,ids},now).size,0);
  assert.equal(currentListings({at:now+60_000,ids},now).size,0);
});

test('directory refresh handles partial coverage and outages without advancing old listing times',async t=>{
  let offline=false;
  const fn=t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(new URL(url).origin,'https://phantom.com');
    if(offline||!url.endsWith('/solana'))throw Error('Unavailable');
    return new Response(link('solana',mint));
  });
  const catalog=await refreshListings(null,now);
  assert.deepEqual(catalog,{at:now,ids:[sol],partial:true});
  assert.equal(await refreshListings(catalog,now+60_000),catalog);
  assert.equal(fn.mock.callCount(),5);
  offline=true;
  assert.equal(await refreshListings(catalog,now+600_000),catalog);
  assert.equal(await refreshListings(catalog,now+3600_000),null);
});

test('recent fetches of old provider quotes and bad prices stay out of the scan',()=>{
  const old={updatedAt:now-3600_000};
  assert.ok(isFreshQuote({...q,jupiter:old},now));
  assert.equal(isFreshQuote({...q,source:'Jupiter',jupiter:old},now),false);
  for(const fields of [{priceAt:now+10},{observedAt:now-120001},{priceAt:now-120001},{price:Infinity},{price:0}])
    assert.equal(isFreshQuote({...q,...fields},now),false);
  const scope=scanScope([q,other,{...q,priceAt:1}],t=>t.id===sol,true,now);
  assert.deepEqual(scope.visible,[q]);
  assert.deepEqual(scope.fresh,[q,other]);
  assert.equal(scanScope([q,other],()=>false,true,now).visible.length,0);
});

test('conflicting same-mint quotes are visible for inspection but excluded from ranks and alerts',()=>{
  const conflict={...q,price:1.2,reference:{price:1,source:'Jupiter',at:now-1000}};
  const scope=scanScope([conflict],()=>true,true,now);
  assert.equal(scope.conflicts,1);
  assert.equal(scope.visible.length,0);
  assert.equal(scope.fresh.length,1);
  assert.equal(reliableQuote(conflict,now),false);
  assert.match(quoteInfo(conflict,true,now),/Prices differ/);
  assert.equal(crossedLevel({direction:'above',id:sol,target:1.1,createdAt:now-4000},
    {...q,priceAt:now-6000,observedAt:now-5000},conflict,now),false);
  assert.equal(comparison({...conflict,reference:{...conflict.reference,at:1}},now),null);
  assert.equal(comparison({...conflict,reference:{...conflict.reference,source:q.source}},now),null);
});

test('the 10% price conflict limit is inclusive on both sides of the reference',()=>{
  const reference={source:'Jupiter',price:1,at:now};
  for(const price of [0.9,1.1]) assert.equal(reliableQuote({...q,price,reference},now),false);
  for(const price of [0.9001,1.0999]) assert.equal(reliableQuote({...q,price,reference},now),true);
});

test('contract search is case-sensitive for Solana and preserves other EVM network choices',()=>{
  assert.deepEqual(findTokens([q,{...other,name:mint}],mint).items,[q]);
  assert.deepEqual(findTokens([q],mint.replace('S','s')).items,[]);
  const result=findTokens([other],address.toLowerCase());
  assert.deepEqual(result.items,[other]);
  assert.ok(result.available && result.networks.includes('base') && !result.networks.includes('ethereum'));
});

test('setup counters, summary and empty state reflect the selected size filter',()=>{
  const row={...q,marketCap:123456,setup:{stage:'Early',eligible:true,score:81}};
  const view=setupPage({tokens:[row],entries:[],filters:{tab:'candidates',small:true},limit:30,empty:(_,title)=>title});
  assert.match(view.controls,/0 early · 0 building/);
  assert.match(view.results,/Candidates <span class="counter">0/);
  assert.match(view.results,/No matches right now/);
});
