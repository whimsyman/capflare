import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarkets, fetchFastQuotes } from '../web/feed.js';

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
    holders: 15, topHoldersPercentage: 46.4, isSus: true, organicScore: 0, organicScoreLabel: 'low',
    updatedAt: null, mintAuthorityDisabled: null, freezeAuthorityDisabled: null, devBalancePercentage: null,
    traders: null, netBuyers: null, organicBuyers: null, buyVolume: null, sellVolume: null, organicVolume: null,
    liquidityChange: null, holderChange: null, volumeChange: null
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

test('new Solana pool includes authority, ownership and organic trading observations', async t => {
  intercept(t, ({ pathname }) => {
    if (pathname !== '/tokens/v2/recent') return;
    return response([{
      id: mint, usdPrice: 0.004, mcap: 75000, liquidity: 15000, holderCount: 118,
      firstPool: { createdAt: '2025-01-01T12:00:00Z' }, updatedAt: '2025-01-01T12:01:00Z',
      audit: { freezeAuthorityDisabled: true, devBalancePercentage: 7.1 }, mintAuthority: mint,
      stats5m: { numTraders: 51, numNetBuyers: 22, numOrganicBuyers: 8, buyVolume: 580,
        sellVolume: 416, buyOrganicVolume: 30, sellOrganicVolume: 37, holderChange: 3.1,
        liquidityChange: -4, volumeChange: 8 }
    }]);
  });
  const result = await fetchMarkets();
  const j = result.tokens[0].jupiter;
  assert.equal(j.traders, 51);
  assert.equal(j.netBuyers, 22);
  assert.equal(j.organicBuyers, 8);
  assert.equal(j.organicVolume, 67);
  assert.equal(j.liquidityChange, -4);
  assert.equal(j.devBalancePercentage, 7.1);
  assert.equal(j.freezeAuthorityDisabled, true);
  assert.equal(j.mintAuthorityDisabled, false);
  assert.equal(j.updatedAt, Date.UTC(2025, 0, 1, 12, 1));
});

test('fast quotes skip discovery, validate addresses, and never merge in an old market price', async t => {
  const calls = [];
  intercept(t, (url, options) => {
    calls.push([url.href, options.cache]);
    return response([pair]);
  });
  const entry = { chain: 'solana', address: mint, price: 999 };
  const { tokens } = await fetchFastQuotes({ watchlist: [entry, entry, { ...entry, address: 'bad/path' }] });
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].price, 0.002);
  assert.deepEqual((await fetchFastQuotes()).tokens, []);
  assert.deepEqual(calls, [['https://api.dexscreener.com/tokens/v1/solana/' + mint, 'no-store']]);
});

test('new multi-chain pools only attach trader counts to the exact matching pool', async t => {
  const address = '0x1234567890abcdef1234567890abcdef12345670';
  intercept(t, ({ pathname }) => {
    if (!pathname.includes('/networks/new_pools')) return;
    const id = 'base_' + address;
    return response({
      data: [{
        attributes: { base_token_price_usd: '0.0004', reserve_in_usd: '6600', address: pairAddress,
          transactions: { m5: { buyers: 20, sellers: 5, unique_traders: 24 } } },
        relationships: { base_token: { data: { id } }, network: { data: { id: 'base' } } }
      }],
      included: [{ id, attributes: { address, symbol: 'NEW' } }]
    });
  });
  const result = await fetchMarkets();
  assert.equal(result.tokens[0].chain, 'base');
  assert.deepEqual(result.tokens[0].gecko, { traders: 24, buyers: 20, sellers: 5 });
});

test('an exact priority mint can carry a second price without replacing pool or cap data',async t=>{
  const id='FoXyMu5xwXre7zEoSvzViRk3nGawHUp9kUh97y2NDhcq';
  let block=990;
  intercept(t,({pathname,searchParams},options)=>{
    assert.equal(options.cache,'no-store');
    if(pathname.startsWith('/tokens/v1/'))return response([{...pair,baseToken:{address:id}}]);
    if(pathname==='/price/v3'){
      assert.equal(searchParams.get('ids'),mint+','+id);
      return response({[mint]:{blockId:1000,usdPrice:50},[id]:{blockId:block,usdPrice:0.0022}});
    }
  });
  const request={watchlist:[{chain:'solana',address:id}],checkPrices:true};
  const first=(await fetchFastQuotes(request)).tokens[0];
  assert.equal(first.price,0.002);
  assert.equal(first.marketCap,90000);
  assert.equal(first.reference.price,0.0022);
  assert.equal(first.reference.source,'Jupiter');
  block=450;
  assert.equal((await fetchFastQuotes(request)).tokens[0].reference,undefined);
});

test('directory identities request real quotes and stale cache ages are preserved', async t=>{
  intercept(t,({pathname})=>{
    if(pathname.startsWith('/tokens/v1/'))return {...response([pair]),headers:new Headers({age:'240'})};
  });
  const result=await fetchMarkets({extra:Promise.resolve([{chain:'solana',address:mint,price:1234}])});
  assert.equal(result.tokens[0].price,0.002);
  assert.ok(result.fetchedAt-result.tokens[0].priceAt>=240000);
});

test('an expired DEX response yields to one complete fresh market snapshot',async t=>{
  const at=Date.now()-10_000;
  intercept(t,({pathname})=>{
    if(pathname==='/tokens/v2/recent')return response([{
      id:mint,updatedAt:new Date(at).toISOString(),usdPrice:0.006,mcap:180000,
      liquidity:8200,stats5m:{numBuys:5,numSells:9,buyVolume:400,sellVolume:600}
    }]);
    if(pathname.startsWith('/tokens/v1/'))return {
      ...response([pair]),headers:new Headers({date:new Date(at-240_000).toUTCString(),age:'10'})
    };
  });
  const row=(await fetchMarkets()).tokens[0];
  assert.equal(row.source,'Jupiter');
  assert.equal(row.priceAt,at);
  assert.equal(row.price,0.006);
  assert.equal(row.marketCap,180000);
  assert.equal(row.buys.m5,5);
  assert.equal(row.volume.m5,1000);
  assert.equal(row.change.h1,null);
  assert.equal(row.pairAddress,null);
  assert.equal(row.reference,undefined);
});

test('rapid fallback requests only absent mints and never splices a reference price into pool statistics',async t=>{
  const id='FoXyMu5xwXre7zEoSvzViRk3nGawHUp9kUh97y2NDhcq';
  const stamp=new Date(Date.now()-30_000).toUTCString();
  const lookups=[];
  intercept(t,({pathname,searchParams})=>{
    if(pathname.startsWith('/tokens/v1/'))return response([pair]);
    if(pathname==='/price/v3')return response({[mint]:{blockId:9999,usdPrice:0.002},[id]:{blockId:9998,usdPrice:0.004}});
    if(pathname==='/tokens/v2/search'){
      lookups.push(searchParams.get('query'));
      return {...response([{id,usdPrice:0.005,mcap:150000,stats5m:{numBuys:13}},
        {id:mint,usdPrice:999,mcap:999}]),headers:new Headers({date:stamp})};
    }
  });
  const watchlist=[mint,id].map(address=>({chain:'solana',address}));
  const {tokens}=await fetchFastQuotes({watchlist,checkPrices:true});
  assert.deepEqual(lookups,[id]);
  const pool=tokens.find(t=>t.address===mint),fallback=tokens.find(t=>t.address===id);
  assert.equal(pool.marketCap,90000);
  assert.equal(pool.price,0.002);
  assert.equal(fallback.price,0.005);
  assert.equal(fallback.priceAt,Date.parse(stamp));
  assert.equal(fallback.source,'Jupiter');
  assert.equal(fallback.marketCap,150000);
  assert.equal(fallback.buys.m5,13);
  assert.equal(fallback.volume.m5,null);
  assert.equal(fallback.reference,undefined);
});
