// Ratios use the previous *non-overlapping* five-minute intervals as a baseline.
const clamp = x => Math.max(0, Math.min(x, 1));
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const defaults = {chain:'all', min:10_000, max:3_000_000, liquidity:3_000, age:0, score:0, positive:false};
export const logThreshold = 70;

export function measure(token, now = Date.now()) {
  const {change, volume, buys, sells, liquidity, createdAt, marketCap} = token;
  const age = createdAt ? Math.max(0, now - createdAt) : null;
  const trades = buys.m5 != null && sells.m5 != null ? buys.m5 + sells.m5 : null;
  const buyShare = trades ? buys.m5 / trades : null;
  const previous = volume.h1 == null || volume.m5 == null ? 0 : volume.h1 - volume.m5;
  const windows = Math.min(11, (age ?? HOUR) / 300_000 - 1);
  const acceleration = previous >= 100 && windows >= 2 ? volume.m5 / (previous / windows) : null;
  // Weight recent action more than older gains. Shrink ratios from small samples.
  const activity = clamp(Math.sqrt((trades || 0) / 32));
  const turnover = clamp(Math.sqrt((volume.m5 || 0) / 3000));
  const depth = clamp((liquidity || 0) / 15_000);
  const relativeDepth = marketCap ? clamp(liquidity / marketCap / .1) : 0;
  const move = clamp(change.m5 / 15) * 22 + clamp(change.h1 / 55) * 8;
  const burst = 25 * clamp(Math.log2(1 + (acceleration || 0)) / 2.5) * turnover;
  const pressure = 15 * clamp((buyShare - .4) / .3) * activity;
  const parts = [
    ['Price momentum', Math.round(move), 30],
    ['Volume acceleration', Math.round(burst), 25],
    ['Buy pressure', Math.round(pressure), 15],
    ['Trading activity', Math.round(15 * activity * turnover), 15],
    ['Liquidity', Math.round(10 * depth + 5 * relativeDepth), 15],
  ];
  const flags = [];
  if (!marketCap) flags.push('Missing market cap');
  if (liquidity == null) flags.push('Liquidity unavailable');
  else if (liquidity < 10_000 || liquidity / marketCap < .03) flags.push('Thin liquidity');
  if (age != null && age < HOUR) flags.push('Pool under 1h old');
  if (trades == null) flags.push('Trade count unavailable');
  else if (trades < 10) flags.push('Few recent trades');
  if (token.jupiter?.topHoldersPercentage > 40) flags.push('Concentrated holdings');
  if (token.jupiter?.organicScoreLabel === 'low') flags.push('Low Jupiter organic score');
  if (token.jupiter?.isSus) flags.push('Flagged by Jupiter');
  if (token.boosted) flags.push('Paid promotion');
  if (trades >= 10 && !sells.m5) flags.push('No recent sells');
  if (change.h1 > 500 || change.m5 > 100) flags.push('Extreme price swing');
  if (volume.m5 > liquidity * 2 && liquidity) flags.push('High turnover vs. liquidity');
  if (acceleration == null) flags.push('Insufficient volume baseline');
  const penalty = (trades >= 10 && !sells.m5 ? 25 : 0)
    + (change.m5 < -5 ? 15 : 0) + (liquidity < 5000 ? 10 : 0);
  const score = Math.max(0, parts.reduce((n, part) => n + part[1], 0) - penalty);
  return {...token, age, trades, buyShare, acceleration, parts, penalty, flags, score};
}

export function matches(t, f = defaults) {
  return t.marketCap > 0 && t.marketCap >= f.min && t.marketCap <= f.max &&
    (f.chain === 'all' || t.chain === f.chain) && (t.liquidity ?? 0) >= f.liquidity &&
    (!f.age || t.age != null && t.age <= f.age * HOUR) &&
    t.score >= f.score && (!f.positive || t.change.m5 > 0);
}

export const groups = {
  all: () => true,
  early: t => t.marketCap <= 100_000 && t.change.m5 > 0,
  volume: t => t.acceleration >= 2 && t.volume.m5 >= 500,
  fresh: t => t.age != null && t.age < DAY
};

// Keep a bounded local ledger, including unsuccessful observations. Never infer a
// missing 24h endpoint or peak from another interval or a different asset.
export function trackSignals(log, tokens, now) {
  const lookup = new Map(tokens.map(t => [t.id, t]));
  const kept = log.filter(e => now - e.start < 7 * DAY);
  for (const e of kept) {
    const t = lookup.get(e.id);
    if (!t || !t.price || e.final || now - e.start > DAY + 5 * 60_000) continue;
    e.last = now;
    e.current = t.price;
    e.cap = t.marketCap;
    if (now - e.start <= DAY) {
      e.peak = Math.max(e.peak, t.price);
      e.peakCap = Math.max(e.peakCap ?? e.entryCap, t.marketCap ?? 0);
      if (e.entryCap < 1_000_000 && t.marketCap >= 1_000_000 && !e.millionAt) e.millionAt = now;
    }
    if (now - e.start >= DAY) e.final = true;
  }
  const recent = new Set(kept.filter(e => now - e.start <= DAY + 5 * 60_000).map(e => e.id));
  const added = tokens.filter(t => !recent.has(t.id) && matches(t) && t.score >= logThreshold &&
    t.price > 0 && t.change.m5 > 0 && t.buys.m5 > 0 && t.sells.m5 > 0);
  const entries = added.map(t => ({
    id:t.id, chain:t.chain, address:t.address, symbol:t.symbol, image:t.image,
    start:now, last:now, price:t.price, current:t.price, peak:t.price, entryCap:t.marketCap,
    cap:t.marketCap, peakCap:t.marketCap, score:t.score
  }));
  return {log:[...entries, ...kept].slice(0, 400), added};
}
