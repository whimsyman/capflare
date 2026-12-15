import { isFreshQuote, comparison } from './freshness.js';
import { quoteTime } from './signals.js';
import { chainName, dateTime, esc, icon, price, short } from './ui.js';

const KEY = 'levels';
const validId = id => typeof id === 'string' && /^[a-z0-9-]{1,32}:[\w-]{12,128}$/.test(id);
const positive = value => Number.isFinite(value) && value > 0;
const fresh = (q, now) => validId(q?.id) && isFreshQuote(q, now, 90_000) && !comparison(q,now)?.conflict;
const key = r => [r.id, r.direction, r.target].join('|');
const active = r => validId(r?.id) && positive(r.target) && ['above', 'below'].includes(r.direction)
  && typeof r.symbol === 'string' && Number.isSafeInteger(r.createdAt);
const detailedPrice = value => '$' + value.toLocaleString('en-US', { maximumSignificantDigits: 12 });

function restore(data) {
  const pending = Array.isArray(data?.pending) ? data.pending.filter(active) : [];
  const history = Array.isArray(data?.history) ? data.history.filter(r => active(r) &&
    positive(r.price) && Number.isSafeInteger(r.time)).slice(0, 30) : [];
  return { pending: [...new Map(pending.map(r => [key(r), r])).values()], history, native: data?.native === true };
}

// Never infer crossings from old saved quotes, a different pool, or a gap
// while the device was asleep. The first good observation starts a new baseline.
export function crossedLevel(rule, before, after, now) {
  if (!fresh(after, now) || !before || before.id !== rule.id || after.id !== rule.id ||
      !positive(before.price) || !Number.isSafeInteger(before.observedAt) ||
      after.observedAt <= before.observedAt || after.observedAt - before.observedAt > 120_000 ||
      before.pairAddress !== after.pairAddress || before.source !== after.source) return false;
  const from = quoteTime(before), to = quoteTime(after);
  if (!Number.isSafeInteger(from) || to <= Math.max(rule.createdAt, from) || to - from > 120_000) return false;
  return rule.direction === 'above' ? before.price < rule.target && after.price >= rule.target :
    before.price > rule.target && after.price <= rule.target;
}

export function createLevels({ show, close, toast, openToken, get, store, onTrigger }) {
  let state = restore(get(KEY, null));
  const quotes = new Map();
  const save = () => store(KEY, state);
  const dom = typeof document !== 'undefined' ? document : null;
  const dialog = () => dom?.querySelector('#dialog.levels[open]');
  const canNotify = () => typeof Notification !== 'undefined' && Notification.permission === 'granted';

  function watchlist() {
    return [...new Set(state.pending.map(r => r.id))].map(id => {
      const [chain, address] = id.split(':');
      return { id, chain, address };
    });
  }

  function add(id, direction, target, now = Date.now()) {
    const q = quotes.get(id);
    if (!fresh(q, now)) throw new Error('Wait for a fresh quote before setting an alert.');
    if (!positive(target)) throw new Error('Enter a positive price in USD.');
    if (direction === 'above' ? target <= q.price : direction !== 'below' || target >= q.price) {
      throw new Error('Choose a price ' + direction + ' the current quote.');
    }
    const rule = { id, symbol: String(q.symbol || q.address || id).slice(0, 32), direction, target, createdAt: now };
    if (state.pending.some(r => key(r) === key(rule))) throw new Error('That price alert is already active.');
    state.pending.unshift(rule);
    save();
    return rule;
  }

  function announce(records) {
    if (onTrigger) return onTrigger(records,state.native);
    const r = records[0];
    const text = r.symbol + ' reached ' + price(r.price) + ' · ' + r.direction + ' ' +
      detailedPrice(r.target) + (records.length > 1 ? ' · +' + (records.length - 1) + ' more' : '');
    toast(text);
    if (state.native && canNotify()) {
      try {
        const n = new Notification('Capflare · Price alert', { body: text, icon: './icon.svg' });
        n.onclick = () => { window.focus(); open('all'); n.close(); };
      } catch { /* The in-app history is available even if native notices fail. */ }
    }
  }

  function observe(tokens, now = Date.now()) {
    const next = new Map();
    for (const t of tokens) {
      const previous=next.get(t.id) ?? quotes.get(t.id);
      if(comparison(t,now)?.conflict && t.observedAt>=(previous?.observedAt??0)){
        // The previous good quote must not remain selectable as current.
        next.delete(t.id);
        quotes.delete(t.id);
        continue;
      }
      if (fresh(t, now) && t.observedAt > (previous?.observedAt ?? 0) &&
          (!previous || quoteTime(t) > quoteTime(previous))) {
        next.set(t.id, t);
      }
    }
    const records = [];
    state.pending = state.pending.filter(r => {
      const q = next.get(r.id);
      if (!crossedLevel(r, quotes.get(r.id), q, now)) return true;
      records.push({ ...r, price: q.price, time: q.observedAt });
      return false;
    });
    for (const [id, t] of next) quotes.set(id, t);
    for (const [id, t] of quotes) if (now - t.observedAt > 120_000) quotes.delete(id);
    if (records.length) {
      state.history = [...records, ...state.history].slice(0, 30);
      save();
      announce(records);
    }
    if (dialog()) update(now);
    return records;
  }

  const tokenName = q => {
    const [chain, address] = q.id.split(':');
    return esc(q.symbol) + ' · ' + esc(chainName(chain)) + ' · ' + short(address);
  };
  function list(rows, triggered) {
    return rows.map(r => `<div class="lv-row">
      <button data-lv-token="${r.id}" title="${esc(r.id)}">
        <b>${tokenName(r)}</b><small>${triggered ? dateTime(r.time) : 'One time'}</small>
      </button>
      <span class="lv-target">${r.direction === 'above' ? 'Above' : 'Below'} ${detailedPrice(r.target)}
        <small>${triggered ? 'Observed ' + price(r.price) : 'Active'}</small></span>
      ${triggered ? '' : `<button class="square" data-lv-remove="${key(r)}" aria-label="Remove ${esc(r.symbol)} price alert" title="Remove alert">${icon('close', 16)}</button>`}
    </div>`).join('');
  }

  function update(now) {
    const root = dialog();
    if (!root) return;
    const select = root.querySelector('#lv-token');
    const id = select.value;
    // Keep the current form intact if the dialog was opened during a scan.
    const known = new Set([...select.options].map(option => option.value));
    for (const quote of quotes.values()) {
      if (!known.has(quote.id)) {
        const [chain, address] = quote.id.split(':');
        select.add(new Option(quote.symbol + ' · ' + chainName(chain) + ' · ' + short(address), quote.id));
      }
    }
    const q = quotes.get(id);
    const ready = fresh(q, now);
    root.querySelector('#lv-quote').textContent = ready ? 'Latest ' + detailedPrice(q.price) :
      id ? 'Waiting for a fresh quote' : 'Select a token to set a price alert';
    root.querySelector('#lv-submit').disabled = !ready;
    const levels = ready ? [['Support', q.setup?.support], ['Range high', q.setup?.breakout],
      ['−10%', Number((q.price * .9).toPrecision(12))], ['+10%', Number((q.price * 1.1).toPrecision(12))]] : [];
    root.querySelector('#lv-fills').innerHTML = levels.filter(([, value]) => positive(value) && value !== q.price)
      .map(([name, value]) => `<button type="button" data-lv-fill="${value}" title="${detailedPrice(value)}">${name}</button>`).join('');
    const lists = root.querySelector('#lv-lists');
    const markup = `<h3>Active alerts · ${state.pending.length}</h3>
      ${list(state.pending, false) || '<p>No active alerts on this device.</p>'}
      ${state.history.length ? '<h3>Recently triggered</h3>' + list(state.history, true) : ''}`;
    if (lists._markup !== markup) { lists.innerHTML = markup; lists._markup = markup; }
  }

  function open(id = 'all') {
    const options = [...quotes.values()].sort((a, b) => String(a.symbol).localeCompare(String(b.symbol)));
    if (id !== 'all' && validId(id) && !quotes.has(id)) options.unshift({ id, symbol: 'Unavailable' });
    show('levels', 'Price alerts', `
      <form id="lv-form">
        <label>Token<select id="lv-token" required>
          <option value="">Select a token</option>
          ${options.map(t => `<option value="${t.id}" ${t.id === id ? 'selected' : ''}>${tokenName(t)}</option>`).join('')}
        </select></label>
        <div id="lv-quote"></div>
        <div class="lv-inputs">
          <label>Notify me<select id="lv-direction"><option value="above">At or above</option><option value="below">At or below</option></select></label>
          <label>Price in USD<input id="lv-price" type="number" step="any" min="0" inputmode="decimal" placeholder="0.00" required></label>
        </div>
        <div id="lv-fills"></div>
        <div id="lv-error" role="alert"></div>
        <button class="btn primary full" id="lv-submit" type="submit">${icon('bell', 16)} Set one-time alert</button>
      </form>
      ${typeof Notification !== 'undefined' ? `<label class="check"><input type="checkbox" id="lv-native"
        ${state.native && canNotify() ? 'checked' : ''}>System notifications for price alerts</label>` : ''}
      <p class="fine">Keep this browser tab visible or use the desktop app. Alerts use sampled USD prices and can miss moves between scans or during outages.</p>
      <div id="lv-lists"></div>`);
    const root = dialog();
    if (!root) return;
    const asset = root.querySelector('#lv-token'), input = root.querySelector('#lv-price');
    const direction = root.querySelector('#lv-direction'), error = root.querySelector('#lv-error');
    asset.onchange = () => { input.value = ''; update(Date.now()); };
    const form = root.querySelector('#lv-form');
    form.oninput = () => { error.textContent = ''; };
    form.onsubmit = event => {
      event.preventDefault();
      try { add(asset.value, direction.value, input.valueAsNumber); }
      catch (e) { error.textContent = e.message; return; }
      input.value = '';
      error.textContent = '';
      update(Date.now());
      toast('Price alert saved');
    };
    const native = root.querySelector('#lv-native');
    if (native) native.onchange = async () => {
      if (native.checked && !canNotify()) {
        native.disabled = true;
        try { await Notification.requestPermission(); } catch { /* unavailable */ }
        native.disabled = false;
        if (!canNotify()) {
          native.checked = false;
          error.textContent = 'System notifications unavailable. In-app alerts still work.';
        }
      }
      state.native = native.checked && canNotify();
      save();
    };
    update(Date.now());
    (asset.value ? input : asset).focus({ preventScroll: true });
  }

  dom?.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const d = button.dataset;
    if (d.levels) return open(d.levels);
    const root = dialog();
    if (!root) return;
    if (d.lvRemove) {
      state.pending = state.pending.filter(r => key(r) !== d.lvRemove);
      save();
      update(Date.now());
    } else if (d.lvToken) {
      if (quotes.has(d.lvToken)) openToken(d.lvToken);
      else open(d.lvToken);
    } else if (d.lvFill) {
      const q = quotes.get(root.querySelector('#lv-token').value);
      if (!q) return;
      root.querySelector('#lv-direction').value = Number(d.lvFill) > q.price ? 'above' : 'below';
      const input = root.querySelector('#lv-price');
      input.value = d.lvFill;
      input.focus();
      root.querySelector('#lv-error').textContent = '';
    }
  });
  if (typeof window !== 'undefined') window.addEventListener('storage', event => {
    if (event.key === 'capflare.' + KEY) { state = restore(get(KEY, null)); update(Date.now()); }
  });
  return { watchlist, observe, open, add, count: () => state.pending.length,
    native: () => state.native, setNative(enabled){state.native=enabled;save();} };
}
