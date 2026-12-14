import test from 'node:test';
import assert from 'node:assert/strict';
import { measure } from '../web/signals.js';
import { sample } from '../web/outcomes.js';
import { evaluateSetup } from '../web/setups.js';

const now = Date.UTC(2026, 0, 5);
const minute = 60_000;
const instrument = {
  id: 'solana:test', chain: 'solana', source: 'DEX Screener', pairAddress: 'pool',
  price: .0001, marketCap: 100_000, liquidity: 20000, createdAt: now - 360 * minute,
  volume: { m5: 4500, h1: 21000 }, change: { m5: .1, h1: 2, h6: 8, h24: 12 },
  buys: { m5: 35 }, sells: { m5: 15 }, jupiter: {
    updatedAt: now - 15000, holders: 400, traders: 39, numBuys: 35, numSells: 15,
    buyVolume: 3000, sellVolume: 1500, organicBuyers: 5, holderChange: 2,
    liquidityChange: 3, volumeChange: 210
  }
};
const row = changes => measure({ ...instrument, ...changes }, now);
const quote = row();
const points = [94, 101, 96, 99, 102, 98, 99, 101, 100, 99, 100, 101].map((p, i) => ({
  time: now - (12 - i) * minute, price: p / 1e6, cap: 1000 * p
}));
const check = (changes, history = points) => evaluateSetup(row(changes), history, now);

test('early demand does not require a price jump and never awards points for a low unit price', () => {
  const setup = check({ change: { ...quote.change, m5: -.25 } });
  assert.equal(setup.stage, 'Early');
  assert.ok(setup.eligible);
  assert.ok(setup.score >= 60);
  assert.equal(setup.buyPct, 70);
  assert.equal(setup.buyVolumePct, 100 * (2 / 3));
  assert.equal(setup.volumeBasis, 'Jupiter 5m');
  assert.equal(setup.parts.reduce((n, [, value]) => n + value, 0) - setup.penalty, setup.score);
  const scaled = check({ price: 100 }, points.map(p => ({ ...p, price: p.price * 1e6 })));
  assert.equal(scaled.score, setup.score);
  assert.equal(scaled.stage, setup.stage);
});

test('range levels and compression use only real prior minutes, excluding the quote and future samples', () => {
  const expected = check({});
  const setup = check({}, [...points,
    { time: now, price: 2000 }, { time: now + minute, price: 1000 },
    { time: now - 5 * minute, price: 200, estimate: true },
    { time: now - 9 * minute, price: 50, id: 'other' }
  ].reverse());
  assert.deepEqual(setup, expected);
  assert.equal(setup.sampleCount, 12);
  assert.equal(setup.windowMinutes, 12);
  assert.equal(setup.support, .000094);
  assert.equal(setup.breakout, .000102);
  assert.ok(Math.abs(setup.distancePct - 2) < 1e-8);
  assert.ok(Math.abs(setup.rangePositionPct - 75) < 1e-8);
  assert.ok(setup.compressionPct > 70);
  assert.ok(setup.capGrowth > 6);
});

test('a delayed quote cannot see later observations or overlapping volume windows', () => {
  const at = now - 90_000;
  const delayed = row({ priceAt: at });
  const range = evaluateSetup(delayed, points.slice(-5), now);
  assert.equal(range.sampleCount, 4);
  assert.equal(range.breakout, null);
  const data = [
    { time: at - 5 * minute, price: .0001, volume: {m5:2250}, liquidity:16000 },
    { time: now - 5 * minute, price: .0001, volume: {m5:500}, liquidity:16000 },
    { time: now - 3 * minute, price: .0001, liquidity:100 },
    { time: at + 10_000, price: 9 }
  ];
  const flow = evaluateSetup(delayed, data, now);
  assert.equal(flow.sampleCount, 3);
  assert.equal(flow.volumeRatio, 2);
  assert.equal(flow.liquidityGrowth, 25);
});

test('an independent quote conflict disqualifies an otherwise early setup', () => {
  const conflict = { ...quote, reference: {price: .00013, source: 'Jupiter', at: now} };
  assert.equal(evaluateSetup(quote, points, now).stage, 'Early');
  const result = evaluateSetup(conflict, points, now);
  assert.equal(result.stage, 'Excluded');
  assert.equal(result.score, 0);
  assert.match(result.disqualifiers[0], /disagree/);
});

test('fast polls, repeated values, large gaps and pool changes do not invent support or a breakout price', () => {
  const rapid = Array.from({ length: 12 }, (_, i) => ({ time: now - (i + 1) * 10_000, price: .0001 + i / 1e8 }));
  const changed = points.map((p, i) => ({ ...p, pairAddress: i >= 8 ? 'pool' : 'other' }));
  for (const history of [rapid, changed, points.slice(0, 6), points.map(p => ({ ...p, price: .0001 })), []]) {
    const setup = check({}, history);
    assert.equal(setup.breakout, null);
    assert.equal(setup.support, null);
    assert.equal(setup.compressionPct, null);
    assert.equal(setup.distancePct, null);
  }
});

test('a cold start needs corroborating activity, with no credit for an unobserved price range', () => {
  const cold = check({}, []);
  assert.equal(cold.stage, 'Early');
  assert.ok(cold.score <= 80);
  assert.equal(cold.parts.at(-1)[1], 0);
  const unconfirmed = check({ jupiter: null, wallet: { earlyWinners: 4 } }, []);
  assert.equal(unconfirmed.stage, 'Building');
  assert.equal(unconfirmed.buyVolumePct, null);
  assert.ok(unconfirmed.missing.length);
  assert.equal(unconfirmed.volumeBasis, 'Earlier hourly pace');
});

test('the volume comparison ignores overlapping five-minute totals and measures real liquidity growth', () => {
  const snapshots = points.map(p => ({
    ...sample(quote), observedAt: p.time, price: p.price, liquidity: 16000,
    volume: { m5: p.time === now - 5 * minute ? 2250 : 400 }
  }));
  const setup = check({}, snapshots);
  assert.equal(setup.volumeBasis, 'Previous observed 5m');
  assert.equal(setup.volumeRatio, 2);
  assert.equal(setup.liquidityGrowth, 25);
  const recentOnly = check({}, snapshots.slice(-4));
  assert.equal(recentOnly.volumeBasis, 'Jupiter 5m');
  assert.equal(recentOnly.volumeRatio, 3.1);
});

test('late moves, drops, adverse dollar flow and bad liquidity are disqualifiers', () => {
  for (const update of [
    { price: .00011 }, { price: .00008 }, { marketCap: 200000 },
    { change: { ...quote.change, m5: 16 } }, { change: { ...quote.change, h1: -30 } },
    { change: { ...quote.change, h24: 500 } }, { liquidity: 4000 },
    { jupiter: { ...quote.jupiter, buyVolume: 100 } }, { jupiter: { ...quote.jupiter, liquidityChange: -20 } },
    { jupiter: { ...quote.jupiter, freezeAuthorityDisabled: false } },
    { wallet: { devSoldPct: 60 } }, { sells: { m5: 0 } }
  ]) {
    const setup = check(update);
    assert.equal(setup.stage, 'Excluded', JSON.stringify(update));
    assert.ok(!setup.eligible && setup.disqualifiers.length > 0);
  }
});

test('stale and missing data cannot earn an alert and keep their missing metrics explicit', () => {
  const expired = evaluateSetup(quote, points, now + 3 * minute);
  assert.equal(expired.stage, 'Excluded');
  assert.equal(expired.score, 0);
  const oldAudit = check({ jupiter: { ...quote.jupiter, updatedAt: now - 9 * minute } });
  assert.equal(oldAudit.buyVolumePct, null);
  assert.equal(oldAudit.holderGrowth, null);
  const missing = check({ jupiter: null, volume: { m5:null, h1:null }, marketCap: null, fdv: 100000,
    buys: { m5:null }, sells: { m5:null }, liquidity:null, change: { m5:null, h1:null } }, []);
  assert.equal(missing.stage, 'Excluded');
  assert.equal(missing.buyPct, null);
  assert.equal(missing.volumeRatio, null);
  assert.equal(missing.liquidityGrowth, null);
  assert.ok(Number.isFinite(missing.score));
  assert.ok(!missing.disqualifiers.some(text => text.includes('Sellers dominate')));
});

test('custom cap and liquidity bounds apply without allowing an unsafe minimum liquidity', () => {
  assert.equal(evaluateSetup(quote, points, now, { maxCap: 90000 }).eligible, false);
  assert.equal(evaluateSetup(quote, points, now, { minCap: 120000 }).eligible, false);
  assert.equal(evaluateSetup(quote, points, now, { minLiquidity: 21000 }).eligible, false);
  assert.equal(evaluateSetup(row({ liquidity: 3000 }), [], now, { minLiquidity: 0 }).eligible, false);
  const larger = row({ marketCap: 1_100_000, liquidity: 150_000 });
  assert.equal(evaluateSetup(larger, [], now).eligible, false);
  assert.equal(evaluateSetup(larger, [], now, { maxCap: 2_000_000 }).eligible, true);
});
