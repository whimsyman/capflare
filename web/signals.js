import { assess, changes, earlyFlow } from './flow.js';
import { reliableQuote } from './freshness.js';

// Ratios use the previous *non-overlapping* five-minute intervals as a baseline.
const clamp = x => Math.max(0, Math.min(x, 1));
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const SIGNAL_GRACE = 5 * 60_000;
export const multiples = [2, 5, 10, 100];
export const defaults = {chain:'all', min:10_000, max:3_000_000, liquidity:3_000, age:0, score:0, positive:false};
// Discovery in Phantom Explore has no default upper cap. Keep the original
// cap for the independent micro-cap scanner and its historical baselines.
export const scannerDefaults = phantom => ({...defaults,max:phantom?null:defaults.max});
export const logThreshold = 70;

export function measure(token, now = Date.now(), previous = null) {
  const {change, volume, buys, sells, liquidity, createdAt, marketCap} = token;
  const at = quoteTime({...token, observedAt:now});
  const age = createdAt ? Math.max(0, at - createdAt) : null;
  // A delayed response can arrive after a newer price. It cannot use the
  // newer mark as a baseline for liquidity, volume or participation growth.
  const prior = previous && at - quoteTime(previous) >= 30_000 ? previous : null;
  const trades = buys.m5 != null && sells.m5 != null ? buys.m5 + sells.m5 : null;
  const buyShare = trades ? buys.m5 / trades : null;
  const preceding = volume.h1 == null || volume.m5 == null ? 0 : volume.h1 - volume.m5;
  const windows = Math.min(11, (age ?? HOUR) / 300_000 - 1);
  const acceleration = preceding >= 100 && windows >= 2 ? volume.m5 / (preceding / windows) : null;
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
  const measured = {...token, observedAt:now, age, trades, buyShare, acceleration, parts,
    ...changes(token, now, prior)};
  Object.assign(measured, assess(measured));
  if (!reliableQuote(measured, now)) measured.eligible = false;
  const gross = parts.reduce((n, part) => n + part[1], 0);
  const deduction = Math.round(measured.riskScore * .35) + (change.m5 < -5 ? 15 : 0);
  measured.score = Math.max(0, Math.min(measured.eligible ? 100 : 54, gross - deduction));
  measured.penalty = gross - measured.score;
  return Object.assign(measured, earlyFlow(measured));
}

export function matches(t, f = defaults) {
  return t.marketCap > 0 && t.marketCap >= f.min && (f.max===null || t.marketCap <= f.max) &&
    (f.chain === 'all' || t.chain === f.chain) && (t.liquidity ?? 0) >= f.liquidity &&
    (!f.age || t.age != null && t.age <= f.age * HOUR) &&
    t.score >= f.score && (!f.positive || t.change.m5 > 0) &&
    (!f.stage || t.stage===f.stage) && (!f.safer || t.eligible) &&
    (!f.earlyMin || t.earlyScore>=f.earlyMin);
}

export const groups = {
  all: () => true,
  early: t => t.marketCap <= 100_000 && t.change.m5 > 0,
  volume: t => t.acceleration >= 2 && t.volume.m5 >= 500,
  fresh: t => t.age != null && t.age < DAY
};

// Each scan supplies one current quote per chain and address. If a batch
// contains more than one, ignore stale data and keep the newest observation.
export function freshQuotesById(tokens, now) {
  const quotes = new Map();
  for (const t of tokens) {
    if (!reliableQuote(t, now)) continue;
    const previous = quotes.get(t.id);
    if (!previous || quoteTime(t) > quoteTime(previous)) quotes.set(t.id, t);
  }
  return quotes;
}

// A provider timestamp can precede our observation. Only Jupiter's own
// quotes use its update time, since other pools also carry Jupiter audits.
export function quoteTime(t) {
  const sourceTime = t.source === 'Jupiter' ? t.jupiter?.updatedAt : null;
  return Math.min(t.observedAt, t.priceAt ?? t.observedAt, sourceTime ?? t.observedAt);
}

// Wallet enrichment can re-score a scan later without observing a new price.
// Anchor the entry and every checkpoint to the quote, never to that callback.
export function updateSignalWindows(log, tokens, now) {
  const lookup = freshQuotesById(tokens, now);
  for (const e of log) {
    const t = lookup.get(e.id);
    if (!t) continue;
    const at = t.observedAt;
    const priceAt = quoteTime(t);
    const elapsed = at - e.start;
    if (priceAt > e.start + DAY + SIGNAL_GRACE) continue;
    // The same observation cannot both close and start a window.
    lookup.delete(e.id);
    if (e.final || elapsed > DAY + SIGNAL_GRACE || at <= e.last ||
        priceAt <= (e.lastPriceAt ?? e.last)) continue;
    e.last = at;
    e.lastPriceAt = priceAt;
    e.current = t.price;
    e.cap = t.marketCap;
    if (elapsed <= DAY) {
      e.peak = Math.max(e.peak, t.price);
      e.low = Math.min(e.low ?? e.price, t.price);
      e.peakCap = Math.max(e.peakCap ?? e.entryCap, t.marketCap ?? 0);
      if (e.entryCap < 1_000_000 && t.marketCap >= 1_000_000 && !e.millionAt) e.millionAt = at;
      e.hits ??= {};
      for (const k of multiples) if (t.price >= k * e.price) e.hits[k] ??= at;
      if (t.stage === 'Danger') e.dangerAt ??= at;
      for (const minutes of [15, 60, 360]) {
        const due = e.start + minutes * 60_000;
        if (priceAt >= due && at <= due + SIGNAL_GRACE) (e.checkpoints ??= {})[minutes] ??= t.price;
      }
    }
    if (priceAt >= e.start + DAY) e.final = true;
  }
  return [...lookup.values()];
}

// Retain the original momentum-only ledger for existing callers.
export function trackSignals(log, tokens, now) {
  const kept = log.filter(e => now - e.start < 7 * DAY);
  const available = updateSignalWindows(kept, tokens, now);
  const added = available.filter(t => matches(t) && t.score >= logThreshold &&
    t.price > 0 && t.change.m5 > 0 && t.buys.m5 > 0 && t.sells.m5 > 0);
  const entries = added.map(t => ({
    id:t.id, chain:t.chain, address:t.address, symbol:t.symbol, image:t.image,
    start:t.observedAt, last:t.observedAt, lastPriceAt:quoteTime(t),
    price:t.price, current:t.price, peak:t.price, entryCap:t.marketCap,
    cap:t.marketCap, peakCap:t.marketCap, score:t.score
  }));
  return {log:[...entries, ...kept].slice(0, 400), added};
}
