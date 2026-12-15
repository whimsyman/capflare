// Deterministic evidence score for a measured quote. Never used as an outcome
// label, prediction or training feature by the separate forward study.
import { freshRanks } from './attention.js';
import { comparison, reliableQuote } from './freshness.js';
import { quoteTime } from './signals.js';

const minute = 60_000;
const finite = Number.isFinite;
const positive = n => finite(n) && n > 0;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const unit = n => finite(n) ? Math.max(0, Math.min(1, n)) : 0;
const growth = (a, b) => positive(b) && finite(a) && finite(100 * a / b) ? 100 * (a / b - 1) : null;
const fmt = n => Number(n.toFixed(1));
const fresh = (stamp, now) => Number.isSafeInteger(stamp) && stamp > 0 &&
  stamp <= now && now - stamp <= 3 * minute;

// The first five fields are the original radar tuple. Keep token-wide
// Jupiter and pool-specific Gecko counts on separate observation clocks.
export function discoverySample(t) {
  const at = t.time ?? quoteTime(t);
  const now = t.observedAt ?? at;
  const j = !t.staleFlow && fresh(t.jupiter?.updatedAt, now) ? t.jupiter : null;
  const g = fresh(t.gecko?.at, now) ? t.gecko : null;
  return [at, t.price, t.liquidity, t.volume?.m5, t.marketCap ?? t.cap,
    count(t.buys?.m5), count(t.sells?.m5), count(j?.traders), count(j?.holders),
    j?.updatedAt ?? null, count(g?.traders), g?.at ?? null, count(g?.buyers)];
}

function unpack([time, price, liquidity, volume, cap, buys, sells, traders, holders, jAt, poolTraders, gAt, buyers]) {
  const trades = count(buys) != null && count(sells) != null ? buys + sells : null;
  return {time, price, liquidity, volume, cap, buys, sells, trades,
    buyShare: trades ? buys / trades : null, traders, holders, jAt, poolTraders, gAt, buyers};
}

// Use fixed comparison windows. A polling speed change must not create more
// votes. Only a 5–8m old sample has a disjoint 5m trading window. The middle
// check can detect a reversal but its overlapping trades are never added.
function history(t, trail, local, at) {
  const points = [];
  if (t.pairAddress && t.source) {
    if (trail?.[0] === t.pairAddress && trail[1] === t.source && Array.isArray(trail[2])) {
      for (const row of trail[2]) if (Array.isArray(row)) points.push(row);
    }
    if (Array.isArray(local)) for (const p of local) {
      if (!p || p.id !== t.id || p.source !== t.source || p.pairAddress !== t.pairAddress ||
          p.estimate || p.estimated) continue;
      const row = p.discoverySample ?? discoverySample(p);
      if (Array.isArray(row) && row[0] === (p.time ?? quoteTime(p))) points.push(row);
    }
  }
  const past = points.filter(([time, price]) => Number.isSafeInteger(time) && time > 0 &&
    time >= (t.createdAt ?? 0) && time <= at - 2 * minute && time >= at - 8 * minute && positive(price))
    .sort((a, b) => b[0] - a[0]).map(unpack);
  const prior = past.find(p => at - p.time >= 5 * minute);
  // A browser can open at any offset into the collector's 3m cycle.
  const mid = past.find(p => at - p.time < 5 * minute && (!prior || p.time - prior.time >= minute));
  return {mid, prior};
}

function demand(p) {
  return p?.trades >= 10 && p.sells >= 2 && p.buyShare >= .54 && p.volume >= 500;
}

function differentFlow(a, b) {
  return a.buys !== b.buys || a.sells !== b.sells || a.volume !== b.volume;
}

function participation(mark, prior) {
  // Changes require two distinct updates of the same provider's statistic.
  // Some pools publish buyer/seller counts without a distinct trader total.
  // Use buyers directly rather than summing overlapping wallet populations.
  const field = count(mark.buyers) != null ? 'buyers' :
    count(mark.poolTraders) != null ? 'poolTraders' : 'traders';
  const traders = count(mark[field]);
  const oldTraders = count(prior?.[field]);
  const elapsed = field === 'traders' ? mark.jAt - prior?.jAt : mark.gAt - prior?.gAt;
  const comparable = elapsed >= 5 * minute && elapsed <= 10 * minute;
  const holderElapsed = mark.jAt - prior?.jAt;
  const holderGrowth = holderElapsed >= 5 * minute && holderElapsed <= 10 * minute
    ? growth(mark.holders, prior?.holders) : null;
  return { traders, holderGrowth, priorTraders: comparable ? oldTraders : null,
    population: field === 'buyers' ? 'pool buyers' : field === 'poolTraders' ? 'pool traders' : 'Jupiter traders',
    traderGrowth: comparable ? growth(traders, oldTraders) : null };
}

// A qualified stage always ranks above a less certain one. Preserve ordering
// within each band rather than tying every first-scan spike at a fixed cap.
function stageScore(stage, raw) {
  if (stage === 'Sustained') return raw;
  if (stage === 'Building') return 40 + Math.round((raw - 40) * 19 / 60);
  if (stage === 'Watching') return Math.round(raw * .39);
  if (stage === 'Extended') return Math.round(raw * .29);
  return 0;
}

export function discover(t, trail, local = [], now = Date.now()) {
  const current = unpack(discoverySample(t));
  // An enrichment pass may run after the original quote was displayed.
  if (!fresh(current.jAt, now)) current.jAt = current.traders = current.holders = null;
  if (!fresh(current.gAt, now)) current.gAt = current.poolTraders = current.buyers = null;
  const {time, trades, buyShare, volume, liquidity, cap} = current;
  const {mid, prior} = history(t, trail, local, time);
  const samples = 1 + Number(Boolean(mid)) + Number(Boolean(prior));
  const span = time - (prior?.time ?? mid?.time ?? time);
  const { traders, traderGrowth, holderGrowth, priorTraders, population } = participation(current, prior);
  const j = current.jAt ? t.jupiter : null;
  const holders = holderGrowth ?? (finite(j?.holderChange) ? j.holderChange : null);
  const dollars = finite(j?.buyVolume) && j.buyVolume >= 0 && finite(j.sellVolume) &&
    j.sellVolume >= 0 && positive(j.buyVolume + j.sellVolume)
    ? j.buyVolume / (j.buyVolume + j.sellVolume) : null;
  const depthChange = growth(liquidity, prior?.liquidity ?? mid?.liquidity);
  const ratio = positive(volume) && finite(prior?.volume) && prior.volume >= 100 ? volume / prior.volume : null;
  const hourly = positive(t.acceleration) ? t.acceleration : null;
  const pace = ratio ?? hourly;
  const accelerating = pace >= 1.25 || (hourly >= 1.5 && ratio >= .9);
  const repeat = demand(current) && demand(mid) && differentFlow(current, mid);
  const sustained = repeat && demand(prior) && differentFlow(mid, prior) && differentFlow(current, prior);
  const growthSeen = holders >= .3 || traderGrowth >= 15 || depthChange >= 1;

  const ranks = freshRanks(t, now);
  const sources = ranks.map(r => r.source);
  const rising = ranks.find(r => r.previousRank > r.rank && r.at - r.previousAt >= 30_000);
  const attention = t.boosted ? 0 : Math.min(4, 2 * sources.length) + (rising ? 2 : 0);
  const reasons = [], warnings = [];
  const reliable = reliableQuote(t, now);
  const m5 = t.change?.m5, h1 = t.change?.h1;
  const extended = ['Extended', 'Breakout'].includes(t.stage) || m5 >= 12 || h1 >= 50 ||
    t.change?.h6 >= 150 || t.change?.h24 >= 300 || growth(t.price, prior?.price) >= 20;
  const concentrated = trades >= 30 && traders != null && trades >= 12 * traders;

  // Entries are passed through the scanner's existing risk gates first.
  if (!reliable) warnings.push(comparison(t, now)?.conflict ? 'Price sources disagree' : 'Quote expired');
  if (!t.pairAddress || !t.source) warnings.push('Pool identity missing');
  if (!positive(cap) || !positive(liquidity) || liquidity < Math.max(5000, cap * .02))
    warnings.push('Insufficient pool depth or market cap data');
  if (!finite(m5) || !finite(h1)) warnings.push('Price history incomplete');
  if (m5 < -5 || h1 <= -22) warnings.push('Price is falling quickly');
  if (depthChange <= -8 || t.liquidityChange <= -8) warnings.push('Liquidity is falling quickly');
  if (holders <= -5 || j?.holderChange <= -5) warnings.push('Holder count is falling quickly');
  if (current.buyers != null && current.buys >= 12 && current.buys >= 10 * current.buyers)
    warnings.push('Many purchases by very few pool buyers');
  else if (concentrated && current.buyers == null) warnings.push('Many trades per reported trader');
  if (volume > 2 * liquidity && positive(liquidity)) warnings.push('5m turnover exceeds twice pool liquidity');
  if (t.jupiter?.isSus || t.jupiter?.mintAuthorityDisabled === false || t.jupiter?.freezeAuthorityDisabled === false)
    warnings.push('Jupiter flag or active token authority');
  if (t.wallet?.launchBuyout || t.wallet?.devSoldPct >= 50 || t.wallet?.bundlePct >= 30)
    warnings.push('Concentrated launch purchases or creator sales');
  if (!t.eligible || !finite(t.riskScore) || t.riskScore >= 45 || t.stage === 'Danger')
    warnings.push(t.flags?.[0] || 'Activity or risk checks failed');
  const excluded = warnings.length > 0;
  if (extended) warnings.push('Price already moved beyond the early range');
  if (t.boosted) warnings.push('Paid promotion detected');
  if (pace == null) warnings.push('No reliable volume baseline');
  else if (!accelerating) warnings.push('Volume growth is too weak');
  if (!demand(current)) warnings.push('Insufficient two-sided buy pressure');
  else if (!repeat) warnings.push('Waiting for a second buying observation after 2m');
  else if (!sustained) warnings.push('Buying is unconfirmed across separate 5m windows');
  if (dollars != null && dollars < .5) warnings.push('Jupiter sell volume exceeds buy volume');
  if (traders == null) warnings.push('Trader breadth unavailable');
  else if (traders < 12) warnings.push('Limited trader breadth');
  else if (sustained && !(priorTraders >= 10)) warnings.push('Earlier trader breadth unconfirmed');
  if (!growthSeen) warnings.push('No confirmed growth in participation or liquidity');

  // Award no credit for a missing observation. Shrink the influence of tiny
  // trades, even with an extreme ratio against a very small prior baseline.
  const activity = Math.sqrt(unit(trades / 30) * unit(volume / 1500));
  const pressure = 14 * unit((buyShare - .45) / .22) + 6 * unit((dollars - .45) / .2);
  const speed = 14 * unit(Math.log2(ratio) / 1.5) + 6 * unit(Math.log2(hourly) / 1.5);
  const breadth = 8 * unit(traders / 30) + 4 * unit(traderGrowth / 30) +
    5 * unit(holders / 1.5) + 3 * unit(count(j?.organicBuyers) / 5);
  const depth = 9 * unit(liquidity / 20000) * unit(liquidity / cap / .08) + 5 * unit(depthChange / 3);
  const parts = [
    ['Buy pressure', Math.round(activity * pressure), 20],
    ['Volume acceleration', Math.round(activity * speed), 20],
    ['Participation', Math.round(breadth), 20],
    ['Repeated demand', sustained ? 20 : repeat ? 9 : 0, 20],
    ['Pool depth', Math.round(depth), 14],
    ['Public trends', attention, 6]
  ];
  const total = parts.reduce((sum, [, points]) => sum + points, 0);
  const risk = Math.round(.5 * (t.riskScore ?? 0)) + (t.boosted ? 6 : 0);
  const raw = Math.max(0, total - risk);
  // Attention can reorder comparable candidates but cannot trigger a stage.
  const core = raw - attention;
  const building = repeat && accelerating && (dollars == null || dollars >= .5) && core >= 40;
  const strong = building && sustained && traders >= 12 && priorTraders >= 10 &&
    growthSeen && !t.boosted && core >= 60;
  const stage = excluded ? 'Excluded' : extended ? 'Extended' : strong ? 'Sustained' :
    building ? 'Building' : 'Watching';
  const eligible = stage === 'Sustained' || stage === 'Building';
  const score = stageScore(stage, raw);
  if (stage === 'Watching' && repeat && accelerating && core < 40)
    warnings.push('Trading evidence remains below 40 points');
  if (stage === 'Building' && sustained && core < 60)
    warnings.push('Trading evidence remains below 60 points');

  if (sustained) reasons.push('Buy pressure persisted across separate 5m windows');
  else if (repeat) reasons.push('Buy pressure repeated after ' + fmt((time - mid.time) / minute) + 'm');
  if (ratio >= 1.25) reasons.push(fmt(ratio) + '× the earlier 5m volume');
  else if (accelerating) reasons.push(fmt(hourly) + '× the prior hourly pace');
  if (demand(current)) reasons.push(fmt(100 * buyShare) + '% buys across ' + trades + ' trades');
  if (traders >= 12) reasons.push(traders + ' ' + population + ' in 5m');
  if (traderGrowth >= 15) reasons.push('Active ' + population + ' up ' + fmt(traderGrowth) + '%');
  if (holders >= .3) reasons.push('Holders up ' + fmt(holders) + '%');
  if (depthChange >= 1) reasons.push('Pool liquidity up ' + fmt(depthChange) + '%');
  if (attention) reasons.push('Trending on ' + sources.join(', '));
  if (attention && rising) reasons.push(rising.source + ' rank rose from ' + rising.previousRank + ' to ' + rising.rank);
  return { score, stage, eligible, reasons: reliable ? reasons : [], warnings: [...new Set(warnings)], parts,
    penalty: total - score, samples, span, sources };
}
