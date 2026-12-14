import { avatar, esc, fmt, icon, money, network, short } from './ui.js';
import { rememberFocus, revealTab } from './view.js';

const classes = {
  winner: 'Winner', net_loser: 'Net loser', bot: 'Bot', supply_seller: 'Supply seller',
  new: 'New wallet', none: 'No history', unknown: 'Unclassified'
};
const valid = address => typeof address === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
const net = n => n == null ? '—' : '<span class="' + (n > 0 ? 'up' : n < 0 ? 'negative' : '') +
  '">' + (n > 0 ? '+' : '') + fmt(n, 2) + '</span>';
const units = n => n == null ? '—' : (n > 0 && n < .001 ? '&lt;0.001' : fmt(n, 3));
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
let scope = 'all', side = 'all', sort = 'net', panel = 'tape', profileTrades = false;
const batch = 8;
let rosterLimit = batch, tapeLimit = batch, query = '', priorSide = 'all';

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

function tokenLink(t, byMint) {
  const token = byMint.get(t.mint);
  const symbol = token?.symbol || t.symbol || t.mint.slice(0, 6);
  const contents = (token ? avatar(token) : network('solana')) + '<b dir="auto">' + esc(symbol) + '</b>';
  return token ? `<button class="wr-token" data-wr-coin="${esc(token.id)}" title="View ${esc(symbol)}">${contents}</button>` :
    `<a class="wr-token" href="https://dexscreener.com/solana/${t.mint}" target="_blank" rel="noreferrer"
       title="Open ${esc(symbol)} on DEX Screener">${contents}${icon('outward', 13)}</a>`;
}

function tapeRow(t, byMint, now) {
  const buy = t.side === 'buy';
  const cap = t.entryCap == null ? '—' : '≈' + money(t.entryCap);
  const rate = t.solUsd ? 'Estimated using ' + dollars(t.solUsd) + ' per SOL' +
    (t.solUsdAt ? ' at ' + stamp(t.solUsdAt) : '') : 'Estimated from the sample';
  const timestamp = `<time datetime="${new Date(t.time).toISOString()}" title="${stamp(t.time)}">${clock(t.time)}
    <small>${ago(t.time, now)}</small></time>`;
  return `<div class="wr-print">
    ${timestamp}
    <button data-wr-wallet="${t.address}" title="View ${t.address}"><span class="wr-key">${short(t.address)}</span>
      <small class="${t.creator ? 'warn' : color(t.classification)}">${t.creator ? 'Creator' : label(t.classification)}</small>
    </button>
    <div class="wr-action"><span class="wr-side ${buy ? 'up' : 'negative'}">${buy ? 'Buy' : 'Sell'}</span>
      <small title="${stamp(t.time)}">${now-t.time >= 24*60*minute ? day(t.time) : clock(t.time).slice(0,5)}</small></div>
    <div class="wr-asset">${tokenLink(t, byMint)}<small>${t.entryCap == null ? '' : cap + ' cap'}</small></div>
    <span class="wr-size">${units(t.sol)}<small title="${t.usd == null ? 'No USD amount' : t.usdEstimated === false ? 'USD amount from pumpdata.fun' : rate}">${tradeDollars(t)}</small></span>
    <span class="wr-cap ${t.early ? 'early' : ''}" title="${t.entryCap == null ? 'No historical cap' : rate}">${cap}</span>
  </div>`;
}

function profileCard(profile) {
  if (!inspecting) return '';
  const values = profile && [
    ['Lifetime net SOL', net(profile.netSol)], ['Spent · SOL', units(profile.spentSol)],
    ['Received · SOL', units(profile.receivedSol)], ['Tokens', profile.coins == null ? '—' : fmt(profile.coins)],
    ['Median hold', age(profile.medianHoldSec)], ['Trades per day', profile.tradesPerDay == null ? '—' : fmt(profile.tradesPerDay)]
  ];
  return `<article class="wr-profile">
    <div class="wr-phead">
      ${fingerprint(inspecting)}
      <button class="wr-address" title="Copy address" data-wr-copy="${inspecting}">
        <span>${short(inspecting)}</span>${icon('copy', 15)}</button>
      <span class="${color(profile?.classification)}">${label(profile?.classification)}</span>
      ${follow(inspecting, true)}
      <button class="square" aria-label="Close wallet" data-wr-close>${icon('close')}</button>
    </div>
    ${values ? `<div class="wr-facts">${values.map(([title, value]) =>
      '<div><small>' + title + '</small><strong>' + value + '</strong></div>').join('')}</div>` : ''}
    <div class="wr-explain" role="status">${pending ? 'Checking wallet history…' :
      error ? esc(error) : esc(profile?.why || 'No classification available for this address.')}</div>
    <small>Lifetime net SOL excludes unsold holdings.${profile?.recordAt ?
      (profile.recordReported ? ' Profile as of ' : ' Profile checked ') + stamp(profile.recordAt) + '.' : ''}</small>
    ${profile?.trades?.length ? `<button class="wr-text" data-wr-history aria-pressed="${profileTrades}">
      ${profileTrades ? 'Back to the sample' : 'View wallet history (' + fmt(profile.trades.length) + ')'} ${icon('right', 15)}</button>` : ''}
  </article>`;
}

function empty(text) {
  return `<div class="wr-empty">${icon('radar', 26)}<span>${text}</span></div>`;
}

// Derive both panels and the summary from the same window and filters. Profiles
// describe lifetime activity and never contribute trades to a sampled window.
export function walletView({ report, following = [], scope = 'all', side = 'all', sort = 'net',
  inspecting = '', history = false, profiles = new Map(), now = Date.now() }) {
  const wallets = new Map((report?.wallets || []).filter(w => valid(w.address)).map(w => [w.address, w]));
  for (const [address, { profile }] of profiles) wallets.set(address, { ...wallets.get(address), ...profile });
  const profile = wallets.get(inspecting);
  const creator = !history && side === 'creator';
  const source = history ? profile?.trades : creator ? report?.sales : report?.trades;
  const duration = (creator ? 20 : 60) * minute;
  const roster = new Map();
  function add(address, trade) {
    if (!roster.has(address)) roster.set(address, {
      classification:trade?.classification, netSol:trade?.netSol, ...wallets.get(address),
      address, buys:0, sells:0, earlyBuys:0, activeAt:0
    });
    return roster.get(address);
  }
  if (!inspecting && scope === 'following') following.filter(valid).forEach(a => add(a));
  const prints = [];
  for (const t of source || []) {
    if (!valid(t.address) || !valid(t.mint) || !(t.time > 0 && t.time <= now) ||
        (!history && t.time <= now - duration)) continue;
    const classification = wallets.get(t.address)?.classification ?? t.classification;
    if (inspecting) {
      if (t.address !== inspecting) continue;
    } else if (scope === 'following' ? !following.includes(t.address) : scope !== 'all' && scope !== classification) continue;
    if (side !== 'all' && !creator && !(side === 'early' ? t.early : t.side === side)) continue;
    const w = add(t.address, t);
    if (t.side === 'buy') w.buys++; else w.sells++;
    if (t.early) w.earlyBuys++;
    w.activeAt = Math.max(w.activeAt, t.time);
    prints.push({ ...t, classification });
  }
  const ranked = [...roster.values()].sort((a, b) => {
    if (sort === 'activity') return (b.buys + b.sells) - (a.buys + a.sells);
    if (sort === 'early') return b.earlyBuys - a.earlyBuys;
    return Number(a.netSol == null) - Number(b.netSol == null) ||
      (sort === 'loss' ? -1 : 1) * (b.netSol - a.netSol) || b.activeAt - a.activeAt;
  });
  const time = history ? profile?.historyAt : creator ? report?.salesAsOf : report?.asOf;
  const loaded = Boolean(prints.length || time || (!history && !creator && report?.trackedAsOf));
  const stale = Boolean(time && now-time > (history ? 5 : creator ? 4 : 3) * minute);
  return { prints, ranked, profile, creator, time, loaded, stale };
}

function paint() {
  if (!page?.isConnected) return;
  const { report, following, tokens, failed, loading } = props;
  const byMint = new Map(tokens.filter(t => t.chain === 'solana').map(t => [t.address, t]));
  const now = Date.now();
  const { prints, ranked, profile, creator, time, loaded, stale } = walletView({
    report, following, scope, side, sort, inspecting, history:profileTrades, profiles:cache, now
  });
  const restore = rememberFocus(page);
  const set = (name, text) => {
    const el = page.querySelector('.wr-' + name);
    if (el._markup !== text) { el.innerHTML = text; el._markup = text; }
  };
  page.dataset.panel = panel;
  page.dataset.inspecting = String(Boolean(inspecting));
  set('summary', summary(prints, loaded && (!stale || prints.length > 0)));
  set('selection', profileCard(profile));
  set('scopes', tabs([['all', 'All<span class="wr-long"> wallets</span>'], ['winner', 'Winners'], ['net_loser', 'Losers'],
    ['bot', 'Bots'], ['following', icon('star', 14) + ' Following ' + following.length]], 'scope', scope));
  set('switch', tabs([['tape', 'Trade tape'], ['roster', 'Wallets']], 'panel', panel));
  const reported = profileTrades ? profile?.historyReported : !creator && report?.reportedTime;
  const feed = profileTrades ? 'History' : creator ? 'Creator sales' : 'Large trades';
  const waiting = profileTrades ? pending : loading || !report && !failed;
  const stampLabel = time ? feed + (reported ? ' as of ' : ' checked ') + stamp(time) :
    waiting ? 'Checking wallet data…' : feed + ' unavailable';
  const tracked = !profileTrades && !creator && report?.trackedAsOf;
  set('stamp', (stale ? 'Delayed · ' : '') + stampLabel +
    (tracked ? '<small' + (now-tracked > 6*minute ? ' class="warn"' : '') +
      '>Tracked wallets checked ' + stamp(tracked) + '</small>' : ''));
  page.querySelector('.wr-stamp').classList.toggle('warn', stale || !time && !waiting);
  const warnings = profileTrades ? [] : [...(report?.warnings || [])];
  if (!profileTrades && failed) warnings.unshift('Wallet refresh failed. Available records may be delayed.');
  set('alerts', warnings.length ? icon('info', 14) + ' ' + esc(warnings.join(' ')) : '');
  set('sides', tabs([['all', 'All'], ['buy', 'Buys'], ['sell', 'Sells'],
    ...(profileTrades ? [] : [['early', 'Early buys'], ['creator', 'Creator sales']])], 'side', side));
  set('tape-title', profileTrades ? 'Wallet history' : 'Trade tape');
  set('caption', profileTrades ? 'Latest records' : creator ? '20 min sample' : '1h sample');
  set('wallet-count', loaded || ranked.length ? fmt(ranked.length) : '');
  set('context', (profileTrades ? 'Wallet records' : 'Partial sample') +
    (prints.length ? ' · Latest trade ' + ago(prints[0].time, now) : '') +
    (prints.some(t => t.entryCap != null || t.usd != null && t.usdEstimated !== false)
      ? ' · ≈ uses the sampled SOL rate' : ''));
  const noWallets = scope === 'following' ? 'Star a wallet or look up an address to follow it here.' :
    !loaded && waiting ? 'Loading public wallet records…' :
    !loaded || stale ? 'Wallet sample unavailable.' : 'No wallets match this filter in the current sample.';
  set('people', ranked.slice(0, rosterLimit).map(walletRow).join('') || empty(noWallets));
  const message = profileTrades ? 'No matching wallet records.' :
    !loaded && waiting ? 'Waiting for the first trade sample…' :
    !loaded || stale ? 'No recent sample available. Try refreshing wallet data.' : 'No matching trades in this sample.';
  set('prints', prints.slice(0, tapeLimit).map(t => tapeRow(t, byMint, now)).join('') || empty(message));
  set('more-people', ranked.length > rosterLimit ? '<button data-wr-more="roster">More wallets · ' + rosterLimit + ' of ' + ranked.length + ' ' + icon('drop', 15) + '</button>' : '');
  set('more-prints', prints.length > tapeLimit ? '<button data-wr-more="tape">More trades · ' + tapeLimit + ' of ' + prints.length + ' ' + icon('drop', 15) + '</button>' : '');
  restore?.();
}

function close() {
  lookupRequest?.abort();
  if (inspecting) side = priorSide;
  inspecting = error = '';
  pending = profileTrades = false;
}

export async function inspectWallet(address) {
  if (!page?.isConnected || !valid(address)) return;
  close();
  priorSide = side;
  tapeLimit = batch;
  inspecting = address;
  query = address;
  const input = page.querySelector('.wr-lookup input');
  input.value = address;
  input.setCustomValidity('');
  if (Date.now() - (cache.get(address)?.time || 0) > 5 * 60_000) pending = true;
  paint();
  page.querySelector('.wr-selection').scrollIntoView({ block:'nearest' });
  page.querySelector('.wr-address')?.focus({preventScroll:true});
  if (!pending) return;
  return loadProfile(address);
}

async function loadProfile(address) {
  lookupRequest?.abort();
  pending = true;
  error = '';
  const request = lookupRequest = new AbortController();
  try {
    const profile = await props.lookup(address, { signal: request.signal });
    if (request.signal.aborted) return;
    if (!profile.trades?.length && profileTrades) {
      profileTrades = false;
      side = priorSide;
    }
    cache.set(address, { profile, time: Date.now() });
    if (cache.size > 60) cache.delete(cache.keys().next().value);
  } catch {
    if (!request.signal.aborted) error = 'Current history unavailable. You can still follow this public address.';
  } finally {
    if (!request.signal.aborted) { pending = false; paint(); }
  }
}

async function handle(event) {
  const button = event.target.closest('button');
  if (!button) return;
  const d = button.dataset;
  if (d.wrWallet) {
    if (d.wrWallet === inspecting) return page.querySelector('.wr-address')?.focus();
    return inspectWallet(d.wrWallet);
  }
  if (d.wrCoin) return props.openToken(d.wrCoin);
  if (d.wrCopy) {
    try { await navigator.clipboard.writeText(d.wrCopy); props.toast('Wallet address copied'); }
    catch { window.prompt('Copy wallet address', d.wrCopy); }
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
      await Promise.all([!profileTrades && props.refresh(), inspecting && !pending && loadProfile(inspecting)]);
    } catch { props.toast('Wallet data unavailable. Try again later.'); }
    finally { busy = button.disabled = false; button.classList.remove('busy'); }
  }
  const previous = inspecting;
  if (d.wrHistory != null) {
    profileTrades = !profileTrades;
    side = profileTrades ? 'all' : priorSide;
    tapeLimit = batch;
  }
  if (d.wrClose != null) {
    if (query === inspecting) page.querySelector('.wr-lookup input').value = query = '';
    close();
  }
  if (d.wrPanel) panel = d.wrPanel;
  if (d.wrScope) {
    close();
    scope = d.wrScope;
    tapeLimit = rosterLimit = batch;
    if (scope === 'following' && !props.following.length) panel = 'roster';
    if (scope === 'net_loser' || scope === 'winner' || scope === 'all') {
      sort = scope === 'net_loser' ? 'loss' : 'net';
      page.querySelector('select').value = sort;
    }
  }
  if (d.wrSide) {
    side = d.wrSide;
    tapeLimit = batch;
    if (!inspecting) rosterLimit = batch;
  }
  if (d.wrMore === 'roster') rosterLimit += batch;
  if (d.wrMore === 'tape') tapeLimit += batch;
  paint();
  if (d.wrScope || d.wrSide) revealTab(page.querySelector(d.wrScope ?
    '.wr-scopes [aria-pressed=true]' : '.wr-sides [aria-pressed=true]'));
  if (d.wrClose != null) {
    const row = [...page.querySelectorAll('[data-wr-wallet]')].find(b => b.dataset.wrWallet === previous && b.offsetWidth);
    (row || page.querySelector('.wr-lookup input')).focus({ preventScroll:true });
  }
}

/** The outer shell persists across live scans so text entry and focus survive refreshes. */
export function renderWallets(options) {
  props = options;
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
      <div class="wr-tools"><span class="wr-stamp"></span><button class="square" title="Refresh wallet data"
        aria-label="Refresh wallet data" data-wr-refresh>${icon('refresh',15)}</button></div></div>
    <div class="wr-alerts" role="status"></div>
    <div class="wr-switch"></div>
    <div class="wr-grid">
      <section class="wr-roster">
        <div class="wr-head"><h2>Wallets <span class="wr-wallet-count"></span></h2><select aria-label="Rank wallets">
          <option value="net">Highest net SOL</option><option value="loss">Lowest net SOL</option>
          <option value="activity">Most trades</option><option value="early">Most early buys</option>
        </select></div>
        <div class="wr-labels"><span>Address</span><span>Lifetime net SOL</span></div>
        <div class="wr-people"></div><div class="wr-more-people"></div>
      </section>
      <section class="wr-tape">
        <div class="wr-head"><h2><span class="wr-tape-title"></span> <span class="wr-caption"></span></h2>
          <div class="wr-sides" role="group" aria-label="Trade type"></div></div>
        <div class="wr-context"></div>
        <div class="wr-labels wr-print"><span>Local time</span><span>Wallet</span><span>Side</span>
          <span>Token</span><span class="wr-size">Size · SOL</span><span class="wr-cap">Cap at trade</span></div>
        <div class="wr-prints"></div><div class="wr-more-prints"></div>
      </section>
    </div>
    <details class="wr-note"><summary>What the sample includes</summary>
      <p><a href="https://pumpdata.fun" target="_blank" rel="noreferrer">pumpdata.fun ${icon('outward', 13)}</a>
      samples Pump.fun and PumpSwap trades of $1,000 or more, plus smaller trades from tracked wallets.
      Creator sales use a separate 20-minute sample starting at $100. Early buys occurred at an estimated market cap up to $100K.</p>
      <p>Lifetime net SOL excludes unsold holdings. Wallet classifications can be incomplete and cannot predict future returns.</p>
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
  page.onclick = handle;
  paint();
}
