// Public Solana data only. No wallet connection, signing, API key, or payment.
// https://pumpdata.fun/openapi.json and https://pumpdata.fun/pump-fun-copy-trading
const ROOT = 'https://pumpdata.fun';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const classes = new Set(['winner', 'net_loser', 'bot', 'supply_seller', 'new', 'none']);
const valid = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const numeric = n => Number.isFinite(n) ? n : null;
const nonnegative = n => Number.isFinite(n) && n >= 0 ? n : null;
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const source = value => ['live', 'fill'].includes(value) ? value : null;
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
    const retry = response.headers?.get('retry-after');
    const seconds = Number(retry) || (Date.parse(retry) - Date.now()) / 1000 || Number(body?.retry_after_s) || 0;
    const wait = Math.max(seconds * 1000, Number(body?.retryAfterMs) || 0,
      response.status === 402 ? DAY : response.status === 429 ? 5 * MIN : MIN);
    throw Object.assign(new Error('pumpdata.fun HTTP ' + response.status), { wait, status: response.status });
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

function walletPage(address, data) {
  if (data?.address !== address || !data.wallet) throw new Error('No wallet record available.');
  const profile = record(address, data.wallet, Date.now());
  const rows = data.last_trades?.trades;
  const trades = Array.isArray(rows) ? rows.filter(row => row?.wallet == null || row.wallet === address)
    .map(row => trade({ ...row, wallet: address }))
    .filter(Boolean).sort(newest).map(t => ({ ...t, classification: profile.classification, netSol: profile.netSol })) : [];
  const historyTime = timestamp(data.last_trades?.as_of);
  return { ...profile, trades, historyAt: historyTime ?? Date.now(), historyReported: historyTime !== null };
}

function observation(value) {
  const time = timestamp(value);
  return time > 0 && time <= Date.now() ? time : null;
}

// Both account endpoints return one aggregate per mint, up to 100. A
// malformed or duplicated row must not silently turn into another holding.
function perMint(rows, project) {
  const byMint = new Map();
  for (const row of rows.slice(0, 100)) {
    if (valid(row?.mint) && !byMint.has(row.mint)) byMint.set(row.mint, project(row));
  }
  return [...byMint.values()];
}

// The nightly record uses the provider's average cost, including zero cost
// for tokens received without a recorded purchase. Totals may include many
// more mints than the displayed list. Never recompute totals from a page.
function profitReport(address, data) {
  const at = observation(data?.data_as_of);
  const totals = data?.totals;
  if (data?.wallet !== address || data.window !== 'all' || !at ||
      !totals || !Array.isArray(data.coins)) return null;
  const coins = perMint(data.coins, row => {
    const tokensHeld = nonnegative(row.tokens_held);
    const valueSol = nonnegative(row.value_sol);
    // On an unpriced open holding the API can repeat net cash in pnl_sol.
    const priced = tokensHeld === 0 || (valueSol !== null && nonnegative(row.price_sol) > 0);
    return {
      mint: row.mint, spentSol: nonnegative(row.put_in), receivedSol: nonnegative(row.took_out),
      tokensHeld, priceSol: nonnegative(row.price_sol), valueSol, costSol: nonnegative(row.cost_sol),
      realizedSol: numeric(row.realized_sol), unrealizedSol: priced ? numeric(row.unrealized_sol) : null,
      netSol: numeric(row.net_sol), pnlSol: priced ? numeric(row.pnl_sol) : null,
      trades: count(row.trades), firstTrade: observation(row.first_trade),
      lastTrade: observation(row.last_trade), priceSource: source(row.price_source)
    };
  });
  const omitted = count(data.omitted), unpriced = count(totals.unpriced);
  return {
    at, omitted, unpriced, valuedCoins: count(totals.valued_coins),
    partial: totals.totals_source === 'partial' || omitted !== 0 || unpriced !== 0 ||
      coins.length !== data.coins.length || coins.some(c => c.pnlSol === null),
    realizedSol: numeric(totals.realized_sol), unrealizedSol: numeric(totals.unrealized_sol),
    valueSol: nonnegative(totals.value_sol), netSol: numeric(totals.net_sol), pnlSol: numeric(totals.pnl_sol),
    spentSol: nonnegative(totals.put_in), receivedSol: nonnegative(totals.took_out), coins
  };
}

// Live token-account balances and nightly holdings have different clocks.
// In particular, the positions response can include yesterday's cost for a
// quantity the address has since sold. Do not use those P&L fields.
function holdings(address, data) {
  const at = observation(data?.as_of);
  if (data?.wallet !== address || !at || !Array.isArray(data.mints)) return null;
  const mints = perMint(data.mints, row => ({
    mint: row.mint, tokens: nonnegative(row.tokens),
    decimals: row.decimals <= 18 ? count(row.decimals) : null,
    frozen: typeof row.frozen === 'boolean' ? row.frozen : null,
    priceSol: nonnegative(row.price_sol), priceUsd: nonnegative(row.price_usd),
    valueSol: nonnegative(row.value_sol), valueUsd: nonnegative(row.value_usd),
    lastTrade: observation(row.last_trade), priceSource: source(row.source)
  }));
  const omitted = count(data.omitted);
  return {
    at, count: count(data.count), omitted, totalSol: nonnegative(data.total_sol),
    totalUsd: nonnegative(data.total_usd), solUsd: nonnegative(data.sol_usd),
    partial: omitted !== 0 || mints.length !== data.count || mints.length !== data.mints.length ||
      mints.some(m => m.valueSol === null || m.valueUsd === null), mints
  };
}

const rawUnits = n => typeof n === 'string' && /^\d{1,20}$/.test(n) ? n : null;
function recentActivity(addresses, data, start) {
  const at = observation(data?.as_of);
  if (!at || !Array.isArray(data?.wallets) || data.wallets.length !== addresses.length ||
      !addresses.every(a => data.wallets.includes(a)) || !Array.isArray(data.trades)) return null;
  const since = Math.max(start, timestamp(data.since) || 0, timestamp(data.kept_since) || 0);
  if (since > at) return null;
  const trades = [];
  for (const row of data.trades.slice(0, 2000)) {
    if (!addresses.includes(row?.wallet)) continue;
    const t = trade(row);
    if (!t || t.time < since || t.time > at) continue;
    const solRaw = rawUnits(row.sol_raw);
    const amount = Number(solRaw) / 1e9;
    if (amount > 0 && (t.sol === null || Math.abs(amount - t.sol) < Math.max(0.000001, t.sol * .001))) {
      t.sol = amount;
    }
    const signature = row.signature ?? row.tx_hash;
    trades.push({...t, index: count(row.idx), pool: valid(row.pool) ? row.pool : null,
      signature: typeof signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{85,88}$/.test(signature) ? signature : null,
      solRaw, tokensRaw: rawUnits(row.tokens_raw)});
  }
  const next = timestamp(data.next_since);
  return {
    at, since, nextSince: next >= since && next <= at + 1000 ? next : null,
    partial: data.more !== false || since > start || data.trades.length !== trades.length ||
      (data.count != null && data.count !== trades.length), trades: trades.sort(newest)
  };
}

const tradePath = (addresses, start) => '/trades/since.json?wallets=' + addresses.join(',') +
  '&since=' + Math.floor(start / 1000) + '&limit=2000';

// Public wallet activity is sampled to the second. The caller decides
// whether to overlap adjacent windows to account for later arrivals.
export async function readTradeWindow(addresses, sinceMs, signal) {
  signal?.throwIfAborted();
  const now = Date.now();
  if (!Number.isSafeInteger(sinceMs) || sinceMs < 0 || sinceMs > now) throw new Error('Invalid start time.');
  const ids = unique(Array.isArray(addresses) ? addresses.filter(valid) : []);
  if (ids.length > 50) throw new Error('Select up to 50 wallets.');
  if (!ids.length) return {trades: [], at: null, partial: false, nextSince: null};
  const start = Math.floor(Math.max(now - 3 * HOUR, sinceMs) / 1000) * 1000;
  const data = await read(tradePath(ids, start), signal);
  signal?.throwIfAborted();
  const result = recentActivity(ids, data, start);
  if (!result) throw new Error('Invalid wallet activity response.');
  result.partial ||= start > sinceMs;
  result.trades = result.trades.filter(t => t.time >= sinceMs);
  return result;
}

// Only explicit inspections use these endpoints. Keep a bounded in-memory
// cache, outside the regular tracker, and respect per-address retry delays.
const detailsCache = new Map();
async function optional(address, type, path, ttl, parse, signal) {
  const key = address + ':' + type;
  const cached = detailsCache.get(key);
  if (cached && cached.until > Date.now()) return cached.value;
  let value = null;
  try {
    const data = await read(path, signal);
    signal?.throwIfAborted();
    value = parse(address, data);
    if (!value) ttl = 15_000;
    if (type === 'positions' && value?.count === 0) ttl = 30_000;
  } catch (error) {
    signal?.throwIfAborted();
    ttl = error.wait || 15_000;
  }
  detailsCache.delete(key);
  detailsCache.set(key, {value, until: Date.now() + ttl});
  while (detailsCache.size > 60) detailsCache.delete(detailsCache.keys().next().value);
  return value;
}

/** Individual wallet page. netSol is SOL received minus spent, excluding
 * unsold inventory. Pass details:true on demand for per-coin P&L, actual
 * holdings and the separate three-hour tape. Each can fail independently.
 */
export async function fetchWallet(address, { signal, details = false } = {}) {
  if (!valid(address)) throw new Error('Enter a Solana wallet address.');
  signal?.throwIfAborted();
  const path = '/wallet/' + address;
  if (!details) return walletPage(address, await read(path + '.json', signal));
  const start = Math.floor((Date.now() - 3 * HOUR) / 1000) * 1000;
  const [page, pnl, positions, recent] = await Promise.all([
    optional(address, 'page', path + '.json', 10_000, walletPage, signal),
    optional(address, 'pnl', path + '/pnl.json', MIN, profitReport, signal),
    optional(address, 'positions', path + '/positions.json', 5 * MIN, holdings, signal),
    optional(address, 'recent', tradePath([address], start), 10_000,
      (id, data) => recentActivity([id], data, start), signal)
  ]);
  signal?.throwIfAborted();
  if (!page && !pnl && !positions && !recent) throw new Error('No wallet record available.');
  const profile = page || {...record(address, null, null), trades: [], historyAt: null, historyReported: false};
  const decimals = new Map(positions?.mints.map(m => [m.mint, m.decimals]));
  return {...profile, pnl, positions, recent: recent && {
    ...recent, trades: recent.trades.map(t => {
      const places = decimals.get(t.mint);
      const tokens = places != null && t.tokensRaw ? Number(t.tokensRaw) / 10 ** places : null;
      return {...t, tokens, classification: profile.classification, netSol: profile.netSol};
    })
  }};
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
