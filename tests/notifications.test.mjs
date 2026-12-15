import test from 'node:test';
import assert from 'node:assert/strict';
import {createMoveTracker, createTradePoll, notifySystem, notificationText,
  inboxHTML, tradeKey, deliverNotification} from '../web/notifications.js';

const start = Date.UTC(2026, 11, 15, 12), second = 1000, minute = 60 * second;
const address = 'A'.repeat(44), wallet = 'B'.repeat(44), other = 'C'.repeat(44);
const token = {id:'solana:' + address, address, chain:'solana', symbol:'ABC'};
const settings = {moves:true, moveSide:'both', movePct:5, trades:true, tradeSide:'both', minSol:.5};
const trade = (seconds, patch = {}) => ({
  address:wallet, mint:address, time:start + seconds * second, slot:12345, index:2,
  side:'buy', sol:.5, solRaw:'500000000', tokensRaw:'700000', pool:other, ...patch
});
const pocket = (seconds, patch = {}) => ({
  kind:'trade', time:start + seconds * second, id:token.id, wallet, side:'buy', sol:.5, symbol:'ABC', ...patch
});

function harness(read) {
  let now = start;
  const calls = [], received = [];
  const poller = createTradePoll((addresses, since, signal) => {
    calls.push({addresses, since, signal});
    return read(calls.length, since);
  }, events => received.push(...events), () => now);
  const check = (seconds, options = {}, following = [wallet]) => {
    now = start + seconds * second;
    return poller.poll({...settings, ...options}, following, [token]);
  };
  return {...poller, check, calls, received};
}

test('trade alerts start after opt-in, require exact wallet and mint, and apply minimum and side filters', async () => {
  const h = harness(() => [
    trade(-1), trade(0), trade(21), trade(1, {address:other}), trade(1, {mint:'bad'}),
    trade(1, {side:'sell'}), trade(1, {side:'other'}), trade(1, {sol:.49}),
    trade(1, {sol:Infinity}), trade(1, {sol:NaN}), trade(1, {time:NaN}),
    trade(2), trade(9, {mint:other, index:3})
  ]);
  await h.check(1, {trades:false});
  await h.check(2, {}, []);
  await h.check(3, {}, ['malformed']);
  assert.equal(h.calls.length, 0);
  await h.check(20, {tradeSide:'buy'}, [wallet, wallet, 'invalid']);
  assert.deepEqual(h.calls[0].addresses, [wallet]);
  assert.equal(h.calls[0].since, start);
  assert.deepEqual(h.received.map(e => [e.time, e.id, e.wallet, e.side, e.sol]), [
    [start + 9000, 'solana:' + other, wallet, 'buy', .5],
    [start + 2000, token.id, wallet, 'buy', .5]
  ]);
  assert.equal(h.received[1].symbol, 'ABC');
  assert.notEqual(h.received[0].symbol, 'ABC');
  assert.equal(h.received[1].kind, 'trade');
});

test('overlapping pages deduplicate alerts but keep separate instruction and transaction identities', async () => {
  const a = trade(8, {signature:'a'.repeat(88)});
  const b = {...a, index:3};
  const c = {...a, signature:'b'.repeat(88)};
  const h = harness(() => [a, {...a}, b, c]);
  await h.check(10);
  await h.check(29);
  assert.equal(h.calls.length, 1);
  await h.check(30);
  assert.equal(h.calls.length, 2);
  assert.notEqual(tradeKey(a), tradeKey(b));
  assert.notEqual(tradeKey(a), tradeKey(c));
  assert.equal(new Set(h.received.map(e => e.key)).size, 3);
  assert.equal(h.received.length, 3);
});

test('partial trade pages retain an overlap and recover delayed rows without repeating the first page', async () => {
  const h = harness(n => n === 1 ?
    Object.assign([trade(50)], {partial:true, nextSince:start + 60 * second}) :
    [trade(50), trade(70)]);
  await h.check(100);
  assert.equal(h.status.partial, true);
  assert.equal(h.status.failed, false);
  await h.check(120);
  assert.equal(h.calls[1].since, start + 15 * second);
  assert.deepEqual(h.received.map(e => e.time), [start + 50 * second, start + 70 * second]);
  assert.equal(h.status.partial, false);
  assert.equal(h.status.checked, start + 120 * second);
});

test('a delayed but complete response only advances to the provider’s observation time', async () => {
  const h = harness((n, since) => {
    const asOf = start + (n === 1 ? 30 : 120) * second;
    const rows = [trade(20), trade(35), trade(110)].filter(t => t.time >= since && t.time <= asOf);
    return Object.assign(rows, {partial:false, asOf});
  });
  await h.check(100);
  assert.equal(h.received.length, 1);
  assert.equal(h.status.partial, true);
  await h.check(120);
  assert.ok(h.calls[1].since <= start + 30 * second);
  assert.deepEqual(h.received.map(e => (e.time - start) / second), [20, 110, 35]);
  assert.equal(h.status.failed, false);
  assert.equal(h.status.partial, false);
});

test('provider backoff delays retries, then recovers within the two-minute replay limit', async () => {
  const h = harness(n => {
    if (n === 1) throw Object.assign(new Error('retry later'), {wait:90 * second});
    return [trade(1), trade(144), trade(145)];
  });
  await h.check(55);
  assert.equal(h.status.failed, true);
  assert.equal(h.status.checked, 0);
  await h.check(144);
  assert.equal(h.calls.length, 1);
  await h.check(145);
  assert.equal(h.calls[1].since, start + 25 * second);
  assert.deepEqual(h.received.map(e => e.time), [start + 145 * second, start + 144 * second]);
  assert.equal(h.status.failed, false);
  assert.equal(h.status.checked, start + 145 * second);
});

test('a reset cancels an in-flight request and ignores its result on resume', async () => {
  let finish;
  const h = harness(n => n === 1 ? new Promise(resolve => {finish = resolve;}) :
    [trade(29), trade(30), trade(35)]);
  const pending = h.check(5);
  await h.check(30);
  assert.equal(h.calls.length, 1);
  h.reset();
  assert.equal(h.calls[0].signal.aborted, true);
  finish([trade(4)]);
  await pending;
  assert.equal(h.received.length, 0);
  assert.equal(h.status.checked, 0);
  assert.equal(h.status.failed, false);
  await h.check(55);
  assert.equal(h.calls[1].since, start + 30 * second);
  assert.equal(h.received.length, 1);
  assert.equal(h.received[0].time, start + 35 * second);
});

function monitor() {
  const moves = createMoveTracker();
  return (seconds, price = 100, patch = {}, config = {}, watches = [token]) => {
    const at = start + seconds * second;
    return moves([{...token, source:'DEX Screener', pairAddress:'pool', price,
      observedAt:at, priceAt:at, change:{m5:1000}, ...patch}], watches, {...settings, ...config}, at);
  };
}
function warmed() {
  const check = monitor();
  for (let m = 0; m < 5; m++) assert.deepEqual(check(60 * m), []);
  return check;
}

test('moves use sampled prices near five minutes and ignore provider rolling percentages and duplicate ticks', () => {
  const check = warmed();
  assert.deepEqual(check(269, 105), []);
  const [trigger] = check(270, 105);
  assert.deepEqual(trigger, {kind:'move', id:token.id, symbol:'ABC', time:start + 270 * second,
    price:105, change:5, seconds:270, side:'up'});
  assert.deepEqual(check(270, 75), []);
  assert.deepEqual(check(300, 106), []);
  assert.deepEqual(warmed()(300, 104.999), []);
  assert.equal(warmed()(300, 95, {}, {moveSide:'down'})[0].side, 'down');
  assert.deepEqual(warmed()(300, 95, {}, {moveSide:'up'}), []);
});

test('the move cooldown is per direction and requires another crossing', () => {
  const check = warmed();
  assert.equal(check(300, 105)[0].side, 'up');
  assert.deepEqual(check(360, 110), []);
  assert.deepEqual(check(420, 100), []);
  assert.deepEqual(check(480, 108), []);
  assert.equal(check(540, 93)[0].side, 'down');
  for (let m = 10; m < 20; m++) assert.deepEqual(check(m * 60), []);
  assert.equal(check(1200, 105)[0].side, 'up');
});

test('stale and mismatched marks cannot cross or connect separate observation windows', () => {
  const at = start + 5 * minute;
  for (const patch of [
    {address:other}, {chain:'base'}, {id:'solana:' + other}, {pairAddress:null}, {price:NaN},
    {observedAt:at + 1}, {priceAt:at + 1}, {priceAt:at - 90_001},
    {observedAt:at - 90_001}, {priceAt:at - minute},
    {source:'Jupiter', jupiter:{updatedAt:at - 91_000}}
  ]) assert.deepEqual(warmed()(300, 115, patch), []);
  for (const patch of [
    {pairAddress:'other'}, {source:'GeckoTerminal'},
    {reference:{source:'Jupiter', at, price:100}}
  ]) {
    const check = warmed();
    assert.deepEqual(check(300, 115, patch), []);
    assert.deepEqual(check(360, 115), []);
  }
  const paused = warmed();
  assert.deepEqual(paused(300, 115, {}, {moves:false}), []);
  assert.deepEqual(paused(360, 115), []);
  const removed = warmed();
  assert.deepEqual(removed(300, 115, {}, {}, []), []);
  assert.deepEqual(removed(360, 115), []);
  const gap = monitor();
  gap(0); gap(60);
  assert.deepEqual(gap(300, 115), []);
});

test('system notifications never ask for permission or throw on unsupported browsers', () => {
  let prompts = 0, constructed = 0;
  class Blocked {
    static requestPermission() { prompts++; }
    constructor() { constructed++; throw new Error('unsupported'); }
  }
  for (const permission of ['denied', 'default', undefined]) {
    Blocked.permission = permission;
    assert.equal(notifySystem('title', 'body', 'tag', () => {}, Blocked), false);
  }
  assert.equal(prompts, 0);
  assert.equal(constructed, 0);
  assert.equal(notifySystem('title', 'body', 'tag', () => {}, null), false);
  Blocked.permission = 'granted';
  assert.equal(notifySystem('title', 'body', 'tag', () => {}, Blocked), false);
  assert.equal(constructed, 1);
});

test('granted notifications open the requested market only on click, in browser and desktop', t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'window', saved);
    else delete globalThis.window;
  });
  for (const desktop of [false, true]) {
    const actions = [];
    let current;
    globalThis.window = {
      focus:() => actions.push('focus'),
      capflareDesktop:desktop ? {showNotificationTarget:() => actions.push('restore')} : undefined
    };
    class Allowed {
      static permission = 'granted';
      constructor(title, options) { current = this; this.title = title; this.options = options; }
      close() { actions.push('close'); }
    }
    assert.equal(notifySystem('Wallet', 'Trade found', 'trade-1', () => actions.push('open'), Allowed), true);
    assert.match(current.title, /Capflare.*Wallet/);
    assert.equal(current.options.body, 'Trade found');
    assert.equal(current.options.tag, 'trade-1');
    assert.deepEqual(actions, []);
    current.onclick();
    assert.deepEqual(actions, desktop ? ['close', 'restore', 'focus', 'open'] : ['close', 'focus', 'open']);
  }
});

test('inbox escapes ticker markup, strips control characters and retains exact wallet and chart actions', () => {
  const e = pocket(10, {symbol:'AB\n\u202eC<img src=x>"&'});
  const html = inboxHTML([e]);
  assert.match(html, /ABC&lt;img src=x&gt;&quot;&amp;/);
  assert.doesNotMatch(html, /<img|\u202e/);
  assert.ok(html.includes('data-inspect-wallet="' + wallet + '"'));
  assert.ok(html.includes('data-mint="' + address + '"'));
  assert.ok(html.includes('data-trade-token="' + token.id + '"'));
  assert.match(html, /Wallet trade/);
  assert.match(notificationText(e), /bought.*0\.5 SOL/);
  assert.match(notificationText({...e, side:'sell'}), /sold/);
  assert.equal(notificationText({...e, id:'unknown'}), '');
});

test('malformed persisted alerts are skipped without hiding valid alerts', () => {
  const invalid = [null, ...[
    {time:-1}, {time:Number.MAX_SAFE_INTEGER}, {wallet:'" onclick="bad'}, {id:'"><script>'},
    {id:'ethereum:0x' + 'a'.repeat(40)},
    {sol:null}, {sol:Infinity}, {side:'withdraw'}, {kind:'constructor'},
    {kind:'target', direction:'above', target:1}, {kind:'move', change:10, price:3, seconds:null}
  ].map(patch => pocket(1, patch))];
  assert.match(inboxHTML(invalid), /No notifications/);
  const html = inboxHTML([...invalid, pocket(2)]);
  assert.doesNotMatch(html, /<script>|onclick|undefined|NaN|Invalid Date/);
  assert.equal(html.match(/class="nt-entry"/g).length, 1);
});

test('legacy stage entries, price targets and move notifications stay readable within the inbox limit', () => {
  const base = {time:start, symbol:'ABC', id:token.id};
  const signal = {...base, stage:'Breakout', score:80};
  const target = {...base, kind:'target', price:.02, target:.015, direction:'above'};
  const move = {...base, kind:'move', change:-5, seconds:305, price:2};
  const html = inboxHTML([signal, target, move]);
  assert.match(html, /Market signal.*Breakout.*80\/100/s);
  assert.match(html, /Price target.*reached.*above/s);
  assert.match(notificationText({...target, target:.00000123456789}), /above \$0\.00000123456789/);
  assert.match(html, /Watchlist.*-5%.*5m 5s/s);
  assert.doesNotMatch(html, /data-inspect-wallet/);
  const long = inboxHTML(Array.from({length:60}, (_, i) => pocket(i)));
  assert.equal(long.match(/class="nt-entry"/g).length, 50);
});

test('mobile system banners require opt-in, HTTPS and the correct worker', async () => {
  let attempts = 0, banner;
  class MobileNotice {
    static permission = 'denied';
    constructor() { throw TypeError('Service worker required'); }
  }
  const scriptURL = new URL('../web/notification-worker.js',import.meta.url).href;
  const registration = {active:{scriptURL}, showNotification(title,options){banner={title,...options};}};
  const workers = {register:async url=>{assert.equal(url,scriptURL);attempts++;},ready:Promise.resolve(registration)};
  const host = {Notification:MobileNotice,location:{protocol:'https:'},navigator:{serviceWorker:workers}};
  const send = () => deliverNotification('Move','ABC gained 5%','move',()=>{},host);
  assert.equal(await send(),false);
  MobileNotice.permission='granted';
  host.location.protocol='http:';
  assert.equal(await send(),false);
  assert.equal(attempts,0);
  host.location.protocol='https:';
  assert.equal(await send(),true);
  assert.equal(attempts,1);
  assert.deepEqual(banner,{title:'Capflare · Move',body:'ABC gained 5%',tag:'move',icon:'./icon.svg'});
  registration.active.scriptURL='unknown';
  assert.equal(await send(),false);
  workers.register=async()=>{throw Error('Disabled');};
  assert.equal(await send(),false);
});

test('mobile notification clicks focus activity without placing a public wallet in the URL',async t=>{
  let callback, tabs=[], opened, focused=false, message;
  const old=Object.getOwnPropertyDescriptor(globalThis,'self');
  t.after(()=>{if(old)Object.defineProperty(globalThis,'self',old);else delete globalThis.self;});
  globalThis.self={location:{href:'https://example.org/capflare/notification-worker.js'},
    addEventListener(event,handler){assert.equal(event,'notificationclick');callback=handler;},
    clients:{matchAll:async()=>tabs,openWindow:async url=>{opened=url;}}};
  await import('../web/notification-worker.js');
  async function click(){
    let closed=false,work;
    callback({notification:{close(){closed=true;}},waitUntil(p){work=p;}});
    await work;
    assert.ok(closed);
  }
  await click();
  assert.equal(opened,'https://example.org/capflare/#notifications');
  opened=null;
  tabs=[{url:'https://example.org/other/',focus:async()=>assert.fail('Wrong app')},
    {url:'https://example.org/capflare/index.html#scanner',focus:async()=>{focused=true;},postMessage(data){message=data;}}];
  await click();
  assert.equal(focused,true);
  assert.equal(opened,null);
  assert.deepEqual(message,{type:'capflare:activity'});
});
