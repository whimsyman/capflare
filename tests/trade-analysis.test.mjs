import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTrades } from '../web/trade-analysis.js';

const now = Date.UTC(2026, 1, 3, 12), minute = 60_000;
const address = 'W'.repeat(44), other = 'w'.repeat(44);
const mint = 'A'.repeat(40) + 'pump', second = 'a'.repeat(40) + 'pump';
const trade = (side, sol, age, patch = {}) => ({
  address, mint, symbol: 'ABC', side, sol, time: now - age * minute, venue: 'PumpSwap', ...patch
});
const read = (rows, profile) => analyzeTrades(rows, address, now, profile);

test('groups the exact wallet and mint even when names or case resemble each other', () => {
  const rows = Object.freeze([
    trade('sell', 7, 3, {address: other}), trade('buy', 2, 2),
    trade('sell', 4, 1, {mint: second}), trade('sell', 1, 5)
  ].map(Object.freeze));
  const result = read(rows);
  assert.equal(result.count, 3);
  assert.equal(result.buys, 1);
  assert.equal(result.sells, 2);
  assert.equal(result.spentSol, 2);
  assert.equal(result.receivedSol, 5);
  assert.equal(result.flowSol, 3);
  assert.equal(result.firstAt, now - 5 * minute);
  assert.equal(result.lastAt, now - minute);
  assert.deepEqual(result.groups.map(g => g.mint), [second, mint]);
  assert.deepEqual(result.groups.map(g => g.flowSol), [4, -1]);
  assert.deepEqual(result.groups[1].trades.map(t => t.sol), [2, 1]);
  assert.deepEqual(result.trades.map(t => t.sol), [4, 2, 1]);
  assert.equal(result.groups[0].spentSol, 0);
  assert.equal(result.groups[0].realizedSol, null);
  assert.equal(result.groups[1].realizedSol, null);
});

test('partial amounts never turn into zero-cost purchases or spurious gains', () => {
  for (const missing of [null, undefined, 0, -1, NaN, Infinity, 1e40, '1']) {
    const rows = [
      trade('buy', 1, 2), trade('sell', 4, 1), trade('buy', missing, 3),
      trade('buy', 1, 4, {mint: second})
    ];
    const result = read(rows);
    for (const scope of [result, result.groups[0]]) {
      assert.equal(scope.missingSol, 1);
      assert.equal(scope.spentSol, null);
      assert.equal(scope.receivedSol, 4);
      assert.equal(scope.flowSol, null);
    }
    assert.equal(result.groups[1].flowSol, -1);
  }
  const sale = read([trade('sell', null, 2, {usd: 700, solUsd: 70})]);
  assert.equal(sale.receivedSol, null);
  assert.equal(sale.flowSol, null);
  const flat = read([trade('buy', .1, 2), trade('buy', .2, 1), trade('sell', .3, 0)]);
  assert.equal(flat.flowSol, 0);
  assert.equal(flat.spentSol, .3);
  assert.equal(read([trade('buy', .000000001, 0)]).flowSol, -.000000001);
});

test('provider realized amounts remain distinct from sample flows and live balances', () => {
  const rows = [trade('buy', 1, 4), trade('sell', 10, 1, {netSol: 99}),
    trade('sell', 1, 5, {mint: second})];
  const profile = {
    address, netSol: 99, spentSol: 100,
    positions: {at: now, mints: [{mint, tokens: 100, valueSol: 200}]},
    pnl: {at: now - 900 * minute, partial: true, realizedSol: 9, coins: [
      {mint, realizedSol: -3, costSol: 2, pnlSol: 4, unrealizedSol: 7},
      {mint: second, realizedSol: 0, pnlSol: 6, unrealizedSol: 6}
    ]}
  };
  const result = read(rows, profile);
  const [first, other] = result.groups;
  assert.equal(first.flowSol, 9);
  assert.equal(first.provider.at, profile.pnl.at);
  assert.equal(first.provider.partial, true);
  assert.equal(first.realizedSol, -3);
  assert.equal(first.provider.unrealizedSol, 7);
  assert.equal(other.realizedSol, 0);
  assert.ok(result.trades.every(t => t.realizedSol === null));
  assert.equal(read(rows.slice(0, 1), profile).groups[0].realizedSol, -3);
  assert.equal(read(rows, {...profile, pnl: null}).groups[0].realizedSol, null);
});

test('ambiguous, unrelated, undated and future provider records cannot supply a result', () => {
  const rows = [trade('sell', 15, 1)];
  const entry = {mint, realizedSol: 8};
  const pnl = {at: now, coins: [entry]};
  for (const profile of [
    {address: other, pnl}, {address, pnl: {...pnl, at: null}},
    {address, pnl: {...pnl, at: now + 1}},
    {address, pnl: {...pnl, coins: [entry, entry]}},
    {address, pnl: {...pnl, coins: [{...entry, mint: second}]}},
    {address, pnl: {...pnl, coins: [{mint, realizedSol: NaN, netSol: 20}]}}
  ]) {
    assert.equal(read(rows, profile).groups[0].realizedSol, null);
  }
});

test('raw trade metadata survives without fabricated decimals or execution prices', () => {
  const row = trade('buy', 1.25, 1, {
    slot: 100, index: 6, pool: second, solRaw: '1250000000', tokensRaw: '1234567890123456789'
  });
  const {trades, count} = read([row, {...row}]);
  assert.equal(count, 2);
  for (const field of ['slot', 'index', 'pool', 'solRaw', 'tokensRaw'])
    assert.equal(trades[0][field], row[field]);
  for (const field of ['signature', 'priceSol', 'tokenAmount', 'realizedSol'])
    assert.equal(trades[0][field], null);
  const signature = '3'.repeat(88);
  assert.equal(read([{...row, signature}]).trades[0].signature, signature);
  for (const value of ['3'.repeat(32), '0'.repeat(88), '../invalid', 12]) {
    assert.equal(read([{...row, signature:value}]).trades[0].signature, null);
  }
});

test('SOL per token uses only a known display quantity and actual SOL amount', () => {
  const buy = trade('buy', 1.25, 2, {tokens: 1250});
  const sell = trade('sell', 2, 1, {tokens: 500});
  const result = read([buy, sell]);
  assert.deepEqual(result.trades.map(t => t.tokenAmount), [500, 1250]);
  assert.deepEqual(result.trades.map(t => t.priceSol), [.004, .001]);
  assert.equal(result.trades[0].realizedSol, null);
  for (const change of [{tokens: 0}, {tokens: NaN}, {tokens: -2}, {tokens: 5e-324}, {sol: null}])
    assert.equal(read([{...sell, ...change}]).trades[0].priceSol, null);
});

test('invalid, empty and future samples do not produce financial results', () => {
  const invalid = [null, trade('other', 2, 1), trade('buy', 2, -1),
    trade('sell', 1, 2, {mint: '../../path'}), trade('buy', 1, 0, {time: NaN})];
  for (const result of [read(invalid), read(null), analyzeTrades([trade('buy', 1, 1)], '', now)]) {
    assert.equal(result.count, 0);
    assert.equal(result.flowSol, null);
    assert.equal(result.firstAt, null);
    assert.equal(result.lastAt, null);
    assert.deepEqual(result.groups, []);
  }
});

test('a full recent tape is counted before the display limit is applied', () => {
  const rows = Array.from({length: 2000}, (_, i) => trade(i % 2 ? 'buy' : 'sell', .012, i / 12));
  const result = read(rows);
  assert.equal(result.count, 2000);
  assert.equal(result.groups[0].count, 2000);
  assert.equal(result.spentSol, 12);
  assert.equal(result.receivedSol, 12);
  assert.equal(result.flowSol, 0);
});
