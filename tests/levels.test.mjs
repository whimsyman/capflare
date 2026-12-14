import test from 'node:test';
import assert from 'node:assert/strict';
import { createLevels } from '../web/levels.js';

const start = Date.UTC(2026, 0, 1);
const asset = { id: 'solana:SampleAddress123456', chain: 'solana', address: 'SampleAddress123456' };
const quote = (price, seconds = 0, fields = {}) => ({
  ...asset, price, observedAt: start + seconds * 1000, symbol: 'TEST',
  source: 'DEX Screener', pairAddress: 'pool-1', ...fields
});

function tracker(initial = null) {
  let value = initial;
  const notices = [];
  const api = createLevels({
    get: () => structuredClone(value),
    store: (key, data) => { assert.equal(key, 'levels'); value = structuredClone(data); },
    toast: text => notices.push(text)
  });
  return { ...api, notices, stored: () => value,
    scan: (price, seconds = 0, fields = {}) => api.observe([quote(price, seconds, fields)], start + seconds * 1000) };
}

test('above and below alerts each fire once on a new crossing, including exact touches', () => {
  const a = tracker();
  a.scan(.0001);
  a.add(asset.id, 'above', .00012, start);
  a.add(asset.id, 'below', .00008, start);
  assert.deepEqual(a.watchlist(), [asset]);
  assert.equal(a.scan(.00011, 10).length, 0);
  assert.equal(a.scan(.00012, 20)[0].target, .00012);
  assert.equal(a.scan(.00014, 30).length, 0);
  assert.equal(a.scan(.00007, 40)[0].direction, 'below');
  assert.equal(a.scan(.00015, 50).length, 0);
  assert.equal(a.notices.length, 2);
  assert.deepEqual(a.watchlist(), []);
  assert.deepEqual(a.stored().history.map(r => r.price), [.00007, .00012]);
});

test('restarting and gaps require a new baseline, with no replay of triggered alerts', () => {
  const a = tracker();
  a.scan(1);
  a.add(asset.id, 'above', 2, start);
  const restored = tracker(a.stored());
  assert.equal(restored.scan(3, 5).length, 0);
  assert.equal(restored.scan(1, 10).length, 0);
  assert.equal(restored.scan(4, 200).length, 0);
  restored.scan(1, 210);
  assert.equal(restored.scan(2, 220).length, 1);
  const done = tracker(restored.stored());
  assert.equal(done.count(), 0);
  assert.equal(done.scan(3, 240).length, 0);
});

test('ignore stale, invalid, future, duplicate and unrelated quotes', () => {
  const a = tracker();
  a.scan(10);
  a.add(asset.id, 'above', 11, start);
  const invalid = [quote(12, 0), quote(12, -1), quote(12, 20), quote(NaN, 5),
    quote(12, 7, { id: 'solana:OtherAddress123456' }), quote(12, 3, { source: 'Jupiter', staleFlow: true })];
  assert.deepEqual(a.observe(invalid, start + 10_000), []);
  assert.deepEqual(a.observe([quote(12, 1)], start + 95_000), []);
  assert.equal(a.observe([quote(12, 100), quote(10, 99)], start + 100_000).length, 1);
  assert.equal(a.scan(12, 100).length, 0);
});

test('pool and quote-source changes rebase until a comparable quote arrives', () => {
  const a = tracker();
  a.scan(10);
  a.add(asset.id, 'below', 8, start);
  assert.equal(a.scan(5, 5, { pairAddress: 'pool-2' }).length, 0);
  a.scan(10, 10);
  assert.equal(a.scan(5, 15, { source: 'Jupiter' }).length, 0);
  a.scan(9, 25);
  assert.equal(a.scan(7, 30).length, 1);
});

test('a provider time gap resets the crossing baseline even when requests are close together', () => {
  const a = tracker();
  a.scan(1, 0, { priceAt: start - 80_000 });
  a.add(asset.id, 'above', 2, start);
  assert.equal(a.scan(3, 100).length, 0);
  assert.equal(a.scan(1, 110).length, 0);
  assert.equal(a.scan(2, 120).length, 1);
  const b = tracker();
  b.scan(1, 0, { priceAt: start - 80_000 });
  b.add(asset.id, 'above', 2, start);
  assert.equal(b.scan(3, 40).length, 1);
});

test('creation rejects absent, stale, duplicate, invalid or already-crossed targets', () => {
  const a = tracker();
  assert.throws(() => a.add(asset.id, 'above', 2, start), /fresh/);
  a.scan(1);
  assert.throws(() => a.add(asset.id, 'below', 1, start), /below/);
  assert.throws(() => a.add(asset.id, 'above', .8, start), /above/);
  assert.throws(() => a.add(asset.id, 'above', Infinity, start), /positive/);
  assert.throws(() => a.add(asset.id, 'below', 0, start), /positive/);
  assert.throws(() => a.add(asset.id, 'above', 2, start + 95_000), /fresh/);
  a.add(asset.id, 'above', 2, start);
  assert.throws(() => a.add(asset.id, 'above', 2, start), /already/);
});

test('a gap through multiple targets creates distinct records and one in-app notice', () => {
  const a = tracker({ pending: [null, { id: 'broken' }], history: 'bad' });
  a.scan(1);
  a.add(asset.id, 'above', 1.5, start);
  a.add(asset.id, 'above', 2, start);
  assert.equal(a.scan(2.5, 40).length, 2);
  assert.equal(a.stored().history.length, 2);
  assert.equal(a.notices.length, 1);
});

test('a conflicting second source stops new alerts and rebases pending ones',()=>{
  const t=tracker();
  t.scan(10);
  t.add(asset.id,'above',11,start);
  assert.equal(t.scan(12,10,{reference:{source:'Jupiter',at:start+9000,price:9}}).length,0);
  assert.throws(()=>t.add(asset.id,'below',9,start+12000),/fresh/);
  assert.equal(t.scan(12,20).length,0);
  t.scan(10,30);
  assert.equal(t.scan(11,40).length,1);
});
