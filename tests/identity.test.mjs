import test from 'node:test';
import assert from 'node:assert/strict';
import {matches,scannerDefaults} from '../web/signals.js';
import {scanScope,findTokens,tokenRoute} from '../web/markets.js';
import {backfillCandidates} from '../supabase/functions/capflare-scan/backfill.js';
import {phantomTokenURL} from '../web/phantom.js';
import {matchesChoice,nameKey} from '../web/contracts.js';

const now=Date.now();
function asset(address,overrides={}) {
  return {id:'solana:'+address,chain:'solana',address,observedAt:now,source:'DEX Screener',
    symbol:'DOOMSDAY',name:'Avengers Doomsday',age:15*3600_000,marketCap:18_900_000,price:.0189,
    liquidity:41000,score:55,volume:{h1:10000},pairAddress:'FW5rtUAyUH7VarZyJUjdKbuhvaFRynq7UVrRsCszYuU3',...overrides};
}
const newer=asset('wz7JHJpFPbWLipimUoLtzvCHihLkvRk1RAjZrrupump');
const older=asset('zK42Ztz6TdFUgd1f7cULoJMduX2B91auZpFK7hvpump',{price:.0007697,marketCap:739100,age:32*86400_000,
  name:'AVENGERS  DOOMSDAY',pairAddress:'G81JD3ALyy4y1yknAyYyCz3aRZkQEEma2sH1oQcMx33h'});
const other=asset('So11111111111111111111111111111111111111112',{marketCap:2e8});
const ids=[newer.id,older.id],listed=t=>ids.includes(t.id);

test('a stored mint choice never falls back to a different contract or suppresses a separate network',()=>{
  const choices=new Map([[nameKey(newer),newer.id]]);
  const chosen=t=>matchesChoice(t,choices);
  assert.deepEqual([older,newer].filter(chosen),[newer]);
  assert.deepEqual([older].filter(chosen),[]);
  assert.ok(chosen({...older,chain:'base'}));
  assert.ok(chosen({...older,name:'Different name'}));
  choices.clear();
  assert.deepEqual([older,newer].filter(chosen),[older,newer]);
});

test('Phantom discovery includes larger namesakes without overriding a deliberate cap or relabeling a setup',()=>{
  const {visible,order,namesakes}=scanScope([other,older,newer],listed,true,now,{ids});
  assert.deepEqual(visible,[older,newer]);
  assert.deepEqual(visible.filter(t=>matches(t,scannerDefaults(true))),[older,newer]);
  assert.deepEqual(visible.filter(t=>matches(t,scannerDefaults(false))),[older]);
  assert.equal(matches(newer,{...scannerDefaults(true),max:1e6}),false);
  assert.deepEqual(namesakes.get(older.id),[newer,older]);
  assert.deepEqual(findTokens(visible,'doomSday',order).items,[newer,older]);
  assert.deepEqual(findTokens(visible,'avengers doomsday',order).items,[newer,older]);
  assert.deepEqual(findTokens(visible,older.address,order).items,[older]);
  assert.deepEqual(findTokens(visible,newer.address,order).items,[newer]);
  assert.equal(namesakes.get(newer.id)[1].price,.0007697);
  assert.equal(namesakes.get(older.id)[0].price,.0189);
  assert.equal(older.marketCap,739100);
});

test('directory order wins for identical names even if another mint has a larger cap',()=>{
  const {visible,order,namesakes}=scanScope([newer,older],listed,true,now,{ids:[older.id,newer.id]});
  assert.deepEqual(findTokens(visible,newer.name,order).items,[older,newer]);
  assert.deepEqual(namesakes.get(newer.id),[older,newer]);
  for(const fields of [{name:'Different'}, {symbol:'Different'}, {chain:'base'}, {observedAt:now-130000},
    {reference:{price:10,source:'Jupiter',at:now}}]){
    assert.equal(scanScope([newer,{...older,...fields}],listed,true,now,{ids}).namesakes.size,0);
  }
});

test('US exclusions apply only to public discovery, with exact-address inspection preserved',()=>{
  const stock=asset('XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp');
  const scope=scanScope([stock,newer],()=>true,true,now);
  assert.deepEqual(scope.visible,[newer]);
  assert.equal(scope.restricted,1);
  assert.deepEqual(scope.fresh,[stock,newer]);
  assert.equal(scope.namesakes.size,0);
  assert.deepEqual(scanScope([stock,newer],()=>true,false,now).visible,[stock,newer]);
});

test('web, mobile and deep links select exactly one contract, including outside the current sample',()=>{
  for(const useApp of [false,true]){
    const url=phantomTokenURL(newer,useApp);
    assert.deepEqual(findTokens([older,newer],url).items,[newer]);
    const query=findTokens([older],url);
    assert.equal(query.available,true);
    assert.equal(query.link.id,newer.id);
    assert.deepEqual(query.items,[]);
  }
  const contract='0x'+'A'.repeat(40);
  const evm=findTokens([{...older,id:'ethereum:'+contract.toLowerCase(),chain:'ethereum',address:contract}],
    'https://phantom.com/tokens/base/'+contract);
  assert.equal(evm.link.chain,'base');
  assert.deepEqual(evm.items,[]);
  assert.equal(evm.available,true);
  const path='#token/solana/'+newer.address;
  assert.equal(tokenRoute(path).id,newer.id);
  for(const s of ['#token/solana/DOOMSDAY',path+'/../'+older.address,path+'?address=x','#scanner','#token/ethereum/'+newer.address])assert.equal(tokenRoute(s),null);
});

test('new same-name listings can get real pool history above the scoring range within the three-request budget',()=>{
  const second=asset('other',{name:'Other',eligible:true});
  const third=asset('ethereum',{id:'ethereum:x',chain:'ethereum',name:'Third',eligible:true});
  const fourth=asset('fourth',{name:'Fourth',eligible:true});
  const small=[second,third,fourth];
  const directory=new Set(ids);
  assert.deepEqual(backfillCandidates([older,newer,...small],small,directory,{}),[newer,third,second]);
  for(const fields of [{age:60000},{liquidity:0},{pairAddress:null},{age:null},{volume:{h1:0}}]){
    assert.deepEqual(backfillCandidates([older,{...newer,...fields}],small,directory,{}),[third,second,fourth]);
  }
  assert.deepEqual(backfillCandidates([older,newer],small,directory,{[newer.id]:now+1}),[third,second,fourth]);
  assert.deepEqual(backfillCandidates([older,newer],small,new Set([newer.id]),{}),[third,second,fourth]);
});
