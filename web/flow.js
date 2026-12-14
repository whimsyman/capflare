// Changes compare actual observations from the same asset and source.
// Overlapping five-minute windows describe a change in pace, not new volume.
const minute = 60_000;
const clamp = n => Math.max(0, Math.min(n, 1));
const percent = (value, base) => {
  if (!Number.isFinite(value) || !(base > 0)) return null;
  const n = (value / base - 1) * 100;
  return Number.isFinite(n) ? n : null;
};

export function changes(t, now, previous) {
  const ago = (t.priceAt ?? now) - (previous?.priceAt ?? previous?.observedAt);
  const prior = previous?.id === t.id && ago >= 30_000 && ago <= 10 * minute ? previous : null;
  const pair = prior && prior.source === t.source && prior.pairAddress === t.pairAddress ? prior : null;
  const j = t.jupiter || {};
  const stale = j.updatedAt && (now - j.updatedAt > 5 * minute || j.updatedAt > now);
  const live = stale ? {} : j;
  const repeated = j.updatedAt != null && j.updatedAt === prior?.jupiter?.updatedAt;
  const windows = {};
  const change = (key, value, base, reported) => {
    const local = percent(value, base);
    windows[key] = local != null ? ago : reported != null ? 5 * minute : null;
    return local ?? reported ?? null;
  };
  const traders = live.traders ?? t.gecko?.traders ?? null;
  const before = live.traders != null ? (repeated ? null : prior?.jupiter?.traders) : pair?.gecko?.traders;
  const dollars = live.buyVolume != null && live.sellVolume != null ? live.buyVolume + live.sellVolume : 0;
  return {
    windows, traders, activeWallets: t.wallet?.winnerBuys ?? null,
    staleFlow: Boolean(stale),
    organicShare: dollars && live.organicVolume != null ? clamp(live.organicVolume / dollars) : null,
    buyVolumeShare: dollars ? clamp(live.buyVolume / dollars) : null,
    liquidityChange: change('liquidity', t.liquidity, pair?.liquidity, live.liquidityChange),
    holderChange: change('holders', live.holders, repeated ? null : prior?.jupiter?.holders, live.holderChange),
    volumeChange: change('volume', t.volume.m5, pair?.volume?.m5, live.volumeChange),
    traderChange: change('traders', traders, before),
    moveSince: change('price', t.price, pair?.price)
  };
}

// Risk points describe warning severity, not the probability of any event.
// Missing audit information never counts as evidence of a disabled authority.
export function assess(t) {
  const { liquidity, age, trades, marketCap, acceleration, volume, change, traders } = t;
  const j = t.jupiter || {}, w = t.wallet || {};
  const riskFactors = [];
  const flag = (description, points) => riskFactors.push([description, points]);
  if (!marketCap) flag('Missing market cap', 25);
  if (liquidity == null) flag('Liquidity unavailable', 30);
  else if (liquidity < 10_000 || liquidity / marketCap < .03) {
    flag('Thin liquidity', liquidity < 3000 || liquidity / marketCap < .01 ? 40 : 12);
  }
  if (t.liquidityChange <= -15) flag('Rapid liquidity decline', t.liquidityChange <= -30 ? 65 : 28);
  if (t.holderChange <= -10) flag('Holder count falling', 15);
  if (age != null && age < 60 * minute) flag('Pool under 1h old', age < 5 * minute ? 15 : 5);
  if (trades == null) flag('Trade count unavailable', 20);
  else if (trades < 10) flag('Few recent trades', 12);
  if (trades >= 10 && !t.sells.m5) flag('No recent sells', 65);
  if (t.boosted) flag('Paid promotion', 4);
  if (change.h1 > 500 || change.m5 > 100 || change.m5 < -25) flag('Extreme price swing', 15);
  if (change.m5 <= -40) flag('Sharp price collapse', 60);
  if (volume.m5 > liquidity * 2 && liquidity) flag('High turnover vs. liquidity', 15);
  if (acceleration == null) flag('Insufficient volume baseline', 4);
  if (j.isSus) flag('Flagged by Jupiter', 65);
  if (j.freezeAuthorityDisabled === false) flag('Freeze authority active', 60);
  if (j.mintAuthorityDisabled === false) flag('Mint authority active', 30);
  if (j.topHoldersPercentage > 40) flag('Concentrated holdings', j.topHoldersPercentage >= 70 ? 60 : 15);
  if (j.devBalancePercentage >= 10) flag('Large developer allocation', j.devBalancePercentage >= 25 ? 60 : 18);
  if (j.organicScoreLabel === 'low') flag('Low Jupiter organic score', 8);
  if (t.staleFlow) flag('Older Jupiter activity data', 6);
  // High trade counts alone do not establish wash trading. Look for a lack
  // of independent participation and an additional low-organic signal.
  if (traders > 0 && trades >= 30 && trades / traders >= 12) {
    flag('Many trades per trader', traders < 5 ? 40 : 18);
    if (j.organicScoreLabel === 'low' && t.organicShare != null && t.organicShare < .01) {
      flag('Possible artificial turnover', 35);
    }
  }
  if (w.launchBuyout) flag('Launch supply bought out', 65);
  if (w.bundlePct >= 20) flag('Concentrated launch purchases', w.bundlePct >= 40 ? 60 : 20);
  if (w.devSoldPct >= 25) flag('Developer selling', w.devSoldPct >= 75 ? 60 : 23);
  if (w.clusterSize >= 5) flag('Simultaneous wallet buys', w.clusterSize >= 12 ? 30 : 12);
  if (w.botBuys >= 3) flag('Repeated bot activity', 15);
  if (w.loserBuys >= 3 && w.loserBuys > (w.winnerBuys || 0)) flag('Loss-making wallets buying', 8);
  if (w.largeSells >= 2 && w.largeSells >= 2 * (w.largeBuys || 0)) flag('Large sellers dominate', 12);
  riskFactors.sort((a, b) => b[1] - a[1]);
  const riskScore = Math.min(100, riskFactors.reduce((n, [, points]) => n + points, 0));
  const flags = riskFactors.map(([label]) => label);
  const eligible = Boolean(riskScore < 55 && t.price > 0 && marketCap > 0 && liquidity >= 5000 &&
    liquidity / marketCap >= .02 && trades >= 10 && t.buys.m5 >= 2 && t.sells.m5 >= 2 &&
    volume.m5 >= 500 && change.m5 != null && (age != null ? age >= 3 * minute : acceleration != null) &&
    (traders == null || traders >= 5) && !(t.source === 'Jupiter' && t.staleFlow));
  return { riskScore, riskFactors, flags, eligible };
}

// Early score rewards broadening demand *before* a large price move. The
// momentum score in signals.js separately measures strength already visible.
export function earlyFlow(t) {
  const { eligible, riskScore, trades, buyShare, buyVolumeShare, acceleration, volumeChange,
    traders, traderChange, liquidityChange, holderChange, organicShare } = t;
  const w = t.wallet || {};
  const j = t.staleFlow ? {} : t.jupiter || {};
  const m5 = t.change.m5;
  const h1 = t.change.h1;
  const extended = m5 >= 40 || h1 >= 100 || (t.change.h6 >= 300 && h1 >= 25);
  const active = clamp(Math.sqrt((trades || 0) / 25)) * clamp(Math.sqrt(t.volume.m5 / 1500));
  const speed = Math.max(clamp(Math.log2(Math.max(1, acceleration)) / 2),
    .85 * clamp(volumeChange / 150));
  const demand = buyVolumeShare == null ? buyShare : .55 * buyShare + .45 * buyVolumeShare;
  const breadth = traders == null ? .35 * clamp(trades / 40) :
    .55 * clamp(traders / 30) + .25 * clamp(traderChange / 50) + .20 * clamp((j.netBuyers || 0) / 10);
  const growth = .55 * clamp(positiveGrowth(liquidityChange, 5)) +
    .45 * clamp(positiveGrowth(holderChange, 2));
  const organic = 3 * clamp((j.organicScore || 0) / 100) + 4 * clamp(organicShare / .12) +
    3 * clamp((j.organicBuyers || 0) / 4);
  const buyers = Math.max(0, (w.winnerBuys || 0) - (w.winnerSells || 0));
  const walletPoints = Math.min(5, buyers * 2 + Math.min(buyers, w.earlyWinners || 0));
  const timing = m5 == null || h1 == null || extended ? 0 :
    clamp((m5 + 5) / 5) * clamp((23 - m5) / 15) * clamp((90 - h1) / 55);
  const earlyParts = [
    ['Volume pickup', Math.round(25 * speed * active), 25],
    ['Buy demand', Math.round(20 * clamp((demand - .4) / .28) * active), 20],
    ['Participation', Math.round(15 * breadth), 15],
    ['Liquidity and holders', Math.round(15 * growth), 15],
    ['Organic and tracked flow', Math.round(organic + walletPoints), 15],
    ['Early timing', Math.round(10 * timing * active), 10]
  ];
  const total = earlyParts.reduce((n, [, points]) => n + points, 0);
  const late = extended ? 35 : Math.round(10 * clamp((m5 - 10) / 20));
  const earlyScore = Math.max(0, Math.min(eligible ? 100 : 39, total - Math.round(.35 * riskScore) - late));
  const earlyPenalty = total - earlyScore;
  const support = [speed >= .30, demand >= .54, growth >= .20, traderChange >= 20, buyers >= 2]
    .filter(Boolean).length;
  let stage = 'Quiet';
  if (riskScore >= 60) stage = 'Danger';
  else if (extended) stage = 'Extended';
  else if (eligible) {
    if (t.score >= 65 && (m5 >= 10 || (m5 >= 5 && h1 >= 35))) stage = 'Breakout';
    else if (m5 >= 3 && speed >= .25 && t.score >= 45 && demand >= .48) stage = 'Accelerating';
    else if (m5 >= -3 && m5 < 8 && demand >= .52 && earlyScore >= 48 && support >= 2) stage = 'Watch';
  }
  const reasons = [];
  if (stage === 'Danger') reasons.push(...t.flags.slice(0, 2));
  if (extended) reasons.push('Price has already moved sharply');
  if (!eligible && stage !== 'Danger') reasons.push('Activity or risk checks limit this signal');
  if (acceleration >= 1.5) reasons.push('5m volume is ' + acceleration.toFixed(1) + '× the prior pace');
  if (buyShare >= .54 && trades >= 10) reasons.push(Math.round(100 * buyShare) + '% buys across ' + trades + ' trades');
  if (liquidityChange >= 1) reasons.push('Liquidity up ' + liquidityChange.toFixed(1) + '%');
  if (holderChange >= .5) reasons.push('Holders up ' + holderChange.toFixed(1) + '%');
  if (traderChange >= 20 && traders >= 10) reasons.push('Active traders up ' + Math.round(traderChange) + '%');
  if (buyers > 0) reasons.push(buyers + ' more historically profitable wallets buying than selling');
  if (j.organicBuyers >= 3) reasons.push(j.organicBuyers + ' organic buyers reported by Jupiter');
  if (!reasons.length) reasons.push('No clear acceleration in participation or demand');
  return { earlyScore, earlyParts, earlyPenalty, stage, reasons };
}

function positiveGrowth(value, scale) {
  return value > 0 ? value / scale : 0;
}
