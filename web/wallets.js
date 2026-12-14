// Public Solana data only. No wallet connection, signing, API key, or payment.
// https://pumpdata.fun/openapi.json and https://pumpdata.fun/pump-fun-copy-trading
const ROOT = 'https://pumpdata.fun';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const classes = new Set(['winner', 'net_loser', 'bot', 'supply_seller', 'new', 'none']);
const valid = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const numeric = n => Number.isFinite(n) ? n : null;
function timestamp(value) {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  if (typeof value === 'number') return numeric(value < 1e12 ? value * 1000 : value);
  return typeof value === 'string' ? numeric(Date.parse(value)) : null;
}
const pct = n => numeric(n) !== null && n >= 0 ? Math.round(n * 10000) / 100 : null;
const clean = s => typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim() : '';
const unique = list => [...new Set(list)];
const newest = (a, b) => b.time - a.time;

async function read(path, signal) {
  const timeout = AbortSignal.timeout(5000);
  const response = await fetch(ROOT + path, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const seconds = Number(response.headers.get('retry-after')) || body?.retry_after_s || 0;
    const wait = Math.max(seconds * 1000, Number(body?.retryAfterMs) || 0,
      response.status === 402 ? DAY : response.status === 429 ? 5 * MIN : MIN);
    throw Object.assign(new Error('pumpdata.fun HTTP ' + response.status), { wait });
  }
  return response.json();
}

function record(address, row, now) {
  const recent = row?.recent;
  const sourceTime = timestamp(row?.freshness?.data_as_of);
  return {
    address, classification: classes.has(row?.class) ? row.class : 'unknown',
    netSol: numeric(row?.pnl_sol), spentSol: numeric(row?.put_in),
    receivedSol: numeric(row?.took_out), coins: numeric(row?.coins),
    firstSeen: numeric(Date.parse(row?.first_seen)), why: clean(row?.why).slice(0, 260),
    daysActive: numeric(recent?.days_active), medianHoldSec: numeric(recent?.median_hold_s),
    tradesPerDay: numeric(recent?.trades_per_day), fastPct: pct(recent?.fast_share),
    flipPct: pct(recent?.flip_share), snipePct: pct(recent?.snipe_share),
    recordAt: sourceTime ?? now, recordReported: sourceTime !== null
  };
}

// The large-trades endpoint supplies cap in SOL. The smaller-wallet tape does
// not. Never backfill an unknown historical cap from today's token quote.
function trade(row, solUsd, solUsdAt) {
  const time = timestamp(row?.ts) ?? timestamp(row?.at);
  if (!valid(row?.wallet) || !valid(row.mint) || !(time > 0) || time > Date.now() ||
      !['buy', 'sell'].includes(row.side)) return null;
  const rate = numeric(solUsd) > 0 ? solUsd : null;
  const entryCap = numeric(row.mcap_sol) > 0 && rate ? numeric(row.mcap_sol * rate) : null;
  const sol = numeric(row.sol) > 0 ? row.sol : null;
  const supplied = numeric(row.usd) > 0 ? row.usd : null;
  const usd = supplied ?? (sol && rate ? numeric(sol * rate) : null);
  return {
    address: row.wallet, mint: row.mint, symbol: clean(row.symbol).slice(0, 32),
    time, slot: numeric(row.slot), side: row.side, sol, venue: clean(row.venue).slice(0, 32),
    usd, usdEstimated: usd !== null && supplied === null,
    solUsd: rate, solUsdAt: rate ? solUsdAt : null,
    entryCap, early: row.side === 'buy' && entryCap !== null && entryCap <= 100_000
  };
}

/** Individual read, including recent trades returned by the wallet page.
 * netSol = lifetime SOL received minus spent, excluding unsold inventory.
 * The provider's class is a historical rule, not a signal to copy a trader.
 */
export async function fetchWallet(address, { signal } = {}) {
  if (!valid(address)) throw new Error('Enter a Solana wallet address.');
  const data = await read('/wallet/' + address + '.json', signal);
  if (data?.address !== address || !data.wallet) throw new Error('No wallet record available.');
  const profile = record(address, data.wallet, Date.now());
  const rows = data.last_trades?.trades;
  const trades = Array.isArray(rows) ? rows.map(row => trade({ ...row, wallet: address }))
    .filter(Boolean).sort(newest).map(t => ({ ...t, classification: profile.classification, netSol: profile.netSol })) : [];
  const historyTime = timestamp(data.last_trades?.as_of);
  return { ...profile, trades, historyAt: historyTime ?? Date.now(), historyReported: historyTime !== null };
}

function creatorStats(events) {
  const result = new Map();
  for (const row of events) {
    if (!valid(row?.mint) || !valid(row.deployer) || !Number.isFinite(row.ts)) continue;
    const value = result.get(row.mint) || {
      deployer: row.deployer, bundlePct: null, launchBuyout: null,
      devSellAt: null, devSoldPct: null, devSoldSol: null
    };
    if (row.kind === 'create') {
      value.bundlePct = pct(row.early_buy_share);
      value.launchBuyout = typeof row.launch_slot_buyout === 'boolean' ? row.launch_slot_buyout : null;
      value.devSoldSol = numeric(row.dev_sold_sol);
      value.devSoldPct = pct(row.dev_sold_share_of_bought);
      if (row.dev_first_sell > 0) value.devSellAt = row.dev_first_sell * 1000;
    } else if (row.kind === 'dev_sell' && row.ts * 1000 >= (value.devSellAt || 0)) {
      value.devSellAt = row.ts * 1000;
      value.devSoldPct = pct(row.sold_share_of_bought) ?? value.devSoldPct;
      // When the launch is outside coverage only the latest sale is known.
      value.lastSaleSol = numeric(row.sol);
    }
    result.set(row.mint, value);
  }
  return result;
}

function summarize(trades, creator) {
  const buys = trades.filter(t => t.side === 'buy');
  const sells = trades.filter(t => t.side === 'sell');
  const count = (list, filter) => unique(list.filter(filter).map(t => t.address)).length;
  const slots = new Map();
  for (const t of buys) {
    if (!t.slot) continue;
    if (!slots.has(t.slot)) slots.set(t.slot, new Set());
    slots.get(t.slot).add(t.address);
  }
  // Same-slot activity can be unrelated. It does not establish common ownership.
  const winner = t => t.classification === 'winner' && !t.creator;
  const large = t => t.usd >= 1000;
  return {
    devSoldPct: null, devSoldSol: null, devSellAt: null, launchBuyout: null, bundlePct: null,
    ...creator,
    winnerBuys: count(buys, winner), winnerSells: count(sells, winner),
    earlyWinners: count(buys, t => winner(t) && t.early),
    loserBuys: count(buys, t => t.classification === 'net_loser'),
    botBuys: count(buys, t => t.classification === 'bot'),
    largeBuys: count(buys, large), largeSells: count(sells, large),
    clusterSize: Math.max(0, ...[...slots.values()].map(s => s.size))
  };
}

function report({ tape, monitored, launches, sales, profiles, tokens, addresses, warnings, asOf,
  reportedTime, salesAsOf, trackedAsOf, solUsd, now }) {
  const symbols = new Map(tokens.filter(t => t.chain === 'solana').map(t => [t.address, t.symbol]));
  const creators = creatorStats([...launches, ...sales]);
  const isRecent = t => t.time > now - HOUR && t.time <= now;
  const large = tape.filter(isRecent);
  const identity = t => [t.address, t.mint, t.slot ?? t.time, t.side, t.sol].join(':');
  const known = new Set(large.map(identity));
  const rows = [...large, ...monitored.filter(t => isRecent(t) && !known.has(identity(t)))].sort(newest);
  const wallets = new Map();
  const byMint = {};
  const groups = new Map();
  function wallet(address) {
    if (!wallets.has(address)) {
      wallets.set(address, {
        ...(profiles.get(address) || record(address, null, null)), followed: addresses.includes(address),
        activeAt: null, buys: 0, sells: 0, earlyBuys: 0
      });
    }
    return wallets.get(address);
  }
  addresses.forEach(wallet);
  const trades = rows.map(t => {
    const w = wallet(t.address);
    w.activeAt ||= t.time;
    if (t.side === 'sell') w.sells++;
    else w.buys++;
    if (t.early) w.earlyBuys++;
    const enriched = {
      ...t, symbol: t.symbol || clean(symbols.get(t.mint)).slice(0, 32) || t.mint.slice(0, 7),
      classification: w.classification, netSol: w.netSol, followed: w.followed,
      creator: creators.get(t.mint)?.deployer === t.address
    };
    if (!groups.has(t.mint)) groups.set(t.mint, []);
    groups.get(t.mint).push(enriched);
    return enriched;
  });
  for (const [mint, items] of groups) byMint[mint] = summarize(items, creators.get(mint));
  for (const mint of symbols.keys()) {
    if (creators.has(mint) && !groups.has(mint)) byMint[mint] = summarize([], creators.get(mint));
  }
  const ranked = [...wallets.values()].sort((a, b) =>
    Number(a.netSol === null) - Number(b.netSol === null) || b.netSol - a.netSol || b.activeAt - a.activeAt);
  // This independent feed can overlap the large-trade tape. Do not add its
  // amounts a second time to wallet totals or treat an exit as a full sale.
  const exits = sales.map(row => trade({ ...row, wallet: row.deployer, side: 'sell' }, solUsd, asOf))
    .filter(t => t && isRecent(t) && t.time > now - 20 * MIN).sort(newest).map(t => ({
      ...t, creator: true, followed: addresses.includes(t.address),
      symbol: t.symbol || clean(symbols.get(t.mint)).slice(0, 32) || t.mint.slice(0, 7),
      classification: profiles.get(t.address)?.classification || 'unknown',
      netSol: profiles.get(t.address)?.netSol ?? null
    }));
  return { asOf, reportedTime, salesAsOf, trackedAsOf, source: 'pumpdata.fun',
    warnings: unique(warnings), wallets: ranked, trades, sales: exits, byMint };
}

/**
 * Reuse a tracker for each poll. serialize() is a bounded JSON-safe cache for
 * server restarts. Pass up to 50 optional public addresses to scan({addresses}).
 * The one-hour sample combines $1k+ trades with prints from monitored wallets.
 * Counts on a token are unique wallets. Per-wallet counts are sampled trades.
 * Early = observed buy at an estimated cap <= $100k, not necessarily first buy.
 * Timestamps are epoch ms. Percentages use 0–100. Missing fields stay null.
 */
export function createWalletTracker(initialCache = {}) {
  const state = initialCache?.version === 1 ? initialCache : {};
  const profiles = new Map((state.profiles || []).map(p => [p.address, p]));
  const times = { ...state.times };
  const waits = { ...state.waits };
  let tape = state.tape || [], monitored = state.monitored || [];
  let launches = state.launches || [], sales = state.sales || [];
  let asOf = state.asOf || null, solUsd = state.solUsd || null;
  let reportedTime = state.reportedTime === true;
  let lastAddresses = state.lastAddresses || '';
  const browser = typeof window !== 'undefined' && typeof document !== 'undefined';

  async function scan({ tokens = [], addresses = [], signal } = {}) {
    signal?.throwIfAborted();
    const now = Date.now();
    const warnings = [];
    addresses = unique(addresses.filter(valid)).slice(0, 50);
    const changed = lastAddresses !== addresses.join(',');
    const due = (name, interval) => now - (times[name] || 0) >= interval;
    async function refresh(key, interval, task, warning) {
      if (waits[key] > now) { warnings.push(warning); return; }
      if (!due(key, interval)) return;
      try {
        await task();
        times[key] = now;
        delete waits[key];
      } catch (error) {
        signal?.throwIfAborted();
        waits[key] = now + (error.wait || MIN);
        warnings.push(warning);
      }
    }

    async function events(kind, filter, windowMs) {
      const since = Math.floor((now - windowMs) / 1000);
      const data = await read('/events/since.json?kinds=' + kind + '&limit=2000&since=' + since + '&' + filter, signal);
      if (!Array.isArray(data.events)) throw new Error('No event data');
      if (data.more || data.events.length > 450) warnings.push('Launch or exit coverage is partial.');
      // Cache only the fields needed for risks, without links or launch metadata.
      const fields = ['kind', 'mint', 'deployer', 'ts', 'usd', 'slot', 'dev_sold_sol', 'dev_sold_share_of_bought',
        'dev_first_sell', 'early_buy_share', 'launch_slot_buyout', 'sold_share_of_bought', 'sol'];
      return data.events.filter(row => row?.kind === kind && valid(row.mint) && valid(row.deployer))
        .slice(-450).map(row => ({ symbol: clean(row.symbol).slice(0, 32),
          ...Object.fromEntries(fields.filter(k => k in row).map(k => [k, row[k]])) }));
    }
    await Promise.all([
      refresh('large', MIN, async () => {
        const data = await read('/trades/large.json?min_usd=1000&limit=1000', signal);
        if (!Array.isArray(data.trades)) throw new Error('No large trade data');
        if (data.more || data.trades.length > 350) warnings.push('Large trades are sampled.');
        const sourceTime = timestamp(data.as_of);
        if (sourceTime > Date.now() + MIN || (reportedTime && sourceTime && sourceTime < asOf)) throw new Error('Invalid sample time');
        reportedTime = sourceTime !== null;
        asOf = sourceTime ?? now;
        solUsd = numeric(data.sol_usd);
        tape = data.trades.map(row => trade(row, solUsd, asOf)).filter(Boolean).sort(newest).slice(0, 350);
      }, 'Large trade feed delayed.'),
      refresh('launch', 5 * MIN, async () => {
        launches = await events('create', 'min_mcap=3000', 59 * MIN);
      }, 'Launch history delayed.'),
      refresh('sale', 2 * MIN, async () => {
        sales = await events('dev_sell', 'min_usd=100', 20 * MIN);
      }, 'Creator sales delayed.')
    ]);
    const rate = asOf && Date.now() - asOf <= 5 * MIN ? solUsd : null;
    if (due('launch', HOUR)) launches = [];
    if (due('sale', 20 * MIN)) sales = [];
    for (const [address, p] of profiles) if (now - p.recordAt >= DAY) profiles.delete(address);
    const known = new Set(tokens.filter(t => t.chain === 'solana').map(t => t.address));
    const pool = tape.filter(t => t.time >= now - HOUR);
    const priority = t => Number(known.has(t.mint)) * 4 + Number(t.side === 'buy') * 2 + Number(t.early);
    const candidates = unique([...addresses, ...pool.sort((a, b) => priority(b) - priority(a)).map(t => t.address)])
      .filter(a => !profiles.has(a));
    const first = !times.profiles;
    // Browser requests use the CORS-enabled public wallet pages. Server batches
    // use /free/wallets (up to 2,000 lookups per IP daily, max 50 per call).
    if (candidates.length) await refresh('profiles', browser ? 5 * MIN : 8 * MIN, async () => {
      if (browser) {
        const pending = candidates.slice(0, first ? 8 : 4);
        for (let i = 0; i < pending.length; i += 3) {
          await Promise.all(pending.slice(i, i + 3).map(async a => {
            const { trades, ...p } = await fetchWallet(a, { signal });
            profiles.set(a, p);
          }));
        }
      } else {
        const batch = candidates.slice(0, first ? 40 : 10);
        const result = await read('/free/wallets?addresses=' + batch.join(','), signal);
        if (!batch.some(a => result?.[a]?.class)) throw new Error('Missing profiles');
        for (const a of batch) if (result[a]?.class) profiles.set(a, record(a, result[a], now));
      }
    }, 'Some wallet histories are unavailable.');
    while (profiles.size > 450) profiles.delete(profiles.keys().next().value);

    // Continue following recently observed profitable wallets, even when a new
    // buy is below the large-trade threshold. Avoid high-frequency bot streams.
    const winners = [...profiles.values()].filter(p =>
      p.classification === 'winner' && p.tradesPerDay < 150 && p.flipPct < 50
    ).sort((a, b) => b.netSol - a.netSol);
    const tracked = unique([...addresses, ...winners.map(p => p.address)]).slice(0, 50);
    if (changed) {
      monitored = [];
      lastAddresses = addresses.join(',');
    }
    if (tracked.length) await refresh('tracked', changed ? 0 : 5 * MIN, async () => {
      const since = Math.floor(Math.max(now - HOUR, !changed && times.tracked ? times.tracked - MIN : 0) / 1000);
      const data = await read('/trades/since.json?wallets=' + tracked.join(',') + '&since=' + since +
        '&limit=500' + (addresses.length ? '' : '&min_sol=0.5'), signal);
      if (!Array.isArray(data.trades)) throw new Error('No monitoring data');
      if (data.more || data.trades.length > 250) warnings.push('Tracked trades are sampled.');
      const recent = data.trades.filter(row => tracked.includes(row?.wallet)).map(row => trade(row, rate, asOf)).filter(Boolean);
      monitored = [...recent, ...monitored.filter(t => t.time < since * 1000 && t.time > now - HOUR)]
        .sort(newest).slice(0, 250);
    }, 'Smaller tracked trades are delayed.');
    signal?.throwIfAborted();
    return report({ tape, monitored, launches, sales, profiles, addresses, tokens, warnings,
      asOf, reportedTime, salesAsOf: times.sale ?? null, trackedAsOf: tracked.length ? times.tracked ?? null : null,
      solUsd: rate, now: Date.now() });
  }

  function serialize() {
    return { version: 1, times: { ...times }, waits: { ...waits }, tape, monitored, launches, sales,
      asOf, reportedTime, solUsd, profiles: [...profiles.values()], lastAddresses };
  }
  return { scan, serialize };
}
