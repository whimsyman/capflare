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

test('pre-move watch, acceleration, breakout, extension, danger and quiet are distinct stages', () => {
  const watch = observed({ change: { m5: 0, h1: 2 } });
  const accelerating = observed({ change: { m5: 4, h1: 9 } });
  const extended = observed({ change: { m5: 43, h1: 135 } });
  const danger = observed({ ...extended, jupiter: { freezeAuthorityDisabled: false } });
  const quiet = observed({ volume: { m5: 90, h1: 2100 } });
  assert.equal(watch.stage, 'Watch');
  assert.equal(accelerating.stage, 'Accelerating');
  assert.equal(signal.stage, 'Breakout');
  assert.equal(extended.stage, 'Extended');
  assert.equal(danger.stage, 'Danger');
  assert.equal(quiet.stage, 'Quiet');
  assert.ok(watch.earlyScore > extended.earlyScore);
  assert.ok(watch.eligible && !danger.eligible && !quiet.eligible);
  for (const t of [watch, accelerating, signal, extended, danger, quiet]) {
    const sum = rows => rows.reduce((total, [, points]) => total + points, 0);
    assert.equal(t.earlyScore, sum(t.earlyParts) - t.earlyPenalty);
    assert.equal(t.score, sum(t.parts) - t.penalty);
    assert.equal(t.riskScore, Math.min(100, sum(t.riskFactors)));
    assert.ok(t.reasons.length);
  }
});

test('changes use comparable observations and distinguish the selected pool from token-wide stats', () => {
  const base = { ...token, pairAddress: 'pool', source: 'DEX Screener' };
  const prior = measure({ ...base, price: 0.5, liquidity: 16_000, volume: { m5: 2500, h1: 11000 },
    jupiter: { holders: 80, traders: 20 } }, now - minute);
  const current = { ...base, jupiter: { holders: 100, traders: 25, holderChange: 12, liquidityChange: 6 } };
  const measured = measure(current, now, prior);
  assert.equal(measured.moveSince, 100);
  assert.equal(measured.volumeChange, 100);
  assert.equal(measured.liquidityChange, 25);
  assert.equal(measured.traderChange, 25);
  assert.equal(measured.holderChange, 25);
  assert.equal(measured.windows.holders, minute);
  for (const update of [{ pairAddress: 'other' }, { source: 'Jupiter' }, { observedAt: now - HOUR },
    { observedAt: now + minute }, { id: 'base:mint1' }]) {
    const next = measure(current, now, { ...prior, ...update });
    assert.equal(next.liquidityChange, 6);
    assert.equal(next.windows.liquidity, 5 * minute);
    assert.equal(next.moveSince, null);
  }
  assert.equal(measure(current, now, { ...prior, id: 'other' }).holderChange, 12);
});

test('same Jupiter timestamp and outdated observations never imply new wallet growth', () => {
  const jupiter = { updatedAt: now - minute, holders: 43, traders: 8, holderChange: 3 };
  const previous = measure({ ...token, jupiter }, now - minute);
  const t = measure({ ...token, jupiter }, now, previous);
  assert.equal(t.traderChange, null);
  assert.equal(t.holderChange, 3);
  assert.equal(t.windows.holders, 5 * minute);
  const stale = measure({ ...token, source: 'Jupiter', jupiter }, now + HOUR);
  assert.equal(stale.holderChange, null);
  assert.equal(stale.eligible, false);
  assert.ok(stale.staleFlow);
});

test('an earlier price received later cannot imply growth from a more recent pool snapshot', () => {
  const prior = measure({ ...token, price:.5, liquidity:12000 }, now - minute);
  const current = measure({ ...token, priceAt:now - 90_000 }, now, prior);
  assert.equal(current.moveSince, null);
  assert.equal(current.liquidityChange, null);
  assert.equal(current.age, 2 * HOUR - 90_000);
});

test('a breakdown in liquidity, ownership risk or manipulation clues overrides high apparent momentum', () => {
  const previous = measure({ ...token, liquidity: 40_000 }, now - minute);
  const declining = measure(token, now, previous);
  const artificial = observed({ jupiter: { traders: 2, organicScoreLabel: 'low',
    buyVolume: 4000, sellVolume: 1000, organicVolume: 10 } });
  const noSellers = observed({ sells: { m5: 0 } });
  assert.ok(artificial.flags.includes('Possible artificial turnover'));
  assert.ok(declining.flags.includes('Rapid liquidity decline'));
  for (const t of [declining, artificial, noSellers, observed({ jupiter: { isSus: true } }),
    observed({ jupiter: { topHoldersPercentage: 81 } }), observed({ wallet: { devSoldPct: 88 } }),
    observed({ wallet: { launchBuyout: true } }), observed({ wallet: { bundlePct: 45 } })]) {
    assert.equal(t.stage, 'Danger');
    assert.equal(t.eligible, false);
    assert.ok(t.earlyScore < 40 && t.score < logThreshold);
  }
});

test('known organic and wallet participation help distinguish accumulation from a trade count alone', () => {
  const baseline = observed({ change: { m5: 1, h1: 2 }, wallet: null, jupiter: null });
  const broad = observed({ change: { m5: 1, h1: 2 },
    jupiter: { traders: 42, netBuyers: 21, organicBuyers: 6, organicScore: 90, buyVolume: 3500,
      sellVolume: 1500, organicVolume: 1500, liquidityChange: 8, holderChange: 4 },
    wallet: { winnerBuys: 4, earlyWinners: 2, winnerSells: 1 } });
  assert.equal(broad.stage, 'Watch');
  assert.equal(broad.buyVolumeShare, .7);
  assert.equal(broad.organicShare, .3);
  assert.ok(broad.earlyScore > baseline.earlyScore);
  assert.ok(broad.earlyScore <= 100);
  assert.equal(baseline.organicShare, null);
  assert.equal(baseline.activeWallets, null);
  assert.equal(observed({ liquidity: 4200 }).eligible, false);
  assert.equal(observed({ buys: { m5: 8 }, sells: { m5: 1 } }).eligible, false);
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
  const next = trackSignals(first.log, [{ ...signal, observedAt: now + minute, price: 1.4 }], now + minute);
  assert.equal(next.added.length, 0);
  assert.equal(next.log.length, 1);
  assert.equal(next.log[0].price, 1);
  assert.equal(next.log[0].current, 1.4);
});

test('a competing source can block both signal entry and updates to the observed peak', () => {
  const conflict = { source:'DEX Screener', reference:{source:'Jupiter',price:2,at:now} };
  assert.equal(observed(conflict).eligible, false);
  assert.equal(trackSignals([], [{ ...signal, ...conflict }], now).log.length, 0);
  const {log} = trackSignals([], [signal], now);
  trackSignals(log, [{ ...signal, ...conflict, price: 5, observedAt: now + minute }], now + minute);
  assert.equal(log[0].peak, 1);
  assert.equal(log[0].last, now);
});

test('losses stay recorded even after a token drops out of the filters and peaks are preserved', () => {
  let { log } = trackSignals([], [signal], now);
  ({ log } = trackSignals(log, [{ ...signal, observedAt: now + HOUR, price: 3 }], now + HOUR));
  const loss = { ...signal, observedAt: now + DAY, marketCap: 2000, price: 0.02, score: 0 };
  ({ log } = trackSignals(log, [loss], now + DAY));
  const result = log[0];
  assert.equal(result.final, true);
  assert.equal(result.peak, 3);
  assert.equal(result.current, 0.02);
  assert.equal(result.cap, 2000);
  ({ log } = trackSignals(log, [{...signal,observedAt:now+DAY+minute}], now + DAY + minute));
  assert.equal(log[0].current, 0.02);
  assert.equal(log[0].last, now + DAY);
});

test('a missed 24h endpoint stays unavailable, even for a later quote or an identical ticker', () => {
  let { log } = trackSignals([], [signal], now);
  const other = { ...signal, observedAt: now + DAY, id: 'base:mint1', chain: 'base', price: 10, score: 0 };
  ({ log } = trackSignals(log, [other], now + DAY));
  ({ log } = trackSignals(log, [{ ...signal, observedAt: now + DAY + 6 * minute, price: 99, score: 0 }], now + DAY + 6 * minute));
  assert.ok(!log[0].final);
  assert.equal(log[0].last, now);
  assert.equal(log[0].current, 1);
  assert.equal(log[0].peak, 1);
  const retry = trackSignals(log, [{ ...signal, observedAt: now + 2 * DAY }], now + 2 * DAY);
  assert.equal(retry.added.length, 1);
  assert.equal(retry.log.length, 2);
  assert.equal(trackSignals(retry.log, [], now + 7 * DAY).log.length, 1);
});

test('the grace period allows a delayed final quote but excludes it from the 24h peak', () => {
  const first = trackSignals([], [signal], now);
  const delayed = trackSignals(first.log, [{ ...signal, observedAt: now + DAY + 5 * minute, price: 5 }], now + DAY + 5 * minute);
  assert.equal(delayed.log.length, 1);
  assert.equal(delayed.log[0].current, 5);
  assert.equal(delayed.log[0].peak, 1);
  assert.equal(delayed.log[0].final, true);
});

test('a rise through $1M records its first observed time and peak even after a reversal', () => {
  const first = trackSignals([], [signal], now);
  trackSignals(first.log,[{...signal, observedAt: now + HOUR, marketCap: 2_000_000}],now + HOUR);
  trackSignals(first.log,[{...signal, observedAt: now + 2 * HOUR, marketCap: 1_200_000}],now + 2 * HOUR);
  const result = trackSignals(first.log,[{...signal, observedAt: now + DAY, marketCap: 30_000}],now + DAY).log[0];
  assert.equal(result.peakCap,2_000_000);
  assert.equal(result.millionAt,now + HOUR);
  assert.equal(result.cap,30_000);
});
