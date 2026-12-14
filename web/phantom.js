import { esc, icon } from './ui.js';

const home = 'https://capflare.justloofy.dev/';
const handoff = home + '#phantom';
export const phantomMobile = 'https://phantom.com/ul/browse/' + encodeURIComponent(handoff) +
  '?ref=' + encodeURIComponent(home);

// Phantom's token pages and CAIP-19 identifiers, as listed on phantom.com/explore.
// https://docs.phantom.com/phantom-deeplinks/other-methods/fungible
const chains = new Map([
  ['solana', ['solana', 'solana:101']], ['ethereum', ['ethereum', 'eip155:1']],
  ['base', ['base', 'eip155:8453']], ['bsc', ['bnb', 'eip155:56']],
  ['polygon', ['polygon', 'eip155:137']], ['hyperevm', ['hyperevm', 'eip155:999']],
  ['robinhood', ['robinhood', 'eip155:4663']], ['arc', ['arc', 'eip155:5042']]
]);
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function solanaAddress(text) {
  if (typeof text !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return false;
  let n = 0n;
  for (const c of text) n = n * 58n + BigInt(alphabet.indexOf(c));
  const zeroBytes = text.match(/^1*/)[0].length;
  return zeroBytes + (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) === 32;
}

const mobile = () => /Android|iPhone|iPod|iPad/i.test(globalThis.navigator?.userAgent || '') ||
  (globalThis.navigator?.platform === 'MacIntel' && globalThis.navigator?.maxTouchPoints > 1);

export function phantomTokenURL(token, useApp = mobile()) {
  const chain = chains.get(token?.chain);
  if (!chain || typeof token.address !== 'string') return '';
  const solana = token.chain === 'solana';
  if (solana ? !solanaAddress(token.address) : !/^0x[0-9a-f]{40}$/i.test(token.address)) return '';
  const address = solana ? token.address : token.address.toLowerCase();
  return useApp
    ? 'https://phantom.com/ul/v1/fungible?token=' + encodeURIComponent(chain[1] + '/address:' + address)
    : 'https://phantom.com/tokens/' + chain[0] + '/' + address;
}

export function phantomTokenLink(token) {
  const href = phantomTokenURL(token);
  return href ? `<a class="btn full ph-token" href="${esc(href)}" target="_blank" rel="noopener noreferrer">Open in Phantom ${icon('outward', 16)}</a>` : '';
}

// A connection shares a public address with this page only. Sending it to the
// activity provider requires a separate, explicit follow or inspect action.
// https://docs.phantom.com/solana/establishing-a-connection
export function phantomSession(onChange = () => {}) {
  let wallet = null;
  let address = '';
  let pending = false;
  let message = '';
  function clear() {
    wallet?.removeListener?.('accountChanged', switched);
    wallet?.removeListener?.('disconnect', clear);
    wallet = null;
    address = '';
    message = '';
    onChange();
  }
  function switched(key) {
    const text = key?.toString();
    if (!solanaAddress(text)) return clear();
    address = text;
    message = '';
    onChange();
  }
  async function connect(provider = globalThis.phantom?.solana) {
    if (pending || wallet) return;
    if (!provider?.isPhantom || typeof provider.connect !== 'function') {
      message = 'Phantom was not detected. Install the extension and reload this page.';
      onChange();
      return;
    }
    pending = true;
    message = '';
    onChange();
    try {
      const result = await provider.connect();
      const text = result?.publicKey?.toString();
      if (!solanaAddress(text)) throw new Error('Invalid Solana address');
      wallet = provider;
      address = text;
      wallet.on?.('accountChanged', switched);
      wallet.on?.('disconnect', clear);
    } catch (error) {
      clear();
      message = error?.code === 4001 ? 'Connection canceled.' : 'Could not connect to Phantom. Try again.';
    } finally {
      pending = false;
      onChange();
    }
  }
  async function disconnect() {
    if (!wallet || pending) return;
    pending = true;
    onChange();
    try {
      await wallet.disconnect();
      if (wallet) clear();
    } catch {
      message = 'Disconnect in Phantom under Connected Apps.';
    } finally {
      pending = false;
      onChange();
    }
  }
  return { connect, disconnect, get state() { return { address, pending, message }; } };
}

const mark = `<svg class="ph-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="m4 7 12-4a1 1 0 0 1 1.3 1v3M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z"/>
  <path d="M21 11h-4a2.5 2.5 0 0 0 0 5h4M17.5 13.5h.1"/></svg>`;

let panel, options, busy = false, feedback = '', previousHTML = '';
const session = phantomSession(() => { feedback = ''; paint(); });
const button = (id, label, primary = false) =>
  `<button class="btn${primary ? ' ph-main' : ''}" type="button" data-ph="${id}" ${busy || session.state.pending ? 'disabled' : ''}>${label}</button>`;

function paint() {
  if (!panel) return;
  const { address, pending, message } = session.state;
  const { following = [], isDesktop } = options;
  const saved = following.includes(address);
  const injected = globalThis.phantom?.solana?.isPhantom;
  let note = 'Share only your public Solana address. Capflare never requests signatures.';
  let actions;
  let addressLine = '';
  if (address) {
    note = saved ? 'Following this address on this device. Disconnecting keeps your follows.' :
      'Viewing or following activity shares this public address with pumpdata.fun.';
    addressLine = `<div class="ph-key"><code>${esc(address)}</code><button type="button" data-ph="copy"
      aria-label="Copy wallet address">${icon('copy', 14)}</button></div>`;
    actions = button('disconnect', 'Disconnect') +
      (options.inspect ? button('inspect', 'View activity') : '') +
      button('follow', saved ? 'Unfollow' : 'Follow wallet', true);
  } else if (isDesktop) {
    note = 'Connect in your browser, or paste your public Solana address below to track it on this device.';
    actions = `<a class="btn ph-main" href="${handoff}" target="_blank" rel="noopener noreferrer">Connect in browser ${icon('outward', 15)}</a>`;
  } else if (mobile() && !injected) {
    note = 'Open Capflare in Phantom’s mobile browser to share your public Solana address.';
    actions = `<a class="btn ph-main" href="${phantomMobile}" rel="noreferrer">Open in Phantom ${icon('outward', 15)}</a>`;
  } else {
    actions = (!injected ? '<a class="ph-get" target="_blank" rel="noopener noreferrer" href="https://phantom.com/download">Get Phantom</a>' : '') +
      button('connect', pending ? 'Waiting for Phantom…' : 'Connect Phantom', true);
  }
  const focus = panel.contains(document.activeElement) && document.activeElement?.dataset?.ph;
  const html = `<div class="ph-card">${mark}<div class="ph-text">
    <div class="ph-title">Phantom <span>${address ? 'Connected · Solana' : 'Read only'}</span></div>
    ${addressLine}<p>${note}</p><div class="ph-feedback" role="status">${esc(feedback || message)}</div>
    </div><div class="ph-actions">${actions}</div></div>`;
  if (previousHTML !== html) {
    previousHTML = html;
    panel.innerHTML = html;
    if (focus) panel.querySelector('[data-ph="' + focus + '"]')?.focus({ preventScroll: true });
  }
}

async function action(event) {
  const id = event.target.closest('[data-ph]')?.dataset.ph;
  if (!id || busy || session.state.pending) return;
  if (id === 'connect') return session.connect();
  if (id === 'disconnect') return session.disconnect();
  const { address } = session.state;
  if (!address) return;
  feedback = '';
  busy = true;
  paint();
  try {
    if (id === 'follow') {
      const following = options.following || [];
      if (!following.includes(address) && following.length >= 50) {
        feedback = 'Unfollow a wallet first. You can track up to 50.';
      } else await options.follow(address);
    } else if (id === 'inspect') await options.inspect(address);
    else if (id === 'copy') {
      await navigator.clipboard.writeText(address);
      feedback = 'Address copied.';
    }
  } catch {
    feedback = id === 'copy' ? 'Select the address to copy it manually.' : 'Unable to update wallet activity. Try again.';
  } finally {
    busy = false;
    paint();
  }
}

export function renderPhantom(container, props) {
  options = props;
  if (!panel) {
    panel = document.createElement('section');
    panel.setAttribute('aria-label', 'Phantom wallet');
    panel.onclick = action;
  }
  if (!container.contains(panel)) container.replaceChildren(panel);
  paint();
}
