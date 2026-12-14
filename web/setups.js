// Price levels and demand evidence come from observations available at the
// quote timestamp. No future prices, simulated candles or predicted returns.
import { reliableQuote, comparison } from './freshness.js';
import { quoteTime } from './signals.js';

const MINUTE = 60_000;
const finite = Number.isFinite;
const positive = n => finite(n) && n > 0;
const clamp = n => finite(n) ? Math.max(0, Math.min(1, n)) : 0;
const change = (current, previous) => {
  const value = (current / previous - 1) * 100;
  return finite(current) && positive(previous) && finite(value) ? value : null;
};
const fmt = n => n.toLocaleString('en-US', { maximumFractionDigits: 1 });

// One quote per minute prevents the fast watchlist poll from multiplying
// evidence. Keep only contiguous observations and stop at a change of pool.
function priorSamples(t, history) {
  const at = quoteTime(t);
  if (!positive(at) || !Array.isArray(history)) return [];
  const minutes = new Map();
  for (const p of history) {
    if (!p || p.estimate || p.estimated || !positive(p.price) || (p.id && p.id !== t.id)) continue;
    const time = p.time ?? quoteTime(p);
    const age = at - time;
    if (!finite(time) || age < 30_000 || age > 30 * MINUTE || time < t.createdAt) continue;
    const key = Math.floor((age + 30_000) / MINUTE);
    if (!minutes.has(key) || minutes.get(key).time < time) minutes.set(key, { ...p, time });
  }
  const samples = [];
  let last = at;
  for (const p of [...minutes.values()].sort((a, b) => b.time - a.time)) {
    if (last - p.time > 5.25 * MINUTE) break;
    if (p.pairAddress && p.pairAddress !== t.pairAddress) break;
    if (p.source && t.source && p.source !== t.source) break;
    samples.push(p);
    last = p.time;
  }
  return samples;
}

function rangeOf(points) {
  const prices = points.map(p => p.price);
  const support = Math.min(...prices), breakout = Math.max(...prices);
  return { support, breakout, rangePct: change(breakout, support) };
}

function levels(t, samples) {
  const sampleCount = samples.length;
  const at = quoteTime(t);
  const span = sampleCount ? at - samples.at(-1).time : 0;
  const stats = {
    sampleCount, windowMinutes: Math.round(span / MINUTE),
    support: null, breakout: null, rangePct: null, distancePct: null,
    rangePositionPct: null, compressionPct: null, capGrowth: null
  };
  if (sampleCount < 5 || span < 4 * MINUTE || new Set(samples.map(p => p.price)).size < 3) return stats;
  const range = rangeOf(samples);
  if (!positive(range.rangePct)) return stats;
  Object.assign(stats, range);
  const capStart = samples.at(-1).cap ?? samples.at(-1).marketCap;
  if (positive(t.marketCap)) stats.capGrowth = change(t.marketCap, capStart);
  stats.distancePct = positive(t.price) ? change(range.breakout, t.price) : null;
  const position = 100 * (t.price - range.support) / (range.breakout - range.support);
  if (positive(t.price) && finite(position)) stats.rangePositionPct = position;
  // Split by elapsed time, not sample count. A sparse or entirely unchanged
  // half cannot establish narrowing volatility.
  const middle = at - span / 2;
  const recent = samples.filter(p => p.time >= middle);
  const older = samples.slice(recent.length);
  if ([recent, older].every(group =>
    group.length >= 3 && group[0].time - group.at(-1).time >= span / 5)) {
    const a = rangeOf(older).rangePct, b = rangeOf(recent).rangePct;
    if (positive(a) && positive(b) && finite(100 * b / a)) stats.compressionPct = 100 * (1 - b / a);
  }
  return stats;
}

function recentFlow(t, samples) {
  const at = quoteTime(t);
  const stale = t.staleFlow || (t.jupiter?.updatedAt && Math.abs(at - t.jupiter.updatedAt) > 5 * MINUTE);
  const j = stale ? {} : t.jupiter || {};
  const buys = t.buys?.m5, sells = t.sells?.m5;
  const trades = finite(buys) && finite(sells) ? buys + sells : null;
  const buyPct = trades > 0 ? 100 * (buys / trades) : null;
  const dollars = finite(j.buyVolume) && finite(j.sellVolume) ? j.buyVolume + j.sellVolume : null;
  const buyVolumePct = positive(dollars) ? 100 * (j.buyVolume / dollars) : null;
  // Do not compare a 5m volume total with an overlapping 1m-old total.
  const prior = samples.find(p => {
    const age = at - p.time;
    return age >= 5 * MINUTE && age <= 6.5 * MINUTE && p.volume?.m5 >= 100;
  });
  const volume = t.volume?.m5;
  const hourlyRatio = positive(t.acceleration) ? t.acceleration : null;
  const local = prior && positive(volume) ? volume / prior.volume.m5 : null;
  const provider = finite(j.volumeChange) ? 1 + j.volumeChange / 100 : null;
  const recentRatio = local ?? (positive(provider) ? provider : null);
  const volumeRatio = recentRatio ?? hourlyRatio;
  const volumeBasis = local != null ? 'Previous observed 5m' : recentRatio != null ? 'Jupiter 5m' :
    hourlyRatio != null ? 'Earlier hourly pace' : null;
  const comparable = samples.find(p => p.liquidity > 0 && at - p.time >= 3 * MINUTE);
  const growth = (observed, reported) => finite(observed) ? observed : finite(reported) ? reported : null;
  const liquidityGrowth = change(t.liquidity, comparable?.liquidity) ??
    (stale ? null : growth(t.liquidityChange, j.liquidityChange));
  const traderGrowth = stale ? null : growth(t.traderChange);
  const holderGrowth = stale ? null : growth(t.holderChange, j.holderChange);
  const traders = j.traders ?? t.gecko?.traders ?? null;
  return { trades, buyPct, buyVolumePct, volumeRatio, hourlyRatio, volumeBasis,
    liquidityGrowth, holderGrowth, traderGrowth, traders, organicBuyers: j.organicBuyers ?? null };
}

/** Evaluate a measured token against prior {time,price,cap} points or sample(t)
 * records. Score is a sum of observable evidence, never a probability. */
export function evaluateSetup(t, history = [], now = Date.now(), {
  minCap = 10_000, maxCap = 1_000_000, minLiquidity = 5_000
} = {}) {
  const samples = priorSamples(t, history);
  const range = levels(t, samples);
  const flow = recentFlow(t, samples);
  const { trades, buyPct, buyVolumePct, volumeRatio, liquidityGrowth, holderGrowth,
    traderGrowth, traders, organicBuyers } = flow;
  const { support, breakout, rangePct, compressionPct, rangePositionPct } = range;
  const { liquidity, marketCap, riskScore, wallet } = t;
  const volume = t.volume?.m5, m5 = t.change?.m5, h1 = t.change?.h1;
  const reasons = [], disqualifiers = [], missing = [];
  const unreliable = !reliableQuote(t, now);
  if (unreliable) disqualifiers.push(comparison(t, now)?.conflict ? 'Price sources disagree' : 'Waiting for a fresh quote');
  if (!positive(t.price) || !finite(m5) || !finite(h1)) disqualifiers.push('Price history is incomplete');
  if (!positive(marketCap)) disqualifiers.push('Market cap unavailable');
  else if (marketCap < minCap || marketCap > maxCap) disqualifiers.push('Outside the market cap range');
  if (!positive(liquidity) || liquidity < Math.max(5000, minLiquidity) || liquidity < marketCap * .02) {
    disqualifiers.push('Insufficient pool liquidity');
  }
  if (!(volume >= 500 && trades >= 10 && t.buys?.m5 >= 2 && t.sells?.m5 >= 2)) {
    disqualifiers.push('Too little two-sided trading');
  }
  if (t.jupiter?.isSus) disqualifiers.push('Flagged by Jupiter');
  else if (t.jupiter?.mintAuthorityDisabled === false) disqualifiers.push('Mint authority active');
  else if (t.jupiter?.freezeAuthorityDisabled === false) disqualifiers.push('Freeze authority active');
  else if (t.stage === 'Danger' || riskScore >= 45) disqualifiers.push(t.flags?.[0] || 'Elevated token risk');
  if (wallet?.devSoldPct >= 50 || wallet?.bundlePct >= 30 || wallet?.launchBuyout) {
    disqualifiers.push('Creator sales or concentrated launch purchases');
  }
  if (liquidityGrowth <= -8 || t.liquidityChange <= -8 || holderGrowth <= -5) {
    disqualifiers.push('Liquidity or holders are falling quickly');
  }
  if (range.capGrowth >= 45) disqualifiers.push('Market cap has already risen at least 45% in this window');
  if (t.stage === 'Extended' || t.stage === 'Breakout' || m5 >= 10 || h1 >= 45 ||
      t.change?.h6 >= 150 || t.change?.h24 >= 300 || (breakout && t.price > breakout * 1.02)) {
    disqualifiers.push('Price has already moved beyond the early range');
  }
  if (m5 < -5 || h1 <= -22 || (support && t.price < support * .98) || (breakout && t.price < breakout * .8)) {
    disqualifiers.push('Price is falling or has lost its recent range');
  }
  if (!t.eligible && !disqualifiers.length) disqualifiers.push('Activity or risk checks failed');
  if ((buyPct != null && buyPct < 44) || (buyVolumePct != null && buyVolumePct < 40)) {
    disqualifiers.push('Sellers dominate recent trading');
  }

  const accelerating = volumeRatio >= 1.25;
  const buying = buyPct >= 54 || (buyVolumePct >= 55 && buyPct >= 48);
  const aligned = buying && (buyVolumePct == null || buyVolumePct >= 50);
  const expanding = holderGrowth >= .3 || traderGrowth >= 15 || liquidityGrowth >= 1;
  const independent = traders >= 12 || organicBuyers >= 3 || wallet?.earlyWinners >= 2;
  if (!(buying || (accelerating && expanding))) disqualifiers.push('No clear pickup in buying demand');
  if (!accelerating) missing.push(volumeRatio == null ? 'No reliable volume baseline' : 'Volume has not accelerated by 25%');
  if (!aligned) missing.push('Buy counts and dollar flow do not confirm demand');
  if (!expanding) missing.push('Waiting for growth in holders, traders or liquidity');
  if (!breakout) missing.push('Range needs five distinct minutes with changing prices');
  if (rangePct > 18) missing.push('Price range remains wide');
  if (breakout && (t.price < support || t.price > breakout)) missing.push('Price is outside the observed range');

  // Shrink evidence from small samples. Historical wallet labels provide a
  // small corroboration bonus and never trigger a setup independently.
  const weight = Math.sqrt(clamp(trades / 25) * clamp(volume / 1200));
  const pressure = 15 * clamp((buyPct - 46) / 19) + 10 * clamp((buyVolumePct - 46) / 17);
  const pace = 15 * clamp(Math.log2(Math.max(1, volumeRatio)) / 1.4) +
    5 * clamp(Math.log2(Math.max(1, flow.hourlyRatio)));
  const breadth = 6 * clamp(traders / 30) + 4 * clamp(traderGrowth / 30) +
    5 * clamp(holderGrowth / 1.5) + 3 * clamp(organicBuyers / 4) + 2 * clamp(wallet?.earlyWinners / 2);
  const depth = 8 * clamp(liquidity / 15_000) * clamp(liquidity / marketCap / .08) +
    7 * clamp(liquidityGrowth / 3);
  const base = !breakout ? 0 : 10 * clamp((20 - rangePct) / 14) +
    5 * clamp(compressionPct / 50) + 5 * clamp(rangePositionPct / 75);
  const parts = [
    ['Buy demand', Math.round(pressure * weight), 25],
    ['Volume acceleration', Math.round(pace * weight), 20],
    ['Participation', Math.round(breadth), 20],
    ['Liquidity', Math.round(depth), 15],
    ['Price compression', Math.round(base), 20]
  ];
  const total = parts.reduce((sum, [, points]) => sum + points, 0);
  const eligible = !disqualifiers.length;
  const score = unreliable ? 0 : Math.max(0, Math.min(eligible ? 100 : 39,
    total - Math.round(.35 * (riskScore ?? 0))));
  const penalty = total - score;
  const contained = breakout ? rangePct <= 18 && t.price >= support && t.price <= breakout :
    independent && buyVolumePct >= 52 && Math.abs(m5) <= 5 && Math.abs(h1) <= 25;
  const early = score >= 60 && accelerating && aligned && expanding && contained;
  const stage = !eligible ? 'Excluded' : early ? 'Early' : 'Building';
  if (stage === 'Building' && score < 60) missing.push('Evidence remains below 60 points');
  if (accelerating) reasons.push(fmt(volumeRatio) + '× the prior volume pace');
  if (buyPct >= 54) reasons.push(fmt(buyPct) + '% buys across ' + trades + ' trades');
  if (buyVolumePct >= 52) reasons.push(fmt(buyVolumePct) + '% of Jupiter volume was buying');
  if (compressionPct >= 10) reasons.push('Price range narrowed by ' + fmt(compressionPct) + '%');
  else if (breakout && rangePct <= 12) reasons.push('Prior prices stayed within ' + fmt(rangePct) + '%');
  if (liquidityGrowth >= 1) reasons.push('Liquidity grew ' + fmt(liquidityGrowth) + '%');
  if (holderGrowth >= .3) reasons.push('Holders grew ' + fmt(holderGrowth) + '%');
  if (traderGrowth >= 15) reasons.push('Active traders grew ' + fmt(traderGrowth) + '%');
  if (!reasons.length && eligible) reasons.push('Buying pressure is still developing');
  return { stage, score, eligible, reasons, disqualifiers, missing, parts, penalty, ...range, ...flow };
}
