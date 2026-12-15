import test from 'node:test';
import assert from 'node:assert/strict';
import { measure } from '../web/signals.js';
import { discover, discoverySample } from '../web/discovery.js';
import { collectSetups } from '../web/radar.js';
import { observe, recentQuotes } from '../web/plots.js';

const minute = 60_000, now = Date.UTC(2026, 4, 1);
const pool = 'pool-A', source = 'DEX Screener';
function market(age = 0, patch = {}) {
  const at = now - age * minute;
  return measure({
    id: 'solana:token', address: 'token', chain: 'solana', source, pairAddress: pool,
    price: 1 - age * .003, priceAt: at, createdAt: now - 24 * 60 * minute,
    marketCap: 95_000, liquidity: 20_000 - age * 150,
    volume: {m5: 3600 - 400 * age, h1: 19_000}, change: {m5: 1.5, h1: 7, h6: 14, h24: 21},
    buys: {m5: 35 - age * 3}, sells: {m5: 16 - age},
    jupiter: {updatedAt: at, traders: 32 - 2 * age, holders: 630 - age * 2,
      buyVolume: 3000, sellVolume: 1450, organicBuyers: 6, organicVolume: 1000},
    ...patch
  }, at);
}
const earlier = market(6), middle = market(3);
const trail = (...rows) => [pool, source, rows.map(discoverySample)];
const normal = trail(earlier, middle);
const score = (t = market(), ranges = normal, local = [], at = now) => discover(t, ranges, local, at);
const localPoint = t => ({id: t.id, source, time: t.priceAt, pairAddress: pool,
  price: t.price, volume: t.volume, liquidity: t.liquidity, discoverySample: discoverySample(t)});
const attention = {ranks: [
  {source: 'Jupiter', rank: 7, at: now, window: '5m', previousRank: 15, previousAt: now - minute},
  {source: 'GeckoTerminal', rank: 17, at: now - 30_000, window: '1h'}
]};

test('separate five-minute windows, repeated buying and broad participation support the top stage', () => {
  const result = score();
  assert.equal(result.stage, 'Sustained');
  assert.equal(result.samples, 3);
  assert.equal(result.span, 6 * minute);
  assert.equal(result.eligible, true);
  assert.ok(result.score >= 60);
  assert.match(result.reasons.join(' '), /separate 5m.*3×.*Holders up/);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(discoverySample(earlier).slice(0, 5),
    [earlier.priceAt, earlier.price, earlier.liquidity, earlier.volume.m5, earlier.marketCap]);
  // Combining client and collector history must be deterministic.
  assert.deepEqual(score(market(), trail(earlier), [localPoint(middle)]), result);
  assert.deepEqual(score(market(), normal, [middle, earlier, middle]), result);
});

test('browser quote history and collector snapshots produce identical readings across scans', () => {
  let previous;
  const stages = [];
  for (const age of [6, 3, 0]) {
    const t = market(age);
    const {state, report} = collectSetups([t], previous, t.observedAt);
    const local = recentQuotes(t);
    assert.deepEqual(discover(t, null, local, t.observedAt), t.discovery);
    assert.deepEqual(discover(t, report.ranges[t.id], local, t.observedAt), t.discovery);
    stages.push(t.discovery.stage);
    observe([t], t.observedAt);
    previous = JSON.parse(JSON.stringify(state));
  }
  assert.deepEqual(stages, ['Watching', 'Building', 'Sustained']);
});

test('rapid polling, reused snapshots and stale collector trails do not multiply votes', () => {
  const t = market();
  const flash = score(t, trail(market(.5), market(1), t));
  assert.equal(flash.stage, 'Watching');
  assert.equal(flash.samples, 1);
  assert.equal(flash.span, 0);
  assert.equal(flash.eligible, false);
  const repeated = {...t, observedAt: now - 3 * minute, priceAt: now - 3 * minute};
  assert.equal(score(t, trail(earlier, repeated)).stage, 'Watching');
  const replayed = {...earlier, volume: t.volume, buys: t.buys, sells: t.sells};
  assert.equal(score(t, trail(replayed, middle)).stage, 'Building');
  const fading = market(3, {buys: {m5: 12}, sells: {m5: 50}});
  assert.equal(score(t, trail(earlier, fading)).stage, 'Watching');
  assert.equal(score(t, trail(middle)).stage, 'Building');
  assert.equal(score(t, trail(market(4), middle)).stage, 'Building');
  assert.equal(score(t, trail(market(9), middle)).stage, 'Building');
  assert.equal(score(t, trail(market(5), middle)).stage, 'Sustained');
  assert.ok(score().score > score(t, trail(middle)).score);
});

test('history is tied to the exact pool, feed, asset and past clock', () => {
  for (const ranges of [['elsewhere', source, normal[2]], [pool, 'Jupiter', normal[2]], null,
    trail(market(-1)), [pool, source, [null, [], [now - 2 * minute, NaN]]]]) {
    assert.equal(score(market(), ranges).samples, 1);
  }
  for (const patch of [{pairAddress: 'other'}, {id: 'solana:other'}, {source: 'other'},
    {estimated: true}, {time: now}]) {
    assert.equal(score(market(), null, [{...localPoint(middle), ...patch}]).samples, 1);
  }
  const legacy = [pool, source, normal[2].map(row => row.slice(0, 5))];
  const measured = score(market(), legacy);
  assert.equal(measured.stage, 'Watching');
  assert.match(measured.reasons.join(' '), /earlier 5m volume/);
  assert.doesNotMatch(measured.reasons.join(' '), /Holders up/);
});

test('broadening requires comparable fresh participant observations', () => {
  const t = market();
  const missing = score(market(0, {jupiter: undefined}));
  assert.equal(missing.stage, 'Building');
  assert.ok(missing.warnings.includes('Trader breadth unavailable'));
  assert.equal(missing.parts.find(([name]) => name === 'Participation')[1], 0);
  for (const updatedAt of [undefined, now + 1, now - 4 * minute]) {
    const old = score(market(0, {jupiter: {...t.jupiter, updatedAt}}));
    assert.equal(old.parts.find(([name]) => name === 'Participation')[1], 0);
    assert.equal(old.stage, 'Building');
  }
  const gecko = {traders: 25, at: now};
  const geckoOnly = market(0, {jupiter: undefined, gecko});
  // Never compare Jupiter's token-wide traders with Gecko's pool traders.
  assert.equal(score(geckoOnly).stage, 'Building');
  const prior = market(6, {gecko: {traders: 15, at: earlier.priceAt}});
  assert.equal(score(geckoOnly, trail(prior, middle)).stage, 'Sustained');
  assert.equal(score(market(0, {jupiter: undefined, gecko: {...gecko, at: now - 4 * minute}})).stage, 'Building');
  const replay = market(0, {jupiter: {...t.jupiter, updatedAt: now - 2 * minute}});
  assert.equal(score(replay).stage, 'Building');
  // A slow enrichment callback must expire breadth even if the quote itself is fresh.
  const delayed = score(replay, normal, [], now + minute + 1);
  assert.equal(delayed.parts.find(([name]) => name === 'Participation')[1], 0);
});

test('same-pool buyer counts detect concentrated trades and do not double-count sellers', () => {
  const poolMarket = (age, buyers) => market(age, {gecko: {
    at: now - age * minute, buyers, sellers: 10
  }});
  const high = score(poolMarket(0, 20), trail(poolMarket(6, 13), middle));
  assert.equal(high.stage, 'Sustained');
  assert.match(high.reasons.join(' '), /20 pool buyers/);
  assert.equal(score(poolMarket(0, 20)).stage, 'Building');
  const concentrated = score(poolMarket(0, 2));
  assert.equal(concentrated.stage, 'Excluded');
  assert.match(concentrated.warnings.join(' '), /very few pool buyers/);
});

test('public rankings corroborate activity without qualifying a flash or rewarding paid placement', () => {
  const organic = market(0, {attention});
  const result = score(organic);
  assert.deepEqual(result.sources.sort(), ['GeckoTerminal', 'Jupiter']);
  assert.equal(result.score - score().score, 6);
  assert.equal(score(organic, null).stage, 'Watching');
  const paid = score(market(0, {attention, boosted: true}));
  assert.equal(paid.stage, 'Building');
  assert.ok(paid.warnings.includes('Paid promotion detected'));
  assert.equal(paid.parts.find(([name]) => name === 'Public trends')[1], 0);
  assert.ok(paid.score < score().score);
  const untrusted = {ranks: [{...attention.ranks[0], at: now - 181_000},
    {...attention.ranks[1], at: now + 1}]};
  assert.deepEqual(score(market(0, {attention: untrusted})), score());
});

test('dangerous or unreliable activity never qualifies, even on a trending token', () => {
  const t = market();
  for (const patch of [
    {priceAt: now - 120_001}, {reference: {source: 'Jupiter', price: 2, at: now}},
    {pairAddress: null}, {liquidity: 12_000}, {liquidity: 1000},
    {wallet: {launchBuyout: true}}, {jupiter: {...t.jupiter, mintAuthorityDisabled: false}},
    {jupiter: {...t.jupiter, holders: 100}}, {jupiter: {...t.jupiter, traders: 3}},
    {buys: {m5: 420}, sells: {m5: 140}}, {sells: {m5: 0}}, {change: {m5: -10, h1: 2}},
    {volume: {m5: 55_000, h1: 57_000}}
  ]) {
    const result = score(market(0, {attention, ...patch}));
    assert.equal(result.stage, 'Excluded', JSON.stringify(patch));
    assert.equal(result.score, 0);
    assert.equal(result.eligible, false);
    assert.ok(result.warnings.length);
  }
  const expired = score(t, normal, [], now + 120_001);
  assert.equal(expired.stage, 'Excluded');
  assert.ok(expired.warnings.includes('Quote expired'));
  assert.deepEqual(expired.reasons, []);
});

test('a move already underway, declining pace or contradictory dollar volume suppresses early ranking', () => {
  assert.equal(score(market(0, {change: {m5: 18, h1: 26}})).stage, 'Extended');
  const prior = market(6, {volume: {m5: 8000, h1: 15_000}});
  assert.equal(score(market(), trail(prior, middle)).stage, 'Watching');
  for (const buyVolume of [1, 0]) {
    const result = score(market(0, {jupiter: {...market().jupiter, buyVolume}}));
    assert.equal(result.stage, 'Watching');
    assert.match(result.warnings.join(' '), /sell volume/);
  }
});

test('visible components always reconcile to the final bounded score', () => {
  for (const t of [market(), market(0, {attention}), market(0, {liquidity: 0}), market(0, {boosted: true}),
    market(0, {volume: {m5: null, h1: null}, buys: {}, sells: {}, jupiter: null})]) {
    for (const ranges of [null, trail(middle), normal]) {
      const result = score(t, ranges);
      assert.equal(result.parts.reduce((a, [, , max]) => a + max, 0), 100);
      assert.ok(result.parts.every(([, p, max]) => Number.isInteger(p) && p >= 0 && p <= max));
      assert.equal(result.parts.reduce((a, [, p]) => a + p, 0) - result.penalty, result.score);
      assert.ok(result.score >= 0 && result.score <= 100);
      assert.doesNotMatch([...result.reasons, ...result.warnings].join(' '), /null|NaN|Infinity|undefined/);
    }
  }
});
