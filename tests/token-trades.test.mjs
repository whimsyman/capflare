import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenTape } from '../web/token-trades.js';

const now = Date.UTC(2026, 11, 15, 18), minute = 60_000;
const mint = 'A'.repeat(44), first = 'B'.repeat(44), second = 'C'.repeat(44);
const t = {chain:'solana', address:mint, id:'solana:' + mint};
const row = (age, side = 'buy', patch = {}) => ({
  mint, address:first, time:now - age * minute, side, sol:3, usd:140.75,
  usdEstimated:false, venue:'PumpSwap', ...patch
});
const render = (trades, sales = [], options = {}) =>
  tokenTape(t, {trades, sales, asOf:now, reportedTime:true}, options, now);
const buttons = html => [...html.matchAll(/data-inspect-wallet="([^"]+)"/g)].map(match => match[1]);

test('matches the exact token mint and rejects invalid addresses or inconsistent networks', () => {
  const valid = row(3);
  const trades = [valid, null, ...[
    {mint: mint.slice(0, -1) + 'a'}, {mint: second}, {chain:'ethereum'},
    {address: 'A'.repeat(32)}, {address:'BTC<bad>'}, {side:'transfer'}, {time:now + 1}, {time:NaN}
  ].map(patch => ({...valid, ...patch}))];
  assert.deepEqual(buttons(render(trades)), [first]);
  for (const patch of [{chain:'base'}, {id:'solana:' + second}, {address:'invalid'}])
    assert.equal(tokenTape({...t, ...patch}, {trades}, {}, now), '');
});

test('keeps only the last hour of tape and twenty minutes of creator sales', () => {
  const html = render([row(60), row(59)], [
    row(20, 'sell'), row(3, 'sell', {address:second}), row(1, 'buy'), row(-1, 'sell')
  ]);
  assert.deepEqual(buttons(html), [second, first]);
  assert.match(html, /Creator/);
  assert.match(html, /1h sample/);
  assert.match(html, /20m of creator sales/);
  assert.match(html, /Large trades as of/);
  assert.match(html, /2 wallets/);
});

test('pairs creator and tape sales one for one without dropping separate fills or mutating the input', () => {
  const sale = Object.freeze(row(3, 'sell', {slot:1, usd:null}));
  const overlap = row(3.01, 'sell', {slot:1, creator:true});
  const tape = Object.freeze([sale, {...sale}, {...sale, slot:2}]);
  const html = render(tape, [overlap, row(4, 'sell', {slot:3})]);
  assert.equal(buttons(html).length, 4);
  assert.equal(html.match(/class="tt-tag">Creator/g).length, 2);
  assert.equal(sale.creator, undefined);
  assert.match(html, /\$140\.75/);
  assert.equal(buttons(render([sale], [{...sale, slot:undefined}])).length, 1);
  assert.equal(buttons(render([sale], [{...sale, sol:4}])).length, 2);
  assert.equal(buttons(render([{...sale, index:0}], [{...sale, index:1}])).length, 2);
  assert.equal(buttons(render([{...sale, pool:mint}], [{...sale, pool:first}])).length, 2);
});

test('all, buy and sell filters update wallet counts and values before expansion', () => {
  const rows = Array.from({length:10}, (_, i) => row(i, i < 8 ? 'buy' : 'sell',
    {address:i < 8 ? first : second, sol:i + 1}));
  const all = render(rows);
  assert.equal(buttons(all).length, 5);
  assert.match(all, /data-do="expandTape" aria-expanded="false"/);
  assert.match(all, /Show all 10 trades/);
  assert.match(all, /data-trade-side="all" aria-pressed="true"/);
  const buys = render(rows, [], {side:'buy', expanded:true});
  assert.equal(buttons(buys).length, 8);
  assert.match(buys, /data-trade-side="buy" aria-pressed="true"/);
  assert.match(buys, /Show fewer/);
  assert.doesNotMatch(buys, /9 SOL/);
  const sells = render(rows, [], {side:'sell'});
  assert.deepEqual(buttons(sells), [second, second]);
  assert.match(sells, /1 wallet</);
  assert.match(sells, /data-trade-side="sell" aria-pressed="true"/);
  assert.doesNotMatch(sells, /data-do="expandTape"/);
});

test('empty and delayed feeds retain coverage labels and a link to wallets', () => {
  for (const html of [render([]), tokenTape(t, null, {}, now), render([row(1)], [], {side:'sell'})]) {
    assert.match(html, /href="#wallets"/);
    assert.equal(buttons(html).length, 0);
  }
  const report = {asOf:now - 4 * minute, trackedAsOf:now - 7 * minute, salesAsOf:now - 5 * minute};
  const delayed = tokenTape(t, report, {}, now);
  assert.equal(delayed.match(/delayed/g).length, 3);
  assert.match(delayed, /Large trades checked/);
});

test('estimates are labeled, unknown values remain blank, and public data are escaped', () => {
  const html = render([
    row(2, 'sell', {usdEstimated:true, venue:'<img onerror="alert(1)">', netSol:98765}),
    row(1, 'buy', {sol:null, usd:null}),
    row(3, 'buy', {sol:.000001, usd:.002})
  ]);
  assert.match(html, /≈\$140\.75/);
  assert.match(html, /sampled SOL rate/);
  assert.match(html, /&lt;0\.0001 SOL/);
  assert.match(html, /&lt;\$0\.01/);
  assert.match(html, /tt-amount">—/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img|98765|profit|Infinity|NaN|undefined/);
});
