import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarketFeed } from '../web/feed.js';

// Each test represents an independent browser session, with its own
// request budgets and discovery history.
let fetchMarkets, fetchFastQuotes;
test.beforeEach(() => { ({fetchMarkets, fetchFastQuotes} = createMarketFeed()); });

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
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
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
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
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
  assert.deepEqual(result.tokens[0].gecko, {
    at: result.tokens[0].gecko.at, traders: 24, buyers: 20, sellers: 5
  });
  assert.ok(Math.abs(result.tokens[0].gecko.at - result.fetchedAt) < 1000);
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

test('independent trends keep unfiltered positions and exact mints across priority updates', async t => {
  const start = 1_800_000_000_000;
  let now = start, round = 0;
  t.mock.method(Date, 'now', () => now);
  intercept(t, ({pathname, searchParams}) => {
    if (pathname === '/tokens/v2/toptrending/5m') return response(round === 2 ? [] : [
      ...(round ? [] : [{id: pairAddress, mcap: 123_000_000}]), {id: mint, mcap: 90000}
    ]);
    if (pathname === '/trending.json' && searchParams.get('limit') === '50') return response({
      as_of: new Date(now - 30000).toISOString(), window: '1h', window_complete: true,
      hot: round === 2 ? [] : [{mint, net_sol: 44}], new: [{mint}]
    });
    if (pathname.startsWith('/token-boosts/')) return response([
      {chainId: 'solana', tokenAddress: mint.toLowerCase(), links: [{url: 'https://x.com/unrelated'}]}
    ]);
    if (pathname.startsWith('/tokens/v1/')) return response([
      {...pair, priceUsd: '0.00' + (round + 2), info: {socials: [
        {url: 'https://twitter.com/exact?ref=bad'}, {url: 'https://x.com.bad/evil'},
        {url: 'https://www.coingecko.com/en/coins/imposter'}
      ]}},
      {...pair, baseToken: {...pair.baseToken, address: mint.toLowerCase()}}
    ]);
  });
  const first = await fetchMarkets();
  const actual = first.tokens.find(t => t.address === mint);
  const other = first.tokens.find(t => t.address !== mint);
  assert.equal(actual.boosted, null);
  assert.deepEqual(actual.attention.links, [{label: 'X', url: 'https://x.com/exact'}]);
  assert.deepEqual(actual.attention.ranks.map(r => [r.source, r.rank, r.at]),
    [['Jupiter', 2, start], ['pumpdata.fun', 1, start - 30000]]);
  assert.equal(other.boosted, true);
  assert.deepEqual(other.attention.ranks, []);
  round++;
  now += 10000;
  const rapid = (await fetchFastQuotes({watchlist: [actual]})).tokens[0];
  assert.equal(rapid.price, 0.003);
  assert.deepEqual(rapid.attention, actual.attention);
  now += 50000;
  const update = (await fetchMarkets()).tokens.find(t => t.address === mint);
  assert.equal(update.attention.ranks[0].previousRank, 2);
  assert.equal(update.attention.ranks[0].previousAt, start);
  assert.equal(update.attention.ranks[0].rank, 1);
  now += 60000;
  round++;
  const departed = (await fetchMarkets()).tokens.find(t => t.address === mint);
  assert.deepEqual(departed.attention.ranks, []);
});

test('stale, incomplete or negative inflow lists never provide positive evidence', async t => {
  let hot;
  intercept(t, ({pathname}) => {
    if (pathname === '/trending.json') return response({
      as_of: new Date().toISOString(), window: '1h', window_complete: true,
      new: [], hot: [{mint, net_sol: 1}], ...hot
    });
    if (pathname.startsWith('/tokens/v1/')) return response([pair]);
    if (pathname === '/tokens/v2/toptrending/5m') {
      return {...response([{id: mint}]), headers: new Headers({age: '181'})};
    }
  });
  for (const patch of [{window_complete: false}, {as_of: '2020-01-01T00:00:00Z'},
    {window: '6h'}, {hot: [{mint, net_sol: -5}]}, {as_of: 'bad timestamp'}]) {
    hot = patch;
    const token = (await createMarketFeed().fetchMarkets()).tokens[0];
    assert.equal(token.attention, undefined);
  }
});

test('Gecko positions follow the selected pool and never cross networks or refresh on cache hits', async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let chosen = pairAddress;
  const hits = [];
  intercept(t, ({hostname, pathname}) => {
    if (hostname === 'api.geckoterminal.com') hits.push(pathname);
    if (pathname.includes('/solana/trending_pools')) {
      const id = 'solana_' + mint;
      const pool = id => ({
        attributes: {address: pairAddress, base_token_price_usd: '0.002'},
        relationships: {base_token: {data: {id}}}
      });
      return response({
        included: [{id, attributes: {address: mint, coingecko_coin_id: 'exact-coin'}},
          {id: 'eth_' + mint, attributes: {address: mint}}],
        data: [pool('eth_' + mint), pool(id)]
      });
    }
    if (pathname.startsWith('/tokens/v1/')) return response([{...pair, pairAddress: chosen}]);
  });
  const first = (await fetchMarkets()).tokens[0];
  assert.equal(hits.length, 3);
  assert.equal(first.attention.ranks[0].rank, 2);
  assert.equal(first.attention.links[0].url, 'https://www.coingecko.com/en/coins/exact-coin');
  now += 11000;
  const cached = (await fetchMarkets()).tokens[0];
  assert.equal(hits.length, 3);
  assert.deepEqual(cached.attention.ranks, first.attention.ranks);
  assert.equal(cached.gecko, undefined);
  chosen = pairAddress + '2';
  assert.deepEqual((await fetchFastQuotes({watchlist: [first]})).tokens[0].attention.ranks, []);
  now += 49000;
  const updated = (await fetchMarkets()).tokens[0];
  assert.deepEqual(updated.attention.ranks, []);
  assert.equal(hits.length, 6);
  for (const chain of ['eth', 'base', 'bsc', 'solana']) {
    assert.ok(hits.some(path => path.includes('/' + chain + '/trending_pools')));
  }
});

test('server throttles are honored while DEX repricing remains available', async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  intercept(t, ({hostname, pathname}) => {
    if (hostname === 'api.jup.ag') {
      calls++;
      return {ok: false, status: 429, headers: new Headers({'retry-after': '60'})};
    }
    if (pathname.startsWith('/tokens/v1/')) return response([pair]);
  });
  const options = {watchlist: [{chain: 'solana', address: mint}], checkPrices: true};
  assert.ok((await fetchMarkets(options)).warnings.includes('Jupiter coverage is limited.'));
  assert.equal(calls, 3);
  now += 30000;
  assert.equal((await fetchFastQuotes(options)).tokens[0].price, 0.002);
  assert.equal(calls, 3);
  now += 30000;
  await fetchFastQuotes(options);
  assert.equal(calls, 4);
});

test('only recent exact DEX ads flag a promotion and priority checks do not renew it', async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const old = mint.toLowerCase();
  intercept(t, ({pathname}) => {
    if (pathname === '/ads/latest/v1') return response([
      {chainId: 'solana', tokenAddress: mint, date: new Date(now - 5000).toISOString(), impressions: 10000},
      {chainId: 'solana', tokenAddress: old, date: new Date(now - 86400000).toISOString()},
      {chainId: 'solana', tokenAddress: old, date: new Date(now + 10000).toISOString()},
      {chainId: 'solana', tokenAddress: old}
    ]);
    if (pathname.startsWith('/tokens/v1/')) return response([pair, {...pair, baseToken: {address: old}}]);
  });
  const options = {watchlist: [{chain: 'solana', address: old}]};
  const {tokens} = await fetchMarkets(options);
  const ad = tokens.find(t => t.address === mint);
  assert.equal(ad.boosted, true);
  assert.equal(ad.attention, undefined);
  assert.equal(tokens.find(t => t.address === old).boosted, null);
  now += 20000;
  assert.equal((await fetchFastQuotes({watchlist: [ad]})).tokens[0].boosted, true);
  now += 161000;
  assert.equal((await fetchFastQuotes({watchlist: [ad]})).tokens[0].boosted, null);
});

test('a cold collector can compare the last persisted rank without inheriting prices', async t => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  intercept(t, ({pathname}) => {
    if (pathname === '/tokens/v2/toptrending/5m') return response([{id: mint}]);
    if (pathname.startsWith('/tokens/v1/')) return response([pair]);
  });
  const previous = [{id: 'solana:' + mint, price: 1234, attention: {
    ranks: [{source: 'Jupiter', window: '5m', rank: 74, at: now - 195000}]
  }}];
  const {tokens: [token]} = await fetchMarkets({previous});
  assert.equal(token.price, 0.002);
  assert.equal(token.attention.ranks[0].previousRank, 74);
  assert.equal(token.attention.ranks[0].rank, 1);
});

test('three discovery lists and one audit batch leave capacity for a Jupiter priority check', async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const additional = 'A'.repeat(43);
  const seen = [];
  intercept(t, ({hostname, pathname}) => {
    if (hostname === 'api.jup.ag') seen.push(pathname);
    if (pathname === '/tokens/v2/toptraded/5m') return response([{id: additional, usdPrice: 33}]);
    if (pathname.startsWith('/tokens/v1/')) return response([
      pair, {...pair, baseToken: {address: additional}, priceUsd: '0.001'}
    ]);
    if (pathname === '/price/v3') return response({[mint]:{blockId:99,usdPrice:0.002}});
  });
  const options = {watchlist:[{chain:'solana',address:mint}]};
  const first = await fetchMarkets(options);
  assert.equal(first.tokens.length, 2);
  assert.deepEqual(seen, ['/tokens/v2/toptrending/5m','/tokens/v2/recent',
    '/tokens/v2/toptraded/5m','/tokens/v2/search']);
  const rapid = await fetchFastQuotes({...options, checkPrices:true});
  assert.equal(rapid.tokens[0].reference.price, 0.002);
  assert.equal(seen[4], '/price/v3');
  assert.deepEqual(rapid.warnings, []);
  now += 60000;
  const next = await fetchMarkets(options);
  assert.equal(next.tokens.length, 2);
  assert.ok(seen.includes('/tokens/v2/toporganicscore/5m'));
  const retained = next.tokens.find(t => t.address === additional);
  assert.equal(retained.price, 0.001);
  assert.equal(retained.jupiter, undefined);
  assert.equal(retained.reference, undefined);
});
