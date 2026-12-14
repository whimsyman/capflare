import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchBenchmarks} from '../web/benchmarks.js';

const minute = 60_000, step = 5*minute;
const end = Date.UTC(2026, 11, 14, 15, 20);
const keys = {XBTUSD:'XXBTZUSD', ETHUSD:'XETHZUSD', SOLUSD:'SOLUSD'};
const row = (time, value) => [time/1000, String(value), String(value), String(value), String(value), String(value), '1.5', 3];
const data = (key, rows) => Response.json({error:[], result:{[key]:rows, last:rows.at(-2)?.[0]}});
function mock(t, respond) {
  t.mock.method(Date,'now',()=>end+10_000);
  return t.mock.method(globalThis,'fetch',async (url, options) => {
    const params = new URL(url).searchParams;
    return respond(params.get('pair'),Number(params.get('interval'))*minute,options);
  });
}

test('benchmarks use the latest completed 5m close and exact boundary prices', async t => {
  const fetch = mock(t, (pair, interval) => data(keys[pair], [
    row(end-1440*minute-interval, 50), row(end-60*minute-interval, 125),
    row(end-interval, 100), row(end, 2000)
  ]));
  const values = await fetchBenchmarks();
  assert.deepEqual(values.map(v=>v.symbol), ['BTC','ETH','SOL']);
  for (const v of values) {
    assert.equal(v.price,100);
    assert.equal(v.time,end);
    assert.ok(Math.abs(v.h1+20) < 1e-10);
    assert.equal(v.h24,100);
  }
  for (const {arguments:[url,opts]} of fetch.mock.calls) {
    assert.equal(new URL(url).origin, 'https://api.kraken.com');
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'error');
    assert.ok(opts.signal instanceof AbortSignal);
  }
});

test('wrong pairs, stale candles and partial failures cannot fill missing benchmarks', async t => {
  mock(t, pair => {
    if(pair==='XBTUSD')return data('XBTUSD',[row(end-step,11),row(end,12)]);
    if(pair==='ETHUSD')return data(keys[pair],[row(end-2*step,15),row(end-step,16)]);
    return data(keys[pair],[row(end-60*minute,27),row(end-step,24),row(end,20)]);
  });
  assert.deepEqual(await fetchBenchmarks(),[{symbol:'SOL',time:end,price:24,h1:null,h24:null}]);
});

test('skips malformed, empty and failed feeds including rate limits', async t => {
  mock(t, pair => {
    if(pair==='XBTUSD')throw new Error('offline');
    if(pair==='ETHUSD')return new Response(null,{status:429});
    const bad = row(end-step,12);
    bad[2] = '1';
    return data('SOLUSD',[bad,row(end,12)]);
  });
  assert.deepEqual(await fetchBenchmarks(), []);
});

const sample = intervalMs => Object.assign([
  {time:end-intervalMs,price:5,open:4,high:6,low:3,volume:210},
  {time:end,price:7,open:6,high:8,low:5,volume:420}
],{solRate:50,estimated:true,source:'Meteora DAMM v2 (≈ USD at current SOL/USD)',pairAddress:'pool',intervalMs});

test('each SOL bar uses its own close rate once, preserves USD volume and shares in-flight requests per interval', async t => {
  const {historicalSol} = await import('../web/benchmarks.js?matched');
  const fetch = mock(t, (pair, interval) => data(keys[pair], [
    row(end-2*interval,100),row(end-interval,25),row(end,500)
  ]));
  const bars = sample(minute);
  const [result,other] = await Promise.all([historicalSol(bars),historicalSol(sample(minute))]);
  assert.deepEqual(result, other);
  assert.deepEqual(result[0],{time:end-minute,price:10,open:8,high:12,low:6,volume:210});
  assert.deepEqual(result[1],{time:end,price:3.5,open:3,high:4,low:2.5,volume:420});
  assert.equal(result.estimated,true);
  assert.equal(result.pairAddress,'pool');
  assert.match(result.source,/Kraken SOL\/USD 1m closes/);
  assert.equal(await historicalSol(result), result);
  assert.deepEqual(bars,sample(minute));
  assert.deepEqual(await historicalSol(bars),result);
  assert.equal(fetch.mock.callCount(),1);
  assert.match((await historicalSol(sample(step))).source,/Kraken SOL\/USD 5m closes/);
  assert.equal(fetch.mock.callCount(),2);
});

test('a missing FX bucket keeps the whole original series on one basis', async t => {
  const {historicalSol} = await import('../web/benchmarks.js?unmatched');
  const fetch = mock(t, pair => data(keys[pair],[row(end-minute,54),row(end,62)]));
  for(const bars of [[],sample(30*minute),Object.assign(sample(minute),{estimated:false}),
    Object.assign(sample(minute),{solRate:null})]) assert.equal(await historicalSol(bars),bars);
  assert.equal(fetch.mock.callCount(),0);
  const bars = sample(minute);
  assert.equal(await historicalSol(bars),bars);
  assert.deepEqual(bars,sample(minute));
  assert.equal(fetch.mock.callCount(),1);
});
