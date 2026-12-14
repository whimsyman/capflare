import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY, HOUR, defaults, groups, logThreshold, matches, measure, trackSignals
} from '../web/signals.js';

const now = Date.UTC(2026, 0, 1);
const minute = 60_000;
const token = {
  id: 'solana:mint1', chain: 'solana', address: 'mint1', symbol: 'TEST',
  price: 1, marketCap: 100_000, liquidity: 20_000, createdAt: now - 2 * HOUR,
  volume: { m5: 5000, h1: 16_000 }, change: { m5: 20, h1: 60 },
  buys: { m5: 30 }, sells: { m5: 10 }
};
const observed = (changes = {}) => measure({ ...token, ...changes }, now);
const signal = observed();

test('acceleration compares against previous non-overlapping intervals and adjusts for age', () => {
  // $5k now vs $11k across the preceding eleven windows.
  assert.equal(signal.acceleration, 5);
  assert.equal(signal.trades, 40);
  assert.equal(signal.buyShare, 0.75);
  assert.equal(signal.score, 100);
  assert.equal(signal.parts.reduce((sum, [, points]) => sum + points, 0), signal.score);

  const young = observed({ createdAt: now - 20 * minute, volume: { m5: 5000, h1: 8000 } });
  assert.equal(young.acceleration, 5);
  assert.equal(observed({ createdAt: now - 14 * minute }).acceleration, null);
  assert.equal(observed({ volume: { m5: 5000, h1: 5099 } }).acceleration, null);
  assert.equal(observed({ volume: { m5: 5000, h1: null } }).acceleration, null);
});

test('one-sided trades, low liquidity and price reversals reduce the score', () => {
  const oneSided = observed({ buys: { m5: 40 }, sells: { m5: 0 }, boosted: true });
  assert.ok(oneSided.flags.includes('No recent sells'));
  assert.ok(oneSided.flags.includes('Paid promotion'));
  assert.ok(oneSided.score < signal.score);
  const reversal = observed({ change: { m5: -10, h1: 60 }, liquidity: 4000 });
  assert.ok(reversal.penalty > 0);
  assert.ok(reversal.flags.includes('Thin liquidity'));
  assert.ok(reversal.score < signal.score);
  const missing = observed({
    createdAt: null, marketCap: null, liquidity: null, change: { m5: null, h1: null },
    volume: { m5: null, h1: null }, buys: { m5: null }, sells: { m5: null }
  });
  assert.equal(missing.buyShare, null);
  assert.equal(missing.acceleration, null);
  assert.equal(missing.score, 0);
  assert.ok(missing.flags.includes('Liquidity unavailable'));
  assert.ok(missing.flags.includes('Trade count unavailable'));
  assert.ok(!missing.flags.includes('Few recent trades'));
  assert.equal(matches(missing), false);
});

test('Jupiter warnings distinguish low ratings and concentrated holdings from missing coverage', () => {
  const rated = observed({ jupiter: { organicScoreLabel: 'low', topHoldersPercentage: 44 } });
  for (const warning of ['Low Jupiter organic score', 'Concentrated holdings']) {
    assert.ok(rated.flags.includes(warning));
    assert.ok(!signal.flags.includes(warning));
  }
  assert.ok(!observed({ jupiter: { topHoldersPercentage: 40 } }).flags.includes('Concentrated holdings'));
});

test('size, liquidity, chain, age and score filters include boundaries and reject unknown caps', () => {
  const accepts = (fields, filters) => matches({ ...signal, ...fields }, { ...defaults, ...filters });
  assert.ok(accepts({ marketCap: defaults.min, liquidity: defaults.liquidity }));
  assert.ok(accepts({ marketCap: defaults.max }));
  assert.ok(!accepts({ marketCap: defaults.min - 1 }));
  assert.ok(!accepts({ marketCap: defaults.max + 1 }));
  assert.ok(!accepts({ marketCap: null, fdv: 40_000 }, { min: 0 }));
  assert.ok(!accepts({ liquidity: defaults.liquidity - 1 }));
  assert.ok(accepts({}, { chain: 'solana', age: 2, score: 100, positive: true }));
  assert.ok(!accepts({}, { chain: 'base' }));
  assert.ok(!accepts({}, { age: 1 }));
  assert.ok(!accepts({ age: null }, { age: 24 }));
  assert.ok(!accepts({ score: 49 }, { score: 50 }));
  assert.ok(!accepts({ change: { m5: 0 } }, { positive: true }));
});

test('group shortcuts require the specified recent activity or pool age', () => {
  assert.ok(groups.all(signal) && groups.early(signal) && groups.volume(signal) && groups.fresh(signal));
  assert.ok(!groups.early({ ...signal, marketCap: 100_001 }));
  assert.ok(!groups.early({ ...signal, change: { m5: -1 } }));
  assert.ok(!groups.volume({ ...signal, acceleration: null }));
  assert.ok(!groups.volume({ ...signal, volume: { m5: 499 } }));
  assert.ok(!groups.fresh({ ...signal, age: DAY }));
  assert.ok(!groups.fresh({ ...signal, age: null }));
});

test('only eligible positive signals with real buys and sells open a tracking window', () => {
  for (const fields of [
    { score: logThreshold - 1 }, { change: { m5: 0 } }, { buys: { m5: 0 } },
    { sells: { m5: null } }, { marketCap: null }, { price: null }
  ]) {
    assert.equal(trackSignals([], [{ ...signal, ...fields }], now).log.length, 0);
  }
  const first = trackSignals([], [{ ...signal, score: logThreshold }], now);
  assert.equal(first.added.length, 1);
  assert.equal(first.log[0].entryCap, 100_000);
  const next = trackSignals(first.log, [{ ...signal, price: 1.4 }], now + minute);
  assert.equal(next.added.length, 0);
  assert.equal(next.log.length, 1);
  assert.equal(next.log[0].price, 1);
  assert.equal(next.log[0].current, 1.4);
});

test('losses stay recorded even after a token drops out of the filters and peaks are preserved', () => {
  let { log } = trackSignals([], [signal], now);
  ({ log } = trackSignals(log, [{ ...signal, price: 3 }], now + HOUR));
  const loss = { ...signal, marketCap: 2000, price: 0.02, score: 0 };
  ({ log } = trackSignals(log, [loss], now + DAY));
  const result = log[0];
  assert.equal(result.final, true);
  assert.equal(result.peak, 3);
  assert.equal(result.current, 0.02);
  assert.equal(result.cap, 2000);
  ({ log } = trackSignals(log, [signal], now + DAY + minute));
  assert.equal(log[0].current, 0.02);
  assert.equal(log[0].last, now + DAY);
});

test('a missed 24h endpoint stays unavailable, even for a later quote or an identical ticker', () => {
  let { log } = trackSignals([], [signal], now);
  const other = { ...signal, id: 'base:mint1', chain: 'base', price: 10, score: 0 };
  ({ log } = trackSignals(log, [other], now + DAY));
  ({ log } = trackSignals(log, [{ ...signal, price: 99, score: 0 }], now + DAY + 6 * minute));
  assert.ok(!log[0].final);
  assert.equal(log[0].last, now);
  assert.equal(log[0].current, 1);
  assert.equal(log[0].peak, 1);
  const retry = trackSignals(log, [signal], now + 2 * DAY);
  assert.equal(retry.added.length, 1);
  assert.equal(retry.log.length, 2);
  assert.equal(trackSignals(retry.log, [], now + 7 * DAY).log.length, 1);
});

test('the grace period allows a delayed final quote but excludes it from the 24h peak', () => {
  const first = trackSignals([], [signal], now);
  const delayed = trackSignals(first.log, [{ ...signal, price: 5 }], now + DAY + 5 * minute);
  assert.equal(delayed.log.length, 1);
  assert.equal(delayed.log[0].current, 5);
  assert.equal(delayed.log[0].peak, 1);
  assert.equal(delayed.log[0].final, true);
});

test('a rise through $1M records its first observed time and peak even after a reversal', () => {
  const first = trackSignals([], [signal], now);
  trackSignals(first.log,[{...signal, marketCap: 2_000_000}],now + HOUR);
  trackSignals(first.log,[{...signal, marketCap: 1_200_000}],now + 2 * HOUR);
  const result = trackSignals(first.log,[{...signal, marketCap: 30_000}],now + DAY).log[0];
  assert.equal(result.peakCap,2_000_000);
  assert.equal(result.millionAt,now + HOUR);
  assert.equal(result.cap,30_000);
});
