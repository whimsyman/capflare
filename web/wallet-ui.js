import { avatar, dateTime, esc, fmt, icon, money, network, short } from './ui.js';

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
const clock = t => new Date(t).toLocaleTimeString([], { hourCycle: 'h23' });
const age = secs => secs == null ? '—' : secs < 60 ? fmt(secs) + 's' :
  secs < 3600 ? fmt(secs / 60) + 'm' : fmt(secs / 3600) + 'h';
const cache = new Map();
let page, props, lookupRequest, inspecting = '', pending = false, error = '', busy = false;
let scope = 'all', side = 'all', sort = 'net', panel = 'tape', profileTrades = false;
let rosterLimit = 12, tapeLimit = 16, query = '';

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
  const share = (buys + sells) ? Math.round(100 * buys / (buys + sells)) : null;
  return `<div><small>Active wallets</small><strong>${loaded ? fmt(new Set(trades.map(t => t.address)).size) : '—'}</strong></div>
    <div title="Observed buys at an estimated market cap of $100K or less"><small>Early buys</small>
      <strong>${loaded ? fmt(trades.filter(t => t.early).length) : '—'}</strong></div>
    <div class="wr-share"><small>Buy volume · 1h</small>
      <strong>${share == null ? '—' : share + '%'}${share == null ? '' :
        `<span class="wr-meter" title="${units(buys)} SOL buys · ${units(sells)} SOL sells"><i style="width:${share}%"></i></span>`}</strong></div>`;
}

function walletRow(w) {
  const n = w.buys + w.sells;
  return `<div class="wr-person ${inspecting === w.address ? 'selected' : ''}">
    <button data-wr-wallet="${w.address}" title="View ${w.address}">
      ${fingerprint(w.address)}
      <span>${short(w.address)}<small class="${color(w.classification)}">${label(w.classification)}</small></span>
      <span>${net(w.netSol)}<small>${n === 1 ? '1 trade' : fmt(n) + ' trades'}</small></span>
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

function tapeRow(t, byMint) {
  const buy = t.side === 'buy';
  return `<div class="wr-print">
    <time title="${dateTime(t.time)}">${clock(t.time)}</time>
    <button data-wr-wallet="${t.address}" title="View ${t.address}">${short(t.address)}
      <small class="${t.creator ? 'warn' : color(t.classification)}">${t.creator ? 'Creator' : label(t.classification)}</small>
    </button>
    <div class="wr-action"><span class="wr-side ${buy ? 'up' : 'negative'}">${buy ? 'Buy' : 'Sell'}</span>
      <small>${clock(t.time).slice(0,5)}</small></div>
    <div class="wr-asset">${tokenLink(t, byMint)}<small>${t.entryCap == null ? '' : money(t.entryCap) + ' cap'}</small></div>
    <span class="wr-size">${units(t.sol)}<small>${t.usd != null ? money(t.usd) : 'SOL'}</small></span>
    <span class="wr-cap ${t.early ? 'early' : ''}">${money(t.entryCap)}</span>
  </div>`;
}

function profileCard(profile, byMint) {
  if (!inspecting) return '';
  const values = profile && [
    ['Net SOL', net(profile.netSol)], ['Spent · SOL', units(profile.spentSol)],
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
    ${profile?.trades?.length ? `<button class="wr-text" data-wr-history aria-expanded="${profileTrades}">
      ${profileTrades ? 'Hide' : 'Show'} latest recorded trades ${icon('drop', 15)}</button>
      ${profileTrades ? `<div class="wr-history">${profile.trades.filter(t => valid(t.mint)).slice(0, 12).map(t =>
        `<div><time>${dateTime(t.time)}</time><span class="${t.side === 'buy' ? 'up' : 'negative'}">${t.side === 'buy' ? 'Buy' : 'Sell'}</span>
          ${tokenLink(t, byMint)}<span>${units(t.sol)} SOL</span></div>`).join('')}</div>` : ''}` : ''}
    <small>Lifetime net SOL excludes unsold holdings.${profile?.recordAt ? ' Data as of ' + dateTime(profile.recordAt) + '.' : ''}</small>
  </article>`;
}

function empty(text) {
  return `<div class="wr-empty">${icon('radar', 26)}<span>${text}</span></div>`;
}

function paint() {
  if (!page?.isConnected) return;
  const { report, following, tokens } = props;
  const byMint = new Map(tokens.filter(t => t.chain === 'solana').map(t => [t.address, t]));
  const wallets = new Map((report?.wallets || []).filter(w => valid(w.address)).map(w => [w.address, w]));
  for (const address of following) {
    if (valid(address) && !wallets.has(address)) wallets.set(address, { address, buys: 0, sells: 0, earlyBuys: 0 });
  }
  for (const [address, { profile }] of cache) {
    if (wallets.has(address)) wallets.set(address, { ...wallets.get(address), ...profile });
  }
  const pass = row => scope === 'all' || (scope === 'following' ? following.includes(row.address)
    : (wallets.get(row.address)?.classification ?? row.classification) === scope);
  const ranked = [...wallets.values()].filter(pass).sort((a, b) => {
    if (sort === 'activity') return (b.buys + b.sells) - (a.buys + a.sells);
    if (sort === 'early') return b.earlyBuys - a.earlyBuys;
    return Number(a.netSol == null) - Number(b.netSol == null) ||
      (sort === 'loss' ? -1 : 1) * (b.netSol - a.netSol) || b.activeAt - a.activeAt;
  });
  const trades = report?.trades || [];
  const prints = (side === 'creator' ? report?.sales || [] : trades).filter(t =>
    valid(t.address) && valid(t.mint) && (inspecting ? t.address === inspecting : pass(t)) &&
    (side === 'all' || side === 'creator' || (side === 'early' ? t.early : t.side === side)));
  const profile = cache.get(inspecting)?.profile || wallets.get(inspecting);
  const selected = page.contains(document.activeElement) ? document.activeElement : null;
  const attr = selected?.getAttributeNames().find(k => k.startsWith('data-wr-'));
  const set = (name, text) => {
    const el = page.querySelector('.wr-' + name);
    if (el._markup !== text) { el.innerHTML = text; el._markup = text; }
  };
  page.dataset.panel = panel;
  set('summary', summary(trades, Boolean(report?.asOf || trades.length)));
  set('selection', profileCard(profile, byMint));
  set('scopes', tabs([['all', 'All<span class="wr-long"> wallets</span>'], ['winner', 'Winners'], ['net_loser', 'Losers'],
    ['bot', 'Bots'], ['following', icon('star', 14) + ' Following ' + following.length]], 'scope', scope));
  set('switch', tabs([['tape', 'Trade tape'], ['roster', 'Wallets']], 'panel', panel));
  set('stamp', report?.asOf ? 'Sampled ' + clock(report.asOf) : 'Waiting for a sample');
  set('alerts', report?.warnings?.length ? icon('info', 14) + ' ' + esc(report.warnings.join(' ')) : '');
  set('sides', tabs([['all', 'All'], ['buy', 'Buys'], ['sell', 'Sells'], ['early', 'Early buys'],
    ['creator', 'Creator sales']], 'side', side));
  set('caption', inspecting ? `<button data-wr-close title="Show all wallets">${short(inspecting)} ${icon('close', 14)}</button>`
    : side === 'creator' ? '20 min' : '1h');
  const noWallets = scope === 'following' ? 'Star a wallet or look up an address to follow it here.' :
    !report ? 'Loading public wallet records…' : 'No wallets match this filter in the current sample.';
  set('people', ranked.slice(0, rosterLimit).map(walletRow).join('') || empty(noWallets));
  set('prints', prints.slice(0, tapeLimit).map(t => tapeRow({ ...t,
    classification: wallets.get(t.address)?.classification ?? t.classification }, byMint)).join('') ||
    empty(!report ? 'Waiting for the first trade sample…' : 'No matching trades in this sample.'));
  set('more-people', ranked.length > rosterLimit ? '<button data-wr-more="roster">More wallets ' + icon('drop', 15) + '</button>' : '');
  set('more-prints', prints.length > tapeLimit ? '<button data-wr-more="tape">More trades ' + icon('drop', 15) + '</button>' : '');
  if (attr && !selected.isConnected) {
    const ref = selected.getAttribute(attr);
    [...page.querySelectorAll('[' + attr + ']')].find(el => el.getAttribute(attr) === ref)?.focus({ preventScroll: true });
  }
}

function close() {
  lookupRequest?.abort();
  inspecting = error = '';
  pending = profileTrades = false;
}

export async function inspectWallet(address) {
  if (!page?.isConnected || !valid(address)) return;
  close();
  inspecting = address;
  query = address;
  const input = page.querySelector('.wr-lookup input');
  input.value = address;
  input.setCustomValidity('');
  if (Date.now() - (cache.get(address)?.time || 0) > 5 * 60_000) pending = true;
  paint();
  page.querySelector('.wr-selection').scrollIntoView({ block:'nearest' });
  if (!pending) return;
  const request = lookupRequest = new AbortController();
  try {
    const profile = await props.lookup(address, { signal: request.signal });
    if (request.signal.aborted) return;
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
  if (d.wrWallet) return inspectWallet(d.wrWallet);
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
    try { await props.refresh(); } catch { props.toast('Wallet data unavailable. Try again later.'); }
    finally { busy = button.disabled = false; button.classList.remove('busy'); }
  }
  if (d.wrHistory != null) profileTrades = !profileTrades;
  if (d.wrClose != null) close();
  if (d.wrPanel) panel = d.wrPanel;
  if (d.wrScope) {
    close();
    scope = d.wrScope;
    tapeLimit = 16;
    rosterLimit = 12;
    if (scope === 'following' && !props.following.length) panel = 'roster';
    if (scope === 'net_loser' || scope === 'winner' || scope === 'all') {
      sort = scope === 'net_loser' ? 'loss' : 'net';
      page.querySelector('select').value = sort;
    }
  }
  if (d.wrSide) { side = d.wrSide; tapeLimit = 16; }
  if (d.wrMore === 'roster') rosterLimit += 12;
  if (d.wrMore === 'tape') tapeLimit += 16;
  paint();
}

/** The outer shell persists across live scans so text entry and focus survive refreshes. */
export function renderWallets(options) {
  props = options;
  if (page?.isConnected) return paint();
  page = document.createElement('div');
  page.className = 'wallet-radar';
  page.innerHTML = `
    <div class="wr-top"><form class="wr-lookup">
      <label>${network('solana')}<input aria-label="Solana wallet address" spellcheck="false"
        autocomplete="off" autocapitalize="off" placeholder="Paste a public Solana wallet address" required></label>
      <button class="btn primary" type="submit">${icon('search', 16)}Look up</button>
    </form><div class="wr-summary"></div></div>
    <div class="wr-selection"></div>
    <div class="wr-toolbar"><div class="wr-scopes" role="group" aria-label="Wallet class"></div>
      <div class="wr-tools"><span class="wr-stamp"></span><button class="square" title="Refresh wallet data"
        aria-label="Refresh wallet data" data-wr-refresh>${icon('refresh',15)}</button></div></div>
    <div class="wr-switch"></div>
    <div class="wr-grid">
      <section class="wr-roster">
        <div class="wr-head"><h2>Wallets</h2><select aria-label="Rank wallets">
          <option value="net">Highest net SOL</option><option value="loss">Lowest net SOL</option>
          <option value="activity">Most trades</option><option value="early">Most early buys</option>
        </select></div>
        <div class="wr-labels"><span>Address</span><span>Lifetime net SOL</span></div>
        <div class="wr-people"></div><div class="wr-more-people"></div>
      </section>
      <section class="wr-tape">
        <div class="wr-head"><h2>Trade tape <span class="wr-caption"></span></h2>
          <div class="wr-sides" role="group" aria-label="Trade type"></div></div>
        <div class="wr-labels wr-print"><span>Time</span><span>Wallet</span><span>Side</span>
          <span>Token</span><span class="wr-size">Size · SOL</span><span class="wr-cap">Cap at trade</span></div>
        <div class="wr-prints"></div><div class="wr-more-prints"></div>
      </section>
    </div>
    <div class="wr-alerts"></div>
    <p class="wr-note"><a href="https://pumpdata.fun" target="_blank" rel="noreferrer">pumpdata.fun ${icon('outward', 13)}</a>
      samples Pump.fun and PumpSwap trades of $1,000 or more, plus smaller trades from tracked wallets.
      Creator sales show a separate 20-minute sample from $100. Early buys occurred at an estimated cap up to $100K.
      Historical net SOL excludes unsold inventory. Wallet classifications can be incomplete and cannot predict future returns.</p>`;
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
  select.onchange = () => { sort = select.value; rosterLimit = 12; paint(); };
  page.onclick = handle;
  paint();
}
