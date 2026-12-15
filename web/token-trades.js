import {solanaAddress} from './listings.js';
import {dateTime, esc, fmt, icon, short} from './ui.js';

const minute = 60_000;
const preview = 5;
const positive = n => Number.isFinite(n) && n > 0;
const clock = new Intl.DateTimeFormat([], {hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'});
const dollars = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD'});
const list = rows => Array.isArray(rows) ? rows : [];

function overlaps(t, sale) {
  if (t.side !== 'sell' || t.address !== sale.address) return false;
  if (t.index != null && sale.index != null && t.index !== sale.index) return false;
  if (t.pool && sale.pool && t.pool !== sale.pool) return false;
  if (positive(t.sol) && positive(sale.sol) && t.sol !== sale.sol) return false;
  if (positive(t.slot) && positive(sale.slot)) return t.slot === sale.slot;
  return t.time === sale.time;
}

// The creator stream overlaps the large and tracked trade sample. Pair each
// creator sale with at most one tape row. Equal-sized fills can share a slot.
function sample(mint, report, now) {
  const recent = (row, minutes) => row?.mint === mint && (!row.chain || row.chain === 'solana') &&
    positive(row.time) && row.time <= now && row.time > now - minutes * minute && solanaAddress(row.address);
  const rows = list(report?.trades).filter(t => recent(t, 60) && ['buy', 'sell'].includes(t.side));
  const original = rows.length, paired = new Set();
  for (const sale of list(report?.sales)) {
    if (!recent(sale, 20) || sale.side !== 'sell') continue;
    const index = rows.findIndex((t, i) => i < original && !paired.has(i) && overlaps(t, sale));
    if (index === -1) rows.push({...sale, creator:true});
    else {
      const row = rows[index];
      paired.add(index);
      rows[index] = {...row, creator:true, sol:row.sol ?? sale.sol,
        usd:row.usd ?? sale.usd, usdEstimated:row.usd == null ? sale.usdEstimated : row.usdEstimated};
    }
  }
  return rows.sort((a, b) => b.time - a.time || (b.slot ?? 0) - (a.slot ?? 0));
}

function tradeRow(t) {
  const buy = t.side === 'buy';
  const sol = !positive(t.sol) ? '—' : (t.sol < .0001 ? '&lt;0.0001' : fmt(t.sol, 4)) + ' SOL';
  const usd = positive(t.usd) ? (t.usdEstimated === false ? '' : '≈') +
    (t.usd < .01 ? '&lt;$0.01' : dollars.format(t.usd)) : '—';
  const tag = t.creator ? 'Creator' : t.followed ? 'Following' : '';
  return `<tr>
    <td><time datetime="${new Date(t.time).toISOString()}" title="${esc(dateTime(t.time))}">${esc(clock.format(t.time))}</time></td>
    <td><span class="tt-side ${buy ? 'up' : 'negative'}">${buy ? 'Buy' : 'Sell'}</span></td>
    <td><button type="button" data-inspect-wallet="${t.address}" aria-label="View wallet ${t.address}" title="${t.address}">
      ${short(t.address)} ${icon('right', 13)}</button>${tag ? `<small class="tt-tag">${tag}</small>` : ''}</td>
    <td class="tt-venue" dir="auto">${esc(t.venue || '—')}</td>
    <td class="tt-amount">${sol}</td><td class="tt-usd">${usd}</td>
  </tr>`;
}

function coverage(report, now) {
  const feeds = [
    [report?.asOf, report?.reportedTime ? 'Large trades as of' : 'Large trades checked', 3],
    [report?.trackedAsOf, 'Tracked wallets checked', 6],
    [report?.salesAsOf, 'Creator sales checked', 4]
  ];
  const stamps = feeds.filter(([at]) => positive(at) && at <= now).map(([at, label, age]) =>
    `<span${now - at > age * minute ? ' class="warn"' : ''}>${label} ${esc(clock.format(at))}${now - at > age * minute ? ' · delayed' : ''}</span>`);
  return `<div class="tt-source">pumpdata.fun · 1h sample of $1K+ and tracked trades · 20m of creator sales
    ${stamps.length ? `<div>${stamps.join('')}</div>` : '<div>Feed times unavailable</div>'}</div>`;
}

export function tokenTape(t, report, {side = 'all', expanded = false} = {}, now = Date.now()) {
  if (t?.chain !== 'solana' || !solanaAddress(t.address) || (t.id && t.id !== 'solana:' + t.address)) return '';
  const rows = sample(t.address, report, now);
  if (!['buy', 'sell'].includes(side)) side = 'all';
  const filtered = rows.filter(row => side === 'all' || row.side === side);
  const wallets = new Set(filtered.map(row => row.address)).size;
  const buys = rows.filter(row => row.side === 'buy').length;
  const filters = [['all', 'All', rows.length], ['buy', 'Buys', buys], ['sell', 'Sells', rows.length - buys]];
  const controls = filters.map(([id, label, count]) =>
    `<button type="button" data-trade-side="${id}" aria-pressed="${id === side}">${label} <span>${count}</span></button>`).join('');
  const shown = expanded ? filtered : filtered.slice(0, preview);
  const empty = rows.length ? 'No ' + (side === 'buy' ? 'buys' : 'sells') + ' in this sample.' :
    report ? 'No trades for this mint in the latest sample.' : 'Waiting for wallet trade data.';
  return `<section class="token-tape" aria-label="Recent wallet trades">
    <div class="tt-head">
      <h3>${icon('wallet', 17)} Wallet trades ${wallets ? `<small>${wallets} wallet${wallets === 1 ? '' : 's'}</small>` : ''}</h3>
      ${rows.length ? `<div class="tt-filters" role="group" aria-label="Trade side">${controls}</div>` : ''}
    </div>
    ${shown.length ? `<div class="tt-scroll"><table aria-label="Sampled trades for this Solana mint">
      <thead><tr><th>Local time</th><th>Side</th><th>Wallet</th><th class="tt-venue">Venue</th>
        <th class="tt-amount">Size</th><th class="tt-usd">USD</th></tr></thead>
      <tbody>${shown.map(tradeRow).join('')}</tbody></table></div>
      ${filtered.length > preview ? `<button type="button" class="tt-more" data-do="expandTape" aria-expanded="${Boolean(expanded)}">
        ${expanded ? 'Show fewer' : 'Show all ' + filtered.length + ' trades'} ${icon('drop', 15)}</button>` : ''}` :
      `<div class="tt-empty">${empty} <a href="#wallets">View wallets ${icon('arrow', 14)}</a></div>`}
    ${coverage(report, now)}
    ${shown.some(row => positive(row.usd) && row.usdEstimated !== false) ?
      '<div class="tt-estimate">≈ USD uses the sampled SOL rate.</div>' : ''}
  </section>`;
}
