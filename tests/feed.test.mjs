import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarkets } from '../web/feed.js';

const mint = 'So11111111111111111111111111111111111111112';
const evm = '0x1234567890ABCDEF1234567890ABCDEF12345678';
const pairAddress = 'Pair111111111111111111111111111111111111111';
const pair = {
  chainId: 'solana', baseToken: { address: mint, name: 'Mock', symbol: ' M\tK ' },
  pairAddress, priceUsd: '0.002', liquidity: { usd: 8000 }, marketCap: 90000,
  priceChange: { m5: -5, h1: 13 }, volume: { m5: 0 }, txns: { m5: { buys: 0, sells: 4 } }
};
const response = data => ({ ok: true, json: async () => data });

function intercept(t, handler) {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const parsed = new URL(url);
    const result = handler(parsed, options);
    if (result !== undefined) return result;
    if (parsed.hostname === 'api.geckoterminal.com') return response({ included: [], data: [] });
    if (parsed.pathname === '/trending.json') return response({ hot: [], new: [] });
    if (parsed.pathname === '/graduations/since.json') return response({ graduations: [] });
    return response([]);
  });
}

test('one row per mint, using the deepest matching pool and preserving zeros and missing data', async t => {
  intercept(t, ({ pathname }) => {
    if (pathname.startsWith('/token-boosts/')) {
      return response([{ chainId: 'solana', tokenAddress: mint, icon: 'https://invalid.example/track' }]);
    }
    if (pathname.startsWith('/tokens/v1/')) return response([
      { ...pair, chainId: 'ethereum' },
      { ...pair, baseToken: { address: mint.toLowerCase() } },
      { ...pair, marketCap: null, fdv: '145000', url: 'javascript:void(0)' },
      { ...pair, priceUsd: 2, liquidity: { usd: 0 } },
      { ...pair, priceUsd: 'NaN', liquidity: { usd: 50000 } }
    ]);
  });
  const { tokens, warnings } = await fetchMarkets();
  assert.deepEqual(warnings, []);
  assert.equal(tokens.length, 1);
  const token = tokens[0];
  assert.equal(token.id, 'solana:' + mint);
  assert.equal(token.symbol, 'MK');
  assert.equal(token.price, 0.002);
  assert.equal(token.fdv, 145000);
  assert.equal(token.marketCap, null);
  assert.equal(token.image, null);
  assert.equal(token.url, 'https://dexscreener.com/solana/' + pairAddress);
  assert.equal(token.boosted, true);
  assert.deepEqual(token.change, { m5: -5, h1: 13, h6: null, h24: null });
  assert.deepEqual(token.volume, { m5: 0, h1: null, h6: null, h24: null });
  assert.equal(token.buys.m5, 0);
  assert.equal(token.sells.m5, 4);
});

test('watchlist deduplicates EVM checksums, preserves case-sensitive mints and batches 30 per chain', async t => {
  const watchlist = Array.from({ length: 60 }, (_, i) => ({ chain: 'solana', address: mint + i }));
  watchlist.push({ chain: 'solana', address: mint.toLowerCase() + 1 });
  watchlist.push({ chain: 'base', address: evm }, { chain: 'base', address: evm.toLowerCase() });
  watchlist.push({ chain: 'base/..', address: evm }, { chain: 'solana', address: mint + '/?' });
  const batches = [];
  intercept(t, ({ pathname }) => {
    if (!pathname.startsWith('/tokens/v1/')) return;
    const [, , , chainId, group] = pathname.split('/');
    const addresses = group.split(',');
    batches.push(addresses.length);
    return response(addresses.map(address => ({ ...pair, chainId, baseToken: { address } })));
  });
  const { tokens } = await fetchMarkets({ watchlist });
  assert.deepEqual(batches.sort((a, b) => a - b), [1, 1, 30, 30]);
  assert.equal(tokens.length, 62);
  assert.equal(tokens.find(t => t.chain === 'base').id, 'base:' + evm.toLowerCase());
});

test('Jupiter fallback only sums volume if both sides are present', async t => {
  intercept(t, ({ hostname }) => {
    if (hostname === 'api.dexscreener.com') return { ok: false, status: 429 };
    if (hostname === 'api.jup.ag') return response([{
      id: mint, symbol: 'TEST', usdPrice: 0.01, mcap: 145000, liquidity: 9000,
      stats5m: { buyVolume: 56, sellVolume: 34, numBuys: 12, numSells: 9, priceChange: -6 },
      stats1h: { buyVolume: 789 }
    }]);
  });
  const { tokens, warnings } = await fetchMarkets();
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].source, 'Jupiter');
  assert.equal(tokens[0].pairAddress, null);
  assert.equal(tokens[0].volume.m5, 90);
  assert.equal(tokens[0].volume.h1, null);
  assert.equal(tokens[0].change.m5, -6);
  assert.equal(warnings.length, 1);
});

test('external discovery, local watchlist and DEX profiles use the same quote path', async t => {
  const icon = 'https://cdn.dexscreener.com/cms/images/token';
  intercept(t, ({ pathname }) => {
    if (pathname === '/tokens/v2/search') return response([{
      id: mint, usdPrice: 0.004, organicScore: 0, organicScoreLabel: 'low',
      audit: { topHoldersPercentage: 46.4, isSus: true }, holderCount: 15
    }]);
    if (pathname === '/graduations/since.json') return response({ graduations: [{ mint }] });
    if (pathname === '/token-profiles/latest/v1') return response([{ chainId: 'solana', tokenAddress: mint, icon }]);
    if (pathname.startsWith('/tokens/v1/')) {
      assert.equal(pathname, '/tokens/v1/solana/' + mint);
      return response([pair]);
    }
  });
  const { tokens } = await fetchMarkets({ watchlist: [{ chain: 'solana', address: mint }] });
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].price, 0.002);
  assert.equal(tokens[0].source, 'DEX Screener');
  assert.deepEqual(tokens[0].jupiter, {
    holders: 15, topHoldersPercentage: 46.4, isSus: true, organicScore: 0, organicScoreLabel: 'low'
  });
  assert.equal(new URL(tokens[0].image).searchParams.get('width'), '128');
});

test('an explicit cancellation or a total outage rejects instead of fabricating prices', async t => {
  intercept(t, () => { throw new Error('Offline'); });
  await assert.rejects(fetchMarkets({ signal: AbortSignal.abort() }), { name: 'AbortError' });
  await assert.rejects(fetchMarkets(), /No fresh market quotes/);
});

test('GeckoTerminal fallback uses the matching base token and never replays a cached price', async t => {
  let hits = 0;
  intercept(t, ({ pathname }) => {
    if (!pathname.includes('/eth/trending_pools')) return;
    hits++;
    const id = 'eth_' + evm;
    return response({
      data: [{
        attributes: { base_token_price_usd: '0.08', reserve_in_usd: '5500', address: pairAddress },
        relationships: { base_token: { data: { id } } }
      }],
      included: [{ id, attributes: { address: evm, symbol: 'G' } }]
    });
  });
  const { tokens } = await fetchMarkets();
  assert.equal(tokens[0].source, 'GeckoTerminal');
  assert.equal(tokens[0].price, 0.08);
  assert.equal(tokens[0].id, 'ethereum:' + evm.toLowerCase());
  await assert.rejects(fetchMarkets(), /No fresh market quotes/);
  assert.equal(hits, 1);
});
