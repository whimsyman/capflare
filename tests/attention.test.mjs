import test from 'node:test';
import assert from 'node:assert/strict';
import { freshRanks, rememberRanks, researchLinks } from '../web/attention.js';

const now = 1_800_000_000_000;
const token = (...ranks) => ({id: 'solana:Mint', chain: 'solana', pairAddress: 'pool', attention: {ranks}});
const row = {source: 'Jupiter', window: '5m', at: now, rank: 6};
const pool = {source: 'GeckoTerminal', window: '1h', at: now, rank: 2, pairAddress: 'pool'};

test('only recent comparable public lists contribute, once per source', () => {
  assert.deepEqual(freshRanks(token(
    row, {...row, rank: 10}, {...row, rank: 1, at: now - 5000},
    pool, {...pool, rank: 1, pairAddress: 'unrelated'},
    {...row, source: 'DEX Screener boosts'}, {...row, source: 'pumpdata.fun', window: '5m'}
  ), now).map(r => [r.source, r.rank]), [['GeckoTerminal', 2], ['Jupiter', 6]]);
  for (const patch of [{rank: 0}, {rank: 101}, {rank: 2.5}, {rank: '1'}, {window: '1h'},
    {at: now + 1}, {at: now - 180001}, {source: 'toString'}, {source: undefined, window: undefined}]) {
    assert.deepEqual(freshRanks(token({...row, ...patch}), now), []);
  }
  assert.deepEqual(freshRanks({...token(row), chain: 'base'}, now), []);
  assert.deepEqual(freshRanks({attention: {ranks: 'malformed'}}, now), []);
});

test('rank movement needs an earlier observation from the same listing', () => {
  const prior = token({...row, rank: 13, at: now - 195000});
  const present = token(row);
  assert.deepEqual(freshRanks(prior, now), []);
  assert.deepEqual(rememberRanks(present, prior, now), [{...row, previousRank: 13, previousAt: now - 195000}]);
  for (const old of [undefined, {...prior, id: 'solana:mint'}, token({...row, at: now - 300001}),
    token({...row, at: now + 1}), token(pool)]) {
    assert.equal(rememberRanks(present, old, now)[0].previousRank, null);
  }
  assert.deepEqual(rememberRanks(token(), prior, now), []);
  const oldPool = {...token({...pool, at: now - 10000, pairAddress: 'old'}), pairAddress: 'old'};
  assert.equal(rememberRanks(token(pool), oldPool, now)[0].previousRank, null);
  const cached = token({...row, previousRank: 15, previousAt: now - 50000});
  assert.deepEqual(rememberRanks(present, cached, now), cached.attention.ranks);
});

test('research links use canonical public profile URLs and neutral labels', () => {
  const links = [
    'https://www.twitter.com/Coin_Name/?share=bad#tag', 'https://x.com/duplicate',
    'https://t.me/coin_channel?start=referral', 'https://www.coingecko.com/en/coins/my-coin'
  ].map(url => ({label: 'Misleading publisher name', url}));
  assert.deepEqual(researchLinks({attention: {links}}), [
    {label: 'X', url: 'https://x.com/Coin_Name'},
    {label: 'Telegram', url: 'https://t.me/coin_channel'},
    {label: 'CoinGecko', url: 'https://www.coingecko.com/en/coins/my-coin'}
  ]);
  assert.deepEqual(researchLinks({attention: {links: [{url: 'https://x.com/i/communities/123456789'}]}}),
    [{label: 'X', url: 'https://x.com/i/communities/123456789'}]);
  const invalid = ['javascript:alert(1)', 'http://x.com/test', 'https://x.com@other.org/test',
    'https://other.org@x.com/test', 'https://x.com:8888/other', 'https://x.com.other.org/test',
    'https://x.com/share?url=bad', 'https://x.com/intent/tweet', 'https://t.me/login',
    'https://t.me/tradingbot?start=bad', 'https://t.me/proxy?server=bad',
    'https://t.me/+fake', 'https://x.com/bad%2Fpath', 'https://x.com/%3E',
    'https://coingecko.com/en/coins/foo/redirect', null, {}];
  assert.deepEqual(researchLinks({attention: {links: invalid.map(url => ({url}))}}), []);
});
