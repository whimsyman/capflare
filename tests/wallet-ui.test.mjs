import test from 'node:test';
import assert from 'node:assert/strict';
import {walletAssets,walletProfit,walletView} from '../web/wallet-ui.js';

const now = Date.UTC(2026,11,15,19,0);
const minute = 60_000;
const address = 'A'.repeat(44), other = 'B'.repeat(44);
const mint = 'C'.repeat(44), namesake = 'C'.repeat(43)+'c';
const trade = { address, mint, side:'buy', time:now-minute, symbol:'ASSET', sol:2 };
const profile = {
  address, netSol:987, historyAt:now-minute,
  trades:[{...trade, time:now-240*minute}],
  recent:{at:now,since:now-120*minute,partial:true,trades:[
    {...trade,time:now-150*minute},trade,{...trade,side:'sell',mint:namesake,time:now-2*minute,sol:4},
    {...trade,address:other}, {...trade,time:now+minute}, {...trade,side:'transfer'}
  ]},
  pnl:{at:now-600*minute,partial:true,omitted:4,unpriced:1,pnlSol:15,realizedSol:8,
    unrealizedSol:-2,coins:[
      {mint,pnlSol:2,realizedSol:1,unrealizedSol:1,trades:3},
      {mint:namesake,pnlSol:-4,realizedSol:-3,unrealizedSol:-1,trades:9}
    ]},
  positions:{at:now-minute,mints:[{mint,tokens:3,valueSol:49}]}
};
const settings = { inspecting:address, profiles:new Map([[address,{profile}]]), now,
  report:{asOf:now,trades:[{...trade,sol:7}]} };

test('wallet trades never mix public, personal, or three-hour records', () => {
  const recent = walletView({...settings, period:'recent'});
  assert.deepEqual(recent.prints.map(p=>p.sol),[2,4]);
  assert.equal(recent.time,now);
  assert.deepEqual(walletView({...settings, period:'history'}).prints.map(t=>t.time),[now-240*minute]);
  assert.deepEqual(walletView(settings).prints.map(t=>t.sol),[7]);
  assert.equal(walletView({...settings,period:'recent',now:now+181*minute}).prints.length,0);
  assert.equal(walletView({...settings,period:'recent',now:now+6*minute}).stale,true);
});

test('wallet search supports a symbol, an exact case-sensitive mint or a wallet', () => {
  const search = input => walletView({...settings,input,period:'recent'}).prints.map(t=>t.mint);
  assert.deepEqual(search(' asset '),[mint,namesake]);
  assert.deepEqual(search(address),[mint,namesake]);
  assert.deepEqual(search(mint),[mint]);
  assert.deepEqual(search(namesake),[namesake]);
  assert.deepEqual(search('c'.repeat(44)),[]);
  assert.deepEqual(search(other),[]);
  assert.deepEqual(walletAssets(profile,{now,input:mint}).map(t=>t.mint),[mint]);
});

test('sort and side apply to the tape while drill-down counts use both sides', () => {
  const base = {...settings,period:'recent'};
  assert.deepEqual(walletView({...base,order:'large'}).prints.map(p=>p.sol),[4,2]);
  assert.deepEqual(walletView({...base,order:'old'}).prints.map(p=>p.sol),[4,2]);
  const buys = walletView({...base,side:'buy'});
  assert.equal(buys.records.length,2);
  assert.deepEqual(buys.prints.map(p=>p.sol),[2]);
  assert.equal(buys.ranked[0].buys,1);
  assert.equal(buys.ranked[0].sells,0);
});

test('profit uses the provider total with partial coverage, separate from wallet cash and holdings', () => {
  const html = walletProfit(profile,now);
  assert.match(html,/Estimated P&amp;L/);
  assert.match(html,/\+15</);
  assert.match(html,/\+8</);
  assert.match(html,/-2</);
  assert.match(html,/1 unpriced/);
  assert.match(html,/4 tokens omitted/);
  assert.doesNotMatch(html,/\+987|\+49/);
  const missing = walletProfit({...profile,pnl:null},now);
  assert.equal(missing,'');
  assert.equal(walletProfit({...profile,pnl:{...profile.pnl,at:now+1}},now),'');
});

test('holding amounts and cost basis remain independent when a transfer changes the balance', () => {
  const assets = walletAssets(profile,{now});
  assert.deepEqual(assets.map(p=>p.pnlSol),[2,-4]);
  assert.ok(assets.every(p=>p.tokens===undefined));
  const balances = walletAssets(profile,{now,kind:'positions'});
  assert.deepEqual(balances,[{mint,tokens:3,valueSol:49}]);
  assert.deepEqual(walletAssets(profile,{now,order:'activity'}).map(p=>p.trades),[9,3]);
  assert.deepEqual(walletAssets(profile,{now,order:'low'}).map(p=>p.pnlSol),[-4,2]);
});

test('unknown amounts sort last and duplicate mints or mismatched wallets cannot supply records', () => {
  const unknown = {mint:'D'.repeat(44),pnlSol:null};
  const pnl = {...profile.pnl,coins:[...profile.pnl.coins,unknown,{...profile.pnl.coins[0],pnlSol:44}]};
  for (const order of ['low','high']) {
    assert.deepEqual(walletAssets({...profile,pnl},{now,order}).map(t=>t.pnlSol),[-4,null]);
  }
  const profiles = new Map([[address,{profile:{...profile,address:other}}]]);
  assert.equal(walletView({...settings,profiles,period:'recent'}).prints.length,0);
  assert.equal(walletView({...settings,profiles,period:'history'}).profile,undefined);
});
