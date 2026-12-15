import {DAY, SIGNAL_GRACE, quoteTime} from './signals.js';
import {reliableQuote} from './freshness.js';
import {checkpointStats} from './outcomes.js';

const minute = 60_000;
const horizons = [15, 60, 360, 1440];
const stages = ['Building', 'Sustained'];
const capacity = 2400;
const open = (e, now) => !e.final && now - e.start <= DAY + SIGNAL_GRACE;
const retained = (e, now) => stages.includes(e.stage) && Number.isSafeInteger(e.start) &&
  e.start <= now && now - e.start < 14 * DAY && Number.isFinite(e.price) && e.price > 0;
const key = (id, stage) => stage + ':' + id;
const venue = (id, pool, source) => JSON.stringify([id, pool, source]);

// One lookup can serve several stages for the same contract. The 30s lead
// allows for request latency, never for accepting an early outcome.
export function discoveryDue(log = [], now = Date.now()) {
  const due = new Map();
  for (const e of log) {
    if (!open(e, now) || due.has(e.id)) continue;
    if (horizons.some(m => {
      const target = e.start + m * minute;
      return !e.checkpoints[m] && now >= target - 30_000 && now <= target + SIGNAL_GRACE;
    })) due.set(e.id, e);
  }
  return [...due.values()];
}

function mark(e, quote, now) {
  if (!quote || !open(e, now)) return e;
  const at = quoteTime(quote);
  for (const m of horizons) {
    const target = e.start + m * minute;
    if (e.checkpoints[m] || at < target || now > target + SIGNAL_GRACE) continue;
    const checkpoints = {...e.checkpoints, [m]: quote.price};
    return m === 1440 ? {...e, checkpoints, current: quote.price, final: true, end: at} :
      {...e, checkpoints};
  }
  return e;
}

// One independent window per contract and stage. A later Sustained signal
// neither replaces nor delays the earlier Building entry. Follow the original
// venue even when it loses eligibility. Never backfill a missed checkpoint.
export function trackDiscovery(previous = [], tokens, now = Date.now()) {
  const latest = new Map(), markets = new Map();
  for (const t of tokens) {
    if (!reliableQuote(t, now) || !t.id || !t.pairAddress || !t.source) continue;
    const pool = venue(t.id, t.pairAddress, t.source);
    if (!markets.has(pool) || quoteTime(t) > quoteTime(markets.get(pool))) markets.set(pool, t);
    if (!latest.has(t.id) || quoteTime(t) > quoteTime(latest.get(t.id))) latest.set(t.id, t);
  }
  const active = [], settled = [], reserved = new Set();
  for (const e of previous) {
    if (!retained(e, now)) continue;
    const row = mark(e, markets.get(venue(e.id, e.pool, e.source)), now);
    const t = latest.get(e.id);
    // Keep a pending 24h exit through its grace period. A closing quote
    // cannot become the next entry in the same stage, even on a replay.
    if (open(row, now) || (t && quoteTime(t) <= (row.end ?? row.start + DAY + SIGNAL_GRACE))) {
      reserved.add(key(e.id, e.stage));
    }
    (open(row, now) ? active : settled).push(row);
  }
  const added = [];
  for (const t of latest.values()) {
    if (active.length + added.length >= capacity) break;
    const d = t.discovery;
    if (!d?.eligible || !stages.includes(d.stage) || reserved.has(key(t.id, d.stage))) continue;
    added.push({id: t.id, address: t.address, chain: t.chain, pool: t.pairAddress, source: t.source,
      stage: d.stage, score: d.score, start: now, price: t.price, checkpoints: {}});
  }
  // Always preserve open windows. Once full, defer new admissions and evict
  // only the oldest settled windows, including missed exits, in time order.
  const free = Math.max(0, capacity - active.length - added.length);
  settled.sort((a, b) => b.start - a.start);
  return [...added, ...active, ...settled.slice(0, free)];
}

export function discoveryStats(log = [], now = Date.now()) {
  return stages.map(stage => {
    const entries = log.filter(e => e.stage === stage && retained(e, now));
    const results = checkpointStats(entries, now).map(({minutes, n, up, elapsed, median}) => ({
      minutes, n, up, elapsed, median: n >= 20 && n >= elapsed * .85 ? median : null
    }));
    return {stage, count: entries.length, results};
  });
}
