import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchFollowedTrades } from '../web/followed-trades.js';

const address = 'A'.repeat(44);
const token = 'B'.repeat(40) + 'pump';
const other = address.toLowerCase();
const now = Math.floor(Date.now()/1000);
const print = { wallet: address, ts: now - 4, slot: 401, idx: 4, mint: token, side: 'buy', sol: 1.25,
  sol_raw: '1250004000', tokens_raw: '98000000000', pool: 'P'.repeat(44), venue: 'pumpswap' };
const payload = fields => Response.json({
  wallets: [address], since: now - 20, next_since: now - 3, as_of: now,
  trades: [print], more: false, ...fields
});

test('one public batch with no credentials returns chronological exact-address trades and coverage', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => payload({
    wallets: [other, address], count: 3,
    trades: [print, {...print, idx: 3}, {...print, ts: now - 11, side: 'sell', wallet: other,
      usd: 17, signature: 'c'.repeat(88)}]
  }));
  const rows = await fetchFollowedTrades([address, other, address, 'invalid/path'], (now - 20)*1000);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, opts] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://pumpdata.fun/trades/since.json?wallets=' + address + ',' + other +
    '&since=' + (now - 20) + '&limit=2000');
  assert.equal(opts.credentials, 'omit');
  assert.equal(opts.redirect, 'error');
  assert.equal(opts.referrerPolicy, 'no-referrer');
  assert.equal(rows.length, 3);
  assert.equal(rows.partial, false);
  assert.equal(rows.asOf, now * 1000);
  assert.equal(rows.nextSince, (now - 3) * 1000);
  assert.equal(rows[0].time, (now - 11)*1000);
  assert.equal(rows[0].address, other);
  assert.equal(rows[0].signature, 'c'.repeat(88));
  assert.equal(rows[0].side, 'sell');
  assert.equal(rows[0].usd, 17);
  assert.equal(rows[0].usdEstimated, false);
  assert.deepEqual(rows.slice(1).map(t => t.index), [3,4]);
  assert.equal(rows[1].sol, 1.250004);
  assert.equal(rows[1].usd, null);
  assert.equal(rows[1].signature, null);
  assert.equal(rows[1].pool, print.pool);
  assert.equal(rows[1].mint, token);
});

test('out-of-window and unrelated prints are excluded and truncation is explicit', async t => {
  const start = (now - 20) * 1000 + 500;
  t.mock.method(globalThis, 'fetch', async () => payload({more: true, next_since: now + 100, trades:[
    print, {...print, ts: now - 20}, {...print, ts: now - 21}, {...print, ts: now + 1},
    {...print, wallet: other}, {...print, side:'other'}, {...print, mint:'bad/address'}
  ]}));
  const rows = await fetchFollowedTrades([address], start);
  assert.equal(rows.length, 1);
  assert.equal(rows.partial, true);
  assert.equal(rows.nextSince, null);
});

test('unsupported requests and canceled polls do not contact the provider', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => payload());
  assert.deepEqual(await fetchFollowedTrades(['not-a-wallet'], now*1000), []);
  await assert.rejects(fetchFollowedTrades([address], NaN), /start time/);
  await assert.rejects(fetchFollowedTrades([address], now*1000, AbortSignal.abort()), {name:'AbortError'});
  const keys = [...'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'];
  await assert.rejects(fetchFollowedTrades(keys.map(k => address.slice(1)+k), now*1000), /50 wallets/);
  assert.equal(fetch.mock.callCount(),0);
});

test('a mismatched wallet or missing response never appears as an empty successful check', async t => {
  t.mock.method(globalThis, 'fetch', async () => payload({wallets:[other]}));
  await assert.rejects(fetchFollowedTrades([address], (now - 20)*1000), /Invalid wallet/);
});

test('provider retry-after prevents another network request until the deadline', async t => {
  let clock = now * 1000;
  t.mock.method(Date, 'now', () => clock);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({},
    {status:429, headers:{'retry-after':'900'}}));
  await assert.rejects(fetchFollowedTrades([address], clock-20000), {wait:900000,status:429});
  clock += 20000;
  await assert.rejects(fetchFollowedTrades([address], clock-20000), {wait:880000});
  assert.equal(fetch.mock.callCount(),1);
});
