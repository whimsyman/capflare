import { avatar, esc, fmt, icon, money, network, short } from './ui.js';
import { rememberFocus, revealTab } from './view.js';
import { analyzeTrades } from './trade-analysis.js';

const classes = {
  winner: 'Winner', net_loser: 'Net loser', bot: 'Bot', supply_seller: 'Supply seller',
  new: 'New wallet', none: 'Unclassified', unknown: 'Unclassified'
};
const valid = address => typeof address === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
const known = Number.isFinite;
const units = n => !known(n) ? '—' : Math.abs(n) < .001 && n ? n.toPrecision(3) : fmt(n, 4);
const net = n => !known(n) ? '—' : '<span class="' + (n > 0 ? 'up' : n < 0 ? 'negative' : '') +
  '">' + (n > 0 ? '+' : '') + units(n) + '</span>';
const color = name => name === 'winner' ? 'up' : name === 'net_loser' ? 'negative' : 'muted';
const label = name => Object.hasOwn(classes, name) ? classes[name] : classes.unknown;
const minute = 60_000;
const timeOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };
const clock = new Intl.DateTimeFormat([], timeOptions).format;
const day = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }).format;
const stamp = new Intl.DateTimeFormat([], { ...timeOptions, month: 'short', day: 'numeric', timeZoneName: 'short' }).format;
const dollars = new Intl.NumberFormat('en-US', { style:'currency', currency:'USD' }).format;
export function tradeDollars(t) {
  if (!Number.isFinite(t.usd)) return '—';
  return (t.usdEstimated === false ? '' : '≈') + (t.usd > 0 && t.usd < .01 ? '&lt;$0.01' : dollars(t.usd));
}
function ago(time, now) {
  const minutes = Math.floor((now - time) / minute);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + 'm ago';
  return minutes < 1440 ? Math.floor(minutes / 60) + 'h ago' : day(time);
}
const age = secs => secs == null ? '—' : secs < 60 ? fmt(secs) + 's' :
  secs < 3600 ? fmt(secs / 60) + 'm' : fmt(secs / 3600) + 'h';
const cache = new Map();
let page, props, lookupRequest, inspecting = '', pending = false, error = '', busy = false;
let scope = 'all', side = 'all', sort = 'net', panel = 'tape', period = 'sample', section = 'trades';
let filter = '', order = 'new', expanded = '', prior, retryAt = 0;
const batch = 8;
let rosterLimit = batch, tapeLimit = batch, query = '';

// Mirrored address fingerprints help distinguish similar-looking public keys.
function fingerprint(address) {
  let hash = 2166136261;
  for (const c of address) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  const hue = (hash >>> 0) % 360;
  let d = '';
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
    if (hash & (1 << (3 * y + Math.min(x, 4 - x)))) d += 'M' + x + ' ' + y + 'h1v1h-1Z';
  }
  return '<svg aria-hidden="true" class="wr-face" viewBox="-1 -1 7 7" style="--h:' +
    hue + '"><path fill="currentColor" d="' + d + '"/></svg>';
}

function follow(address, full = false) {
  const saved = props.following.includes(address);
  const text = saved ? 'Unfollow' : 'Follow';
  return `<button class="${full ? 'btn wr-follow' : 'favorite'}" data-wr-follow="${address}"
    title="${text} wallet" aria-label="${text} wallet ${address}" aria-pressed="${saved}">
    ${icon('star', 16)}${full ? (saved ? 'Following' : 'Follow') : ''}</button>`;
}

function tabs(values, kind, active) {
  return values.map(([value, text]) =>
    `<button data-wr-${kind}="${value}" aria-pressed="${value === active}">${text}</button>`).join('');
}

function summary(trades, loaded) {
  const withSol = trades.filter(t => t.sol != null);
  const total = side => withSol.reduce((n, t) => n + (t.side === side ? t.sol : 0), 0);
  const buys = total('buy'), sells = total('sell');
  const share = withSol.length === trades.length && (buys + sells) ? Math.round(100 * buys / (buys + sells)) : null;
  return `<div><small>Active wallets</small><strong>${loaded ? fmt(new Set(trades.map(t => t.address)).size) : '—'}</strong></div>
    <div><small>Trades</small><strong>${loaded ? fmt(trades.length) : '—'}</strong></div>
    <div class="wr-share"><small>Buy share · SOL</small>
      <strong>${share == null ? '—' : share + '%'}${share == null ? '' :
        `<span class="wr-meter" title="${units(buys)} SOL buys · ${units(sells)} SOL sells"><i style="width:${share}%"></i></span>`}</strong></div>`;
}

function walletRow(w) {
  const n = w.buys + w.sells;
  return `<div class="wr-person ${inspecting === w.address ? 'selected' : ''}">
    <button data-wr-wallet="${w.address}" title="View ${w.address}">
      ${fingerprint(w.address)}
      <span><span class="wr-key">${short(w.address)}</span><small class="${color(w.classification)}">${label(w.classification)}</small></span>
      <span><span class="wr-amount">${net(w.netSol)}</span><small>${n === 1 ? '1 trade' : fmt(n) + ' trades'}</small></span>
    </button>${follow(w.address)}</div>`;
}

const symbolFor = (t, byMint) => byMint.get(t.mint)?.symbol || t.symbol || t.mint.slice(0, 6);
function tokenLink(t, byMint) {
  const token = byMint.get(t.mint);
  const symbol = symbolFor(t, byMint);
  return `<button class="wr-token" data-wr-coin="solana:${t.mint}" title="${esc(symbol)} · ${t.mint}">
    ${token ? avatar(token) : network('solana')}<b dir="auto">${esc(symbol)}</b></button>`;
}

const exact = (label, mint) => `<button class="wr-mint" data-wr-mint="${mint}" title="Copy ${label}">
  <span>${mint}</span>${icon('copy', 13)}</button>`;
const fact = (label, value) => `<div><small>${label}</small><strong>${value}</strong></div>`;
const hasTime = (time, now) => known(time) && time > 0 && time <= now;
const quoteType = source => source === 'live' ? 'Trade price' : source === 'fill' ? 'Hourly price' : 'No price';
const shown = n => known(n) ? fmt(n, 0) : '—';
const when = n => known(n) && n > 0 ? stamp(n) : '—';
const sourceNames = { sample:'Public sample', history:'Latest records', recent:'Last 3h' };
const tradeKey = t => [t.address,t.mint,t.time,t.slot,t.index,t.side,t.sol].join('-');

function openDetails(key, name) {
  return `<button class="wr-expand" aria-label="Trade details for ${esc(name)}" data-wr-expand="${esc(key)}"
    aria-expanded="${expanded === key}">${icon('drop', 16)}</button>`;
}

// Show wallet-level economics only in the profile. An individual sell print
// cannot establish realized P&L without a purchase basis and complete records.
function tradeDetails(t, group, byMint) {
  const rate = t.solUsd ? 'Estimated USD uses ' + dollars(t.solUsd) + ' per SOL' +
    (t.solUsdAt ? ' at ' + stamp(t.solUsdAt) : '') + '.' : '';
  const fields = [
    fact('Local time',when(t.time)), fact('Venue',esc(t.venue || '—')), fact('Slot',shown(t.slot)),
    fact('Trade size · SOL',units(t.sol)), fact('USD size',tradeDollars(t)),
    fact('Cap at trade',known(t.entryCap) ? '≈' + dollars(t.entryCap) : '—')
  ];
  if (known(t.tokenAmount)) fields.push(fact('Token amount',units(t.tokenAmount)));
  if (known(t.priceSol)) fields.push(fact('SOL per token',units(t.priceSol)));
  if (group) {
    fields.push(fact('Buys · records',shown(group.buys)),fact('Sells · records',shown(group.sells)),
      fact('Net flow · SOL',net(group.flowSol)));
  }
  const pnl = group?.provider;
  return `<div class="wr-expanded">
    <div class="wr-data">${fields.join('')}</div>
    ${group ? '<small>Counts and net flow cover this token in the selected records, across both sides.</small>' : ''}
    ${pnl ? `<div class="wr-past">All-time token P&amp;L · SOL ${net(pnl.pnlSol)}
      <small>Nightly record · ${when(pnl.at)}</small></div>` : ''}
    <small>${esc(rate)} Profit for this individual trade is unavailable.</small>
    <div class="wr-code">Mint ${exact('token mint',t.mint)}</div>
    ${valid(t.pool) ? `<div class="wr-code">Pool ${exact('pool address',t.pool)}</div>` : ''}
    <div class="wr-inline">
      ${!inspecting ? `<button data-wr-wallet="${t.address}">View wallet ${icon('arrow',13)}</button>` : ''}
      <button data-wr-filter="${t.mint}">Only ${esc(symbolFor(t,byMint))}</button>
      <a target="_blank" rel="noreferrer" href="https://dexscreener.com/solana/${t.mint}">DEX Screener ${icon('outward',13)}</a>
    </div></div>`;
}

function tapeRow(t, byMint, now, group, key) {
  const buy = t.side === 'buy';
  const cap = !known(t.entryCap) ? '—' : '≈' + money(t.entryCap);
  const timestamp = `<time datetime="${new Date(t.time).toISOString()}" title="${stamp(t.time)}">${clock(t.time)}
    <small>${ago(t.time, now)}</small></time>`;
  const who = inspecting ? `<div class="wr-venue">${esc(t.venue || '—')}<small>${t.slot ? 'Slot ' + shown(t.slot) : ''}</small></div>` :
    `<button data-wr-wallet="${t.address}" title="View ${t.address}"><span class="wr-key">${short(t.address)}</span>
      <small class="${t.creator ? 'warn' : color(t.classification)}">${t.creator ? 'Creator' : label(t.classification)}</small>
    </button>`;
  return `<div class="wr-print${key === expanded ? ' is-open' : ''}">
    ${timestamp}${who}
    <div class="wr-action"><span class="wr-side ${buy ? 'up' : 'negative'}">${buy ? 'Buy' : 'Sell'}</span>
      <small title="${stamp(t.time)}">${now-t.time >= 24*60*minute ? day(t.time) : clock(t.time).slice(0,5)}</small></div>
    <div class="wr-asset">${tokenLink(t, byMint)}<small title="${t.mint}">${short(t.mint)}</small></div>
    <span class="wr-size">${units(t.sol)}<small>${tradeDollars(t)}</small></span>
    <span class="wr-cap ${t.early ? 'early' : ''}">${cap}</span>
    ${openDetails(key, symbolFor(t,byMint) + ' at ' + stamp(t.time))}
  </div>${expanded === key ? tradeDetails(group?.trades.find(r=>tradeKey(r)===tradeKey(t)) || t,group,byMint) : ''}`;
}

// Nightly average cost and the provider's separate balance snapshot can
// disagree after transfers. Never mix their times, token amounts or prices.
export function walletProfit(profile, now = Date.now()) {
  const pnl = profile?.pnl;
  if (!hasTime(pnl?.at, now)) return '';
  const partial = pnl.partial || pnl.unpriced > 0;
  const coverage = [partial ? 'Partial coverage' : '', pnl.unpriced > 0 ? shown(pnl.unpriced) + ' unpriced' : '',
    pnl.omitted > 0 ? shown(pnl.omitted) + ' tokens omitted from list' : ''].filter(Boolean).join(' · ');
  return `<div class="wr-profit">
    ${fact(partial ? 'Estimated P&amp;L · SOL' : 'Total P&amp;L · SOL',net(pnl.pnlSol))}
    ${fact('Realized · SOL',net(pnl.realizedSol))}${fact('Unrealized · SOL',net(pnl.unrealizedSol))}
    ${fact('Priced value · SOL',units(pnl.valueSol))}
    <div class="wr-basis"><span>All time · Nightly record ${when(pnl.at)}</span>
      ${coverage ? '<span class="warn">' + coverage + '</span>' : ''}</div>
    </div>`;
}

function profileCard(profile, now) {
  if (!inspecting) return '';
  const profit = walletProfit(profile,now);
  const record = profit && !profile.recordAt ? profile.pnl : profile;
  const values = profile && [
    ['Net cash · SOL', net(record.netSol)], ['Spent · SOL', units(record.spentSol)],
    ['Received · SOL', units(record.receivedSol)], ['Tokens', shown(profile.coins)],
    ['Median hold', age(profile.medianHoldSec)], ['Trades per day', known(profile.tradesPerDay) ? fmt(profile.tradesPerDay) : '—']
  ];
  return `<article class="wr-profile">
    <div class="wr-phead">
      ${fingerprint(inspecting)}
      <button class="wr-address" title="Copy ${inspecting}" data-wr-copy="${inspecting}">
        <span>${short(inspecting)}</span>${icon('copy', 15)}</button>
      <a class="wr-explorer" href="https://solscan.io/account/${inspecting}" target="_blank" rel="noreferrer"
        title="Open account on Solscan" aria-label="Open account on Solscan">${icon('outward',15)}</a>
      <span class="${color(profile?.classification)}">${label(profile?.classification)}</span>
      ${follow(inspecting, true)}
      <button class="square" aria-label="Close wallet" data-wr-close>${icon('close')}</button>
    </div>
    ${profit}
    ${values ? `<div class="wr-facts">${values.map(([label,value])=>fact(label,value)).join('')}</div>` : ''}
    <div class="wr-explain" role="status">${pending ? 'Checking public records…' :
      error ? esc(error) : !profit ? 'Profit data unavailable. Net cash is SOL received minus SOL spent.' :
      esc(profile?.why || '')}</div>
    <small>${profile?.recordAt ? (profile.recordReported ? 'Profile as of ' : 'Profile checked ') + stamp(profile.recordAt) + '. ' : ''}
      Net cash excludes holdings. ${profit ? 'Average cost can treat transfers as free. Unpriced holdings may count as zero.' : ''}</small>
  </article>`;
}

function empty(text) {
  return `<div class="wr-empty">${icon('radar', 26)}<span>${text}</span></div>`;
}

function matches(t, input, byMint) {
  if (!input) return true;
  if (valid(input)) return input === t.mint || input === t.address;
  return t.mint.includes(input) || t.address?.includes(input) ||
    symbolFor(t, byMint).toLowerCase().includes(input.toLowerCase());
}

const compare = (a, b, asc = false) => Number(known(b)) - Number(known(a)) ||
  (known(a) && known(b) ? (asc ? a - b : b - a) : 0);

// A repeated mint leaves the cost basis ambiguous. Keep hourly/on-chain
// pricing completely separate from the provider's all-time record.
export function walletAssets(profile, { kind = 'pnl', order = 'high', input = '', now = Date.now(), byMint = new Map() } = {}) {
  const holdings = kind === 'positions';
  const source = holdings ? profile?.positions : profile?.pnl;
  if (!hasTime(source?.at,now)) return [];
  const items = new Map();
  for (const item of (holdings ? source.mints : source.coins) || []) {
    if (!valid(item?.mint)) continue;
    items.set(item.mint, items.has(item.mint) ? null : item);
  }
  const metric = holdings ? 'valueSol' : 'pnlSol';
  return [...items.values()].filter(t => t && matches(t,input.trim(),byMint)).sort((a,b) =>
    (order === 'new' ? compare(a.lastTrade,b.lastTrade) : order === 'activity' ? compare(a.trades,b.trades) :
      compare(a[metric],b[metric],order === 'low')) || a.mint.localeCompare(b.mint));
}

function assetRow(t, byMint, holdings, peak) {
  const symbol = symbolFor(t,byMint);
  const key = section + '-' + t.mint;
  const data = holdings ? [units(t.tokens),units(t.priceSol),quoteType(t.priceSource),units(t.valueSol),tradeDollars({usd:t.valueUsd,usdEstimated:false})] :
    [units(t.spentSol),units(t.receivedSol),net(t.realizedSol),net(t.unrealizedSol),net(t.pnlSol)];
  const labels = holdings ? ['Balance','Price · SOL','Price source','Value · SOL','Value · USD'] :
    ['Spent','Received','Realized','Unrealized','Total P&L'];
  const amount = holdings ? t.valueSol : t.pnlSol;
  if (known(amount) && peak > 0) {
    const width = Math.abs(amount)/peak * 100;
    const tone = holdings ? 'balance' : amount < 0 ? 'loss' : 'gain';
    data[holdings ? 3 : 4] += `<i aria-hidden="true" class="wr-compare ${tone}" style="--portion:${width}%"></i>`;
  }
  const extra = holdings ? [fact('Account',t.frozen ? 'Frozen' : 'Token account'),fact('Last trade',when(t.lastTrade))] :
    [fact('Trades',shown(t.trades)),fact('First trade',when(t.firstTrade)),fact('Last trade',when(t.lastTrade)),
      fact('Remaining cost · SOL',units(t.costSol)),fact('Value · SOL',units(t.valueSol)),fact('Net cash · SOL',net(t.netSol))];
  return `<div class="wr-asset-row${expanded===key?' is-open':''}">
    <div class="wr-asset">${tokenLink(t,byMint)}<small title="${t.mint}">${short(t.mint)}</small></div>
    ${data.map((value,i)=>`<span><small>${esc(labels[i])}</small>${value}</span>`).join('')}
    ${openDetails(key,symbol)}</div>
    ${expanded===key ? `<div class="wr-expanded">
      <div class="wr-data">${extra.join('')}</div>
      <div class="wr-code">Mint ${exact('token mint',t.mint)}</div>
      <div class="wr-inline"><button data-wr-filter="${t.mint}">View trades ${icon('arrow',14)}</button>
        <a href="https://dexscreener.com/solana/${t.mint}" target="_blank" rel="noreferrer">DEX Screener ${icon('outward',13)}</a></div>
    </div>` : ''}`;
}

function ledger(assets, profile, byMint) {
  const holdings = section === 'positions';
  const columns = holdings ? ['Token','Balance','Price · SOL','Price source','Value · SOL','Value · USD'] :
    ['Token','Spent','Received','Realized','Unrealized','Total P&L'];
  const data = holdings ? profile?.positions : profile?.pnl;
  const count = holdings ? data?.mints?.length : data?.coins?.length;
  const missing = holdings ? 'No token balances available.' : 'No per-token profit records available.';
  const note = holdings ? 'On-chain token accounts exclude native SOL. Totals cover priced holdings. Balances can be cached for five minutes.' :
    'All-time SOL · Average cost by token. Totals can include tokens outside this list.';
  const peak = Math.max(0,...assets.map(t=>Math.abs((holdings?t.valueSol:t.pnlSol) || 0)));
  return `<div class="wr-context">${note}${peak ? ' Bars compare absolute SOL amounts in these results.' : ''}</div>
    <div class="wr-labels wr-asset-row">${columns.map(c=>'<span>'+esc(c)+'</span>').join('')}<span></span></div>
    ${assets.slice(0,tapeLimit).map(t=>assetRow(t,byMint,holdings,peak)).join('') ||
       empty(pending ? 'Checking public records…' : count && filter ? 'No token matches this search.' : missing)}`;
}

// Each source has an independent coverage window. Never combine overlapping
// records with the public tape or infer a profit from a pair of trade amounts.
export function walletView({ report, following = [], scope = 'all', side = 'all', sort = 'net',
  inspecting = '', history = false, period = history ? 'history' : 'sample', input = '', order = 'new',
  byMint = new Map(), profiles = new Map(), now = Date.now() }) {
  const wallets = new Map((report?.wallets || []).filter(w => valid(w.address)).map(w => [w.address, w]));
  for (const [address, { profile }] of profiles) {
    if(valid(address) && profile?.address===address)wallets.set(address, { ...wallets.get(address), ...profile });
  }
  const profile = wallets.get(inspecting);
  const sample = period === 'sample';
  const recent = period === 'recent';
  const creator = sample && side === 'creator';
  const source = recent ? profile?.recent?.trades : !sample ? profile?.trades : creator ? report?.sales : report?.trades;
  const duration = (creator ? 20 : recent ? 180 : 60) * minute;
  const roster = new Map();
  function add(address, trade) {
    if (!roster.has(address)) roster.set(address, {
      classification:trade?.classification, netSol:trade?.netSol, ...wallets.get(address),
      address, buys:0, sells:0, earlyBuys:0, activeAt:0
    });
    return roster.get(address);
  }
  if (!inspecting && scope === 'following' && !input.trim()) following.filter(valid).forEach(a => add(a));
  const prints = [], records = [];
  for (const t of source || []) {
    if (!valid(t?.address) || !valid(t.mint) || !hasTime(t.time,now) || !['buy','sell'].includes(t.side) ||
        ((sample || recent) && t.time <= now - duration) || recent && t.time < profile.recent.since) continue;
    const classification = wallets.get(t.address)?.classification ?? t.classification;
    if (inspecting) {
      if (t.address !== inspecting) continue;
    } else if (scope === 'following' ? !following.includes(t.address) : scope !== 'all' && scope !== classification) continue;
    if (!matches(t,input.trim(),byMint)) continue;
    records.push(t);
    if (side !== 'all' && !creator && !(side === 'early' ? t.early : t.side === side)) continue;
    const w = add(t.address, t);
    if (t.side === 'buy') w.buys++; else w.sells++;
    if (t.early) w.earlyBuys++;
    w.activeAt = Math.max(w.activeAt, t.time);
    prints.push({ ...t, classification });
  }
  prints.sort((a,b)=>(order === 'large' ? compare(a.sol,b.sol) : 0) ||
    compare(a.time,b.time,order==='old') || compare(a.slot,b.slot,order==='old') || compare(a.index,b.index,order==='old'));
  const ranked = [...roster.values()].sort((a, b) => {
    if (sort === 'activity') return (b.buys + b.sells) - (a.buys + a.sells);
    if (sort === 'early') return b.earlyBuys - a.earlyBuys;
    return compare(a.netSol,b.netSol,sort === 'loss') || b.activeAt - a.activeAt;
  });
  const time = recent ? profile?.recent?.at : !sample ? profile?.historyAt : creator ? report?.salesAsOf : report?.asOf;
  const loaded = Boolean(prints.length || time || (sample && !creator && report?.trackedAsOf));
  const stale = Boolean(time && now-time > (!sample ? 5 : creator ? 4 : 3) * minute);
  return { prints, ranked, records, profile, creator, time, loaded, stale };
}

function flowSummary(stats) {
  const share = stats.count ? stats.buys/stats.count*100 : null;
  return `<div class="wr-flow">
    <div><small>Filtered trades</small><strong>${shown(stats.count)}</strong></div>
    <div><small>Buys / sells</small><strong><span class="up">${shown(stats.buys)}</span> / <span class="negative">${shown(stats.sells)}</span></strong>
    ${share == null ? '' : `<span class="wr-meter"><i style="width:${share}%"></i></span>`}</div>
    ${fact('Spent · SOL',units(stats.spentSol))}${fact('Received · SOL',units(stats.receivedSol))}
    ${fact('Net flow · SOL',net(stats.flowSol))}
  </div>`;
}

function paint() {
  if (!page?.isConnected) return;
  const { report, following, tokens, failed, loading } = props;
  const byMint = new Map(tokens.filter(t => t.chain === 'solana').map(t => [t.address, t]));
  // A scanned token can drop out of the live market list. A recorded symbol
  // remains useful for searching its historical rows, keyed only by mint.
  const inspected = cache.get(inspecting)?.profile;
  for(const rows of [inspected?.recent?.trades,inspected?.trades,report?.trades]) {
    for(const t of rows || []) if(valid(t?.mint) && t.symbol && !byMint.has(t.mint)) {
      byMint.set(t.mint,{chain:'solana',address:t.mint,symbol:t.symbol});
    }
  }
  const now = Date.now(), trades = section === 'trades', holdings = section === 'positions';
  const sample = period === 'sample';
  const { prints, ranked, records, profile, creator, time, loaded, stale } = walletView({
    report, following, scope, side, sort, inspecting, period, profiles:cache, now, byMint, input:filter, order
  });
  const restore = rememberFocus(page);
  const set = (name, text) => {
    const el = page.querySelector('.wr-' + name);
    if (el._markup !== text) { el.innerHTML = text; el._markup = text; }
  };
  page.dataset.panel = panel;
  page.dataset.inspecting = String(Boolean(inspecting));
  page.dataset.section = section;
  set('summary', inspecting ? '' : summary(prints, loaded && (!stale || prints.length > 0)));
  set('selection', profileCard(profile,now));
  set('scopes', tabs([['all', 'All<span class="wr-long"> wallets</span>'], ['winner', 'Winners'], ['net_loser', 'Losers'],
    ['bot', 'Bots'], ['following', icon('star', 14) + ' Following ' + following.length]], 'scope', scope));
  set('switch', tabs([['tape', 'Trade tape'], ['roster', 'Wallets']], 'panel', panel));
  set('sections', inspecting ? tabs([['trades','Trades'],['pnl','Token P&amp;L'],['positions','Holdings']],'section',section) : '');
  const reported = period === 'recent' || (sample ? !creator && report?.reportedTime : profile?.historyReported);
  const feed = sample ? creator ? 'Creator sales' : 'Large trades' : sourceNames[period];
  const waiting = sample ? loading || !report && !failed : pending;
  const stampLabel = time ? feed + (reported ? ' as of ' : ' checked ') + stamp(time) :
    waiting ? 'Checking wallet data…' : feed + ' unavailable';
  const tracked = sample && !creator && report?.trackedAsOf;
  const data = holdings ? profile?.positions : profile?.pnl;
  const delayed = trades ? stale : !data || !hasTime(data.at,now) || now-data.at>(holdings?6:36*60)*minute;
  const clockLabel = trades ? stampLabel : (holdings ? 'Balances' : 'Nightly record') +
    (data ? ' as of ' + when(data.at) : pending ? ' loading…' : ' unavailable');
  set('stamp', (delayed && (trades || data) ? 'Delayed · ' : '') + clockLabel +
    (trades && tracked ? '<small' + (now-tracked > 6*minute ? ' class="warn"' : '') +
      '>Tracked wallets checked ' + stamp(tracked) + '</small>' : ''));
  page.querySelector('.wr-stamp').classList.toggle('warn', delayed || trades && !time && !waiting);
  const warnings = trades && sample ? [...(report?.warnings || [])] : [];
  if (trades && sample && failed) warnings.unshift('Wallet refresh failed. Available records may be delayed.');
  if (trades && period==='recent' && profile?.recent?.partial) warnings.push('Three-hour activity is partial.');
  if (holdings && data?.partial) warnings.push('Some positions are unpriced or omitted.');
  set('alerts', warnings.length ? icon('info', 14) + ' ' + esc(warnings.join(' ')) : '');
  set('sides', !trades ? '' : tabs([['all', 'All'], ['buy', 'Buys'], ['sell', 'Sells'],
    ...(sample ? [['early', 'Early buys'], ['creator', 'Creator sales']] : [])], 'side', side));
  set('periods', inspecting && trades ? tabs(Object.entries(sourceNames),'period',period) : '');
  const title = !inspecting ? 'Trade tape' : holdings ? 'Token balances' : trades ? 'Wallet trades' : 'Profit by token';
  set('tape-title', title);
  set('caption', trades ? creator ? '20 min sample' : sample ? '1h sample' : shown(prints.length) + ' trades' : holdings ? 'On-chain' : 'SOL');
  set('wallet-count', loaded || ranked.length ? fmt(ranked.length) : '');
  const options = trades ? [['new','Newest first'],['old','Oldest first'],['large','Largest SOL']] :
    [['high',holdings?'Highest value':'Highest P&L'],['low',holdings?'Lowest value':'Lowest P&L'],['new','Latest trade'],
      ...(holdings?[]:[['activity','Most trades']])];
  set('sort',options.map(([value,label])=>`<option value="${value}">${esc(label)}</option>`).join(''));
  page.querySelector('.wr-sort').value = order;
  const input = page.querySelector('.wr-filter');
  if (input.value !== filter) input.value = filter;
  input.placeholder = inspecting ? 'Token or mint' : 'Token, mint or wallet';
  page.querySelector('.wr-clear').hidden = !filter;
  const noWallets = scope === 'following' && !following.length ? 'Star a wallet or look up an address to follow it here.' :
    !loaded && waiting ? 'Loading public wallet records…' :
    !loaded || stale ? 'Wallet sample unavailable.' : 'No wallets match this filter in the current sample.';
  set('people', inspecting ? '' : ranked.slice(0, rosterLimit).map(walletRow).join('') || empty(noWallets));
  const more = (kind,limit,count,label) => count > limit ?
    `<button data-wr-more="${kind}">More ${label} · ${limit} of ${count} ${icon('drop',15)}</button>` : '';
  set('more-people', more('roster',rosterLimit,ranked.length,'wallets'));
  if (trades) {
    const stats = inspecting ? analyzeTrades(prints,inspecting,now) : null;
    const all = inspecting && expanded ? analyzeTrades(records,inspecting,now,profile) : null;
    const detail = all?.groups.find(g=>g.trades.some(t=>expanded.startsWith(tradeKey(t)+'|')));
    const label = sample ? 'Partial sample' : period === 'history' ? 'Latest records only' :
      profile?.recent?.since ? 'From ' + when(profile.recent.since) : 'Last 3 hours';
    set('context', label +
      (prints.length ? ' · Latest trade ' + ago(Math.max(...prints.map(t=>t.time)), now) : '') +
      (prints.some(t => t.entryCap != null || t.usd != null && t.usdEstimated !== false) ? ' · ≈ uses the sampled SOL rate' : '') +
      (stats?.missingSol ? ' · Missing SOL amounts' : '') + (inspecting ? ' · Net flow is sales minus buys.' : ''));
    set('statistics', stats && stats.count ? flowSummary(stats) : '');
    set('headings',`<span>Local time</span><span>${inspecting?'Venue':'Wallet'}</span><span>Side</span>
      <span>Token</span><span class="wr-size">Size · SOL</span><span class="wr-cap">Cap at trade</span><span></span>`);
    const message = !loaded && waiting ? 'Waiting for trade records…' : !loaded || stale ?
      'No recent sample available. Try another period or refresh wallet data.' : 'No matching trades in these records.';
    const occurrences = new Map();
    set('prints', prints.slice(0,tapeLimit).map(t=>{
      const key = tradeKey(t), index = occurrences.get(key) || 0;
      occurrences.set(key,index+1);
      return tapeRow(t,byMint,now,detail,key+'|'+index);
    }).join('') || empty(message));
    set('more-prints', more('tape',tapeLimit,prints.length,'trades'));
  } else {
    const assets = walletAssets(profile,{kind:section, order, input:filter, now, byMint});
    set('statistics', holdings && data ? `<div class="wr-flow balances">
      ${fact('Listed tokens',shown(data.count))}${fact('Omitted',shown(data.omitted))}
      ${fact('Priced total · SOL',units(data.totalSol))}${fact('Priced total · USD',known(data.totalUsd)?dollars(data.totalUsd):'—')}</div>` : '');
    set('context','');
    set('headings','');
    set('prints',ledger(assets,profile,byMint));
    set('more-prints',more('tape',tapeLimit,assets.length,'tokens'));
  }
  restore?.();
}

function resetRows() {
  tapeLimit = batch;
  expanded = '';
}

function close() {
  lookupRequest?.abort();
  if (prior) ({ side, order, filter, tapeLimit, expanded } = prior);
  prior = null;
  inspecting = error = '';
  period = 'sample';
  section = 'trades';
  pending = false;
  retryAt = 0;
}

function preferredPeriod(profile, mint = '') {
  const has = t => !mint || t.mint === mint;
  if (profile?.recent?.trades?.some(has)) return 'recent';
  if (profile?.trades?.some(has)) return 'history';
  return 'sample';
}

export async function inspectWallet(address, mint = '') {
  if (!page?.isConnected || !valid(address)) return;
  const saved = prior || { side, order, filter, tapeLimit, expanded, top:window.scrollY };
  close();
  prior = saved;
  resetRows();
  inspecting = query = address;
  filter = valid(mint) ? mint : '';
  side = 'all';
  order = 'new';
  const input = page.querySelector('.wr-lookup input');
  input.value = address;
  input.setCustomValidity('');
  const entry = cache.get(address);
  period = preferredPeriod(entry?.profile, filter);
  pending = !entry || Date.now()-entry.time >= 15_000;
  paint();
  page.querySelector('.wr-selection').scrollIntoView({ block:'nearest' });
  page.querySelector('.wr-address')?.focus({preventScroll:true});
  if (pending) return loadProfile(address, !entry || !!filter, filter);
}

async function loadProfile(address, first = false, mint = '') {
  lookupRequest?.abort();
  pending = true;
  error = '';
  const request = lookupRequest = new AbortController();
  try {
    const profile = await props.lookup(address, { signal: request.signal, details:true });
    if (request.signal.aborted) return;
    if (profile?.address !== address) throw new Error('Wallet mismatch');
    if (first && filter === mint && period === 'sample' && side === 'all') period = preferredPeriod(profile,mint);
    cache.delete(address);
    cache.set(address, { profile, time: Date.now() });
    if (cache.size > 60) cache.delete(cache.keys().next().value);
  } catch {
    if (!request.signal.aborted) error = 'Could not refresh this wallet. Available records may be delayed.';
  } finally {
    if (!request.signal.aborted) {
      retryAt = Date.now() + (error ? 60_000 : 30_000);
      pending = false;
      paint();
    }
  }
}

async function handle(event) {
  const button = event.target.closest('button');
  if (!button || button.closest('.wr-lookup') || button.dataset.do) return;
  const d = button.dataset;
  if (d.wrWallet) {
    if (d.wrWallet === inspecting) return page.querySelector('.wr-address')?.focus();
    return inspectWallet(d.wrWallet);
  }
  if (d.wrCoin) return props.openToken(d.wrCoin);
  if (d.wrCopy || d.wrMint) {
    const value = d.wrCopy || d.wrMint;
    try { await navigator.clipboard.writeText(value); props.toast(d.wrCopy ? 'Wallet address copied' : 'Address copied'); }
    catch { window.prompt('Copy address', value); }
    return;
  }
  if (d.wrFollow) {
    if (!props.following.includes(d.wrFollow) && props.following.length >= 50) {
      return props.toast('Unfollow a wallet to track another. The limit is 50.');
    }
    await props.toggle(d.wrFollow);
  }
  if (d.wrRefresh != null && !busy) {
    busy = button.disabled = true;
    button.classList.add('busy');
    try {
      await Promise.all([period === 'sample' && section === 'trades' && props.refresh(), inspecting && !pending && loadProfile(inspecting)]);
    } catch { props.toast('Wallet data unavailable. Try again later.'); }
    finally { busy = button.disabled = false; button.classList.remove('busy'); }
  }
  const previous = inspecting, top = prior?.top;
  if (d.wrClose != null) {
    if (query === inspecting) page.querySelector('.wr-lookup input').value = query = '';
    close();
  }
  if (d.wrPanel) panel = d.wrPanel;
  if (d.wrScope) {
    close();
    scope = d.wrScope;
    rosterLimit = batch;
    resetRows();
    if (scope === 'following' && !props.following.length) panel = 'roster';
    if (scope === 'net_loser' || scope === 'winner' || scope === 'all') {
      sort = scope === 'net_loser' ? 'loss' : 'net';
      page.querySelector('.wr-roster select').value = sort;
    }
  }
  if (d.wrSide) {
    side = d.wrSide;
    resetRows();
    if (!inspecting) rosterLimit = batch;
  }
  if (d.wrSection) {
    section = d.wrSection;
    order = section === 'trades' ? 'new' : 'high';
    side = 'all';
    resetRows();
  }
  if (d.wrPeriod) {
    period = d.wrPeriod;
    side = 'all';
    resetRows();
  }
  if (d.wrFilter || d.wrClear != null) {
    if (d.wrFilter && section!=='trades') {
      period = preferredPeriod(cache.get(inspecting)?.profile,d.wrFilter);
      section = 'trades';
      order = 'new';
    }
    filter = d.wrFilter || '';
    side = 'all';
    rosterLimit = batch;
    resetRows();
  }
  if (d.wrExpand) expanded = expanded===d.wrExpand ? '' : d.wrExpand;
  if (d.wrMore === 'roster') rosterLimit += batch;
  if (d.wrMore === 'tape') tapeLimit += batch;
  paint();
  if (d.wrScope || d.wrSide || d.wrPeriod || d.wrSection) {
    const selector = d.wrScope ? 'scopes' : d.wrSide ? 'sides' : d.wrPeriod ? 'periods' : 'sections';
    revealTab(page.querySelector('.wr-'+selector+' [aria-pressed=true]'));
  }
  if (d.wrFilter || d.wrClear != null) page.querySelector('.wr-filter').focus({ preventScroll:true });
  if (d.wrClose != null) {
    const row = [...page.querySelectorAll('[data-wr-wallet]')].find(b => b.dataset.wrWallet === previous && b.offsetWidth);
    (row || page.querySelector('.wr-lookup input')).focus({ preventScroll:true });
    if (known(top)) window.scrollTo(0,top);
  }
}

/** The outer shell persists across live scans so text entry and focus survive refreshes. */
export function renderWallets(options) {
  props = options;
  if (inspecting && !pending && !document.hidden && Date.now() >= retryAt &&
      Date.now()-(cache.get(inspecting)?.time || 0) >= 30_000) loadProfile(inspecting);
  if (page?.isConnected) return paint();
  page = document.createElement('div');
  page.className = 'wallet-radar';
  page.innerHTML = `
    <div class="wr-top"><form class="wr-lookup">
      <label for="wr-query" class="wr-field-title">Wallet lookup</label>
      <div class="wr-field">${network('solana')}<input id="wr-query" aria-label="Solana wallet address" spellcheck="false"
        autocomplete="off" autocapitalize="off" placeholder="Public Solana address" required></div>
      <button class="btn primary" type="submit">${icon('search', 16)}Look up</button>
    </form><div role="group" aria-label="Filtered sample" class="wr-summary"></div></div>
    <div class="wr-selection"></div>
    <div class="wr-toolbar"><div class="wr-scopes" role="group" aria-label="Wallet class"></div>
      <button class="btn wr-back" data-wr-close>← Back to wallets</button>
      <div class="wr-tools"><span class="wr-stamp"></span><button class="btn" data-do="walletAlerts">${icon('bell',15)} Alerts</button>
      <button class="square" title="Refresh wallet data"
        aria-label="Refresh wallet data" data-wr-refresh>${icon('refresh',15)}</button></div></div>
    <div class="wr-alerts" role="status"></div>
    <div class="wr-sections" role="group" aria-label="Wallet details"></div>
    <div class="wr-switch"></div>
    <div class="wr-grid">
      <section class="wr-roster">
        <div class="wr-head"><h2>Wallets <span class="wr-wallet-count"></span></h2><select aria-label="Rank wallets">
          <option value="net">Highest net SOL</option><option value="loss">Lowest net SOL</option>
          <option value="activity">Most trades</option><option value="early">Most early buys</option>
        </select></div>
        <div class="wr-labels"><span>Address</span><span>Net cash · SOL</span></div>
        <div class="wr-people"></div><div class="wr-more-people"></div>
      </section>
      <section class="wr-tape">
        <div class="wr-head"><h2><span class="wr-tape-title"></span> <span class="wr-caption"></span></h2>
          <div class="wr-sides" role="group" aria-label="Trade type"></div></div>
        <div class="wr-filters">
          <div class="wr-periods" role="group" aria-label="Trade source"></div>
          <div class="wr-search">${icon('search',15)}
            <input id="wr-filter" class="wr-filter" aria-label="Filter by token, mint or wallet" spellcheck="false" autocapitalize="off" autocomplete="off">
            <button class="wr-clear" data-wr-clear aria-label="Clear search">${icon('close',15)}</button>
          </div>
          <select id="wr-order" class="wr-sort" aria-label="Sort records"></select>
        </div>
        <div class="wr-statistics"></div><div class="wr-context"></div>
        <div class="wr-labels wr-print wr-headings"></div>
        <div class="wr-prints"></div><div class="wr-more-prints"></div>
      </section>
    </div>
    <details class="wr-note"><summary>What the sample includes</summary>
      <p><a href="https://pumpdata.fun" target="_blank" rel="noreferrer">pumpdata.fun ${icon('outward', 13)}</a>
      samples Pump.fun and PumpSwap trades of $1,000 or more, plus smaller trades from tracked wallets.
      Creator sales use a separate 20-minute sample starting at $100. Early buys occurred at an estimated market cap up to $100K.</p>
      <p>Net cash excludes unsold holdings. The nightly record estimates profit using average cost. Transfers may have zero recorded cost.
      At most 100 tokens are listed and up to 400 are priced for totals. Realized results can cover more tokens than unrealized results.</p>
      <p>Public trades, latest wallet records and three-hour activity can overlap. Each view counts its own trades.
      Missing amounts appear as a dash. Wallet classifications can be incomplete and cannot predict future returns.</p>
    </details>`;
  document.getElementById('results').replaceChildren(page);
  const input = page.querySelector('input');
  input.value = query;
  input.oninput = () => { query = input.value; input.setCustomValidity(''); };
  page.querySelector('form').onsubmit = event => {
    event.preventDefault();
    const address = input.value.trim();
    if (!valid(address)) {
      input.setCustomValidity('Enter a public Solana address of 32 to 44 characters.');
      input.reportValidity();
      return;
    }
    inspectWallet(address);
  };
  const select = page.querySelector('select');
  select.value = sort;
  select.onchange = () => { sort = select.value; rosterLimit = batch; paint(); };
  const search = page.querySelector('.wr-filter');
  search.oninput = () => { filter = search.value; rosterLimit = batch; resetRows(); paint(); };
  const sorter = page.querySelector('.wr-sort');
  sorter.onchange = () => { order = sorter.value; resetRows(); paint(); };
  page.onclick = handle;
  paint();
}
