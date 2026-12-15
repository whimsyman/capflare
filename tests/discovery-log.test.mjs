import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, SIGNAL_GRACE } from '../web/signals.js';
import { trackDiscovery, discoveryDue, discoveryStats } from '../web/discovery-log.js';

const now = Date.UTC(2026, 3, 1), minute = 60_000;
const quote = (at, price = 2, stage = 'Building', patch = {}) => ({
  id: 'solana:token', chain: 'solana', address: 'token', source: 'DEX Screener', pairAddress: 'pool',
  price, priceAt: at, observedAt: at,
  discovery: {stage, score: stage === 'Sustained' ? 80 : 54, eligible: stage !== 'Excluded'}, ...patch
});
const start = () => trackDiscovery([], [quote(now)], now);
const row = (log, stage) => log.find(e => e.stage === stage);

test('independent first entry and fixed basis per stage, including overlapping checkpoints', () => {
  let log = start();
  log = trackDiscovery(log, [quote(now + minute, 3)], now + minute);
  assert.equal(log.length, 1);
  assert.equal(log[0].price, 2);
  const second = now + 3 * minute;
  log = trackDiscovery(log, [quote(second, 4, 'Sustained')], second);
  assert.equal(log.length, 2);
  const at = now + 18 * minute;
  assert.equal(discoveryDue(log, at).length, 1);
  log = trackDiscovery(log, [quote(at, 3, 'Excluded')], at);
  assert.equal(discoveryDue(log, at).length, 0);
  for (const entry of log) assert.equal(entry.checkpoints[15], 3);
  const check = now + 19 * minute;
  log = trackDiscovery(log, [quote(check, 5, 'Building')], check);
  assert.equal(log.length, 2);
  assert.deepEqual(log.map(e => [e.stage, e.start, e.price, e.checkpoints[15]]), [
    ['Sustained', second, 4, 3], ['Building', now, 2, 3]
  ]);
  const [building, sustained] = discoveryStats(log, now + 23 * minute);
  assert.equal(building.results[0].up, 1);
  assert.equal(sustained.results[0].up, 0);
  assert.equal(building.results[0].n, 1);
  assert.equal(sustained.results[0].n, 1);
});

test('same address on another chain, pool or provider cannot close an outstanding mark', () => {
  const second = now + minute;
  const log = trackDiscovery(start(), [quote(second, 3, 'Sustained', {pairAddress: 'B'})], second);
  const at = now + 16 * minute;
  const missing = trackDiscovery(log, [
    quote(at, 7, 'Excluded', {id: 'base:token', chain: 'base'}),
    quote(at, 7, 'Excluded', {source: 'Jupiter'}),
    quote(at, 7, 'Excluded', {pairAddress: 'C'})
  ], at);
  assert.deepEqual(missing, log);
  const both = trackDiscovery(log, [
    quote(at, 5, 'Excluded', {pairAddress: 'B'}), quote(at, 1, 'Excluded')
  ], at);
  assert.equal(row(both, 'Building').checkpoints[15], 1);
  assert.equal(row(both, 'Sustained').checkpoints[15], 5);
  assert.equal(discoveryDue(both, at).length, 0);
});

test('only reliable marks on or after the target and through the grace deadline count', () => {
  const target = now + 15 * minute, log = start();
  assert.equal(discoveryDue(log, target - 30_001).length, 0);
  assert.equal(discoveryDue(log, target - 30_000).length, 1);
  assert.equal(discoveryDue(log, target + SIGNAL_GRACE).length, 1);
  assert.equal(discoveryDue(log, target + SIGNAL_GRACE + 1).length, 0);
  for (const patch of [
    {priceAt: target - 1}, {priceAt: target + 1}, {observedAt: target + 1}, {price: NaN},
    {price: 0}, {reference: {at: target, price: 1, source: 'Jupiter'}}
  ]) {
    const invalid = quote(target, 8, 'Building', patch);
    assert.deepEqual(trackDiscovery(log, [invalid], target), log);
    assert.deepEqual(trackDiscovery([], [invalid], target - 121_000), []);
  }
  const deadline = target + SIGNAL_GRACE;
  assert.equal(trackDiscovery(log, [quote(deadline, 5)], deadline)[0].checkpoints[15], 5);
  assert.deepEqual(trackDiscovery(log, [quote(deadline, 5)], deadline + 1), log);
  assert.deepEqual(trackDiscovery(log, [quote(deadline, 5, 'Excluded', {priceAt: target})], deadline), log);
  const hour = now + 60 * minute;
  const update = trackDiscovery(log, [quote(hour, 1)], hour);
  assert.deepEqual(update[0].checkpoints, {60: 1});
  const [building] = discoveryStats(update, hour + SIGNAL_GRACE);
  assert.deepEqual(building.results[0], {minutes: 15, n: 0, elapsed: 1, up: 0, median: null});
  assert.equal(building.results[1].n, 1);
});

test('all four horizons freeze the first matching price and the closing quote cannot re-enter', () => {
  let log = start();
  for (const minutes of [15, 60, 360, 1440]) {
    const at = now + minutes * minute;
    assert.equal(discoveryDue(log, at).length, 1);
    const tick = quote(at, minutes);
    log = trackDiscovery(log, [tick], at);
    assert.equal(log.length, 1);
    assert.equal(discoveryDue(log, at).length, 0);
    assert.equal(log[0].checkpoints[minutes], minutes);
    assert.deepEqual(trackDiscovery(log, [tick], at + 5000), log);
  }
  const closed = now + DAY;
  assert.equal(log[0].current, 1440);
  assert.equal(log[0].final, true);
  assert.equal(discoveryStats(log, closed)[0].results[3].elapsed, 0);
  assert.equal(discoveryStats(log, closed + SIGNAL_GRACE)[0].results[3].n, 1);
  const again = trackDiscovery(log, [quote(closed + minute, 4)], closed + minute);
  assert.equal(again.length, 2);
  assert.equal(again[0].start, closed + minute);
  assert.equal(again[0].price, 4);
  assert.equal(again[1].price, 2);
});

test('a missed day stays missing and an expired window cannot suppress a new entry', () => {
  const next = now + DAY + SIGNAL_GRACE + 1;
  const log = trackDiscovery(start(), [quote(next, 4)], next);
  const stats = discoveryStats(log, next);
  assert.equal(stats[0].count, 2);
  assert.equal(stats[1].count, 0);
  assert.deepEqual(stats[0].results[3], {minutes: 1440, n: 0, up: 0, elapsed: 1, median: null});
  assert.equal(trackDiscovery(log, [], now + 14 * DAY).length, 1);
  assert.equal(discoveryStats(log, next + 14 * DAY)[0].count, 0);
  assert.deepEqual(discoveryDue(log, next + 14 * DAY), []);
});

test('medians require 20 observed outcomes and at least 85% coverage separately per stage', () => {
  const [basis] = start();
  const entries = (total, marked) => Array.from({length: total}, (_, i) => ({
    ...basis, id: 'solana:' + i, checkpoints: i < marked ? {15: i % 2 === 0 ? 1 : 4} : {}
  }));
  const stage = rows => discoveryStats(rows, now + 20 * minute)[0];
  assert.equal(stage(entries(19, 19)).results[0].median, null);
  assert.equal(stage(entries(24, 20)).results[0].median, null);
  const ready = stage(entries(40, 34));
  assert.deepEqual(ready.results[0], {minutes: 15, n: 34, up: 17, elapsed: 40, median: .25});
  assert.equal(ready.results[1].median, null);
  assert.equal(ready.count, 40);
});

test('a full log never drops open windows to make room for new admissions', () => {
  const [basis] = start();
  const full = Array.from({length: 2400}, (_, i) => ({...basis, id: 'solana:' + i}));
  const at = now + 15 * minute;
  const blocked = trackDiscovery(full, [quote(at), quote(at, 12, 'Excluded', {id: 'solana:2399'})], at);
  assert.equal(blocked.length, full.length);
  assert.equal(blocked.at(-1).checkpoints[15], 12);
  assert.equal(blocked.some(e => e.id === basis.id), false);
  const older = {...basis, id: 'solana:old', start: now - 4 * DAY};
  const newer = {...older, id: 'solana:recent', start: now - 2 * DAY};
  const admitted = trackDiscovery([older, newer, ...blocked.slice(2)], [quote(at)], at);
  assert.equal(admitted.length, full.length);
  assert.equal(admitted[0].id, basis.id);
  assert.equal(admitted.at(-1).id, newer.id);
  assert.equal(admitted.some(e => e.id === older.id), false);
});
