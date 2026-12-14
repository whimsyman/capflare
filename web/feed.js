// The same read-only, keyless feed runs in the browser, desktop app and worker.
import {isFreshQuote} from './freshness.js';

const DEX = 'https://api.dexscreener.com';
const JUP = 'https://api.jup.ag/tokens/v2';
const GECKO = 'https://api.geckoterminal.com/api/v2/networks';
const PUMP = 'https://pumpdata.fun';
const PERIODS = ['m5', 'h1', 'h6', 'h24'];
const imageHosts = new Set(['cdn.dexscreener.com', 'static.datapi.jup.ag', 'coin-images.coingecko.com']);
const geckoDiscovery = new Map();
const launches = new Map();

function number(value) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return Number.isFinite(value) ? value : null;
}

function positive(value) {
  return number(value) > 0 ? Number(value) : null;
}

function amount(value) {
  const parsed = number(value);
  return parsed >= 0 ? parsed : null;
}

function authorityDisabled(disabled, authority) {
  if (typeof disabled === 'boolean') return disabled;
  return typeof authority === 'string' && authority.length ? false : null;
}

function volumeTotal(buy, sell) {
  return amount(buy) == null || amount(sell) == null ? null : amount(buy) + amount(sell);
}

function clean(value, length) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, length)
    : '';
}

function imageURL(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !imageHosts.has(url.host) || url.username || url.password) return null;
    if (url.host === 'cdn.dexscreener.com' && url.pathname.startsWith('/cms/images/')) {
      url.search = 'width=128&height=128&quality=95&format=auto';
    }
    return url.href;
  } catch {
    return null;
  }
}

// EVM checksums vary by provider. Case matters for base58 mints.
function identity(chain, address) {
  if (typeof chain !== 'string' || !/^[a-z0-9-]{1,32}$/.test(chain)) return null;
  if (typeof address !== 'string' || !/^[\w-]{12,128}$/.test(address)) return null;
  if (/^0x[0-9a-f]+$/i.test(address)) address = address.toLowerCase();
  return { chain, address, id: chain + ':' + address };
}

function periods(read) {
  return Object.fromEntries(PERIODS.map(key => [key, number(read(key))]));
}

// Keep all time windows, price, liquidity and age from one quote. Never
// substitute a fully diluted valuation for a missing circulating market cap.
function quote(asset, pair, source) {
  const price = positive(pair.priceUsd);
  if (!price) return null;
  const pairAddress = identity(asset.chain, pair.pairAddress)?.address ?? null;
  const symbol = clean(pair.baseToken?.symbol, 32) || asset.address.slice(0, 8);
  return {
    ...asset, source, symbol, name: clean(pair.baseToken?.name, 100) || symbol,
    image: imageURL(pair.info?.imageUrl) || asset.image || null,
    pairAddress, dex: clean(pair.dexId, 48) || source,
    url: 'https://dexscreener.com/' + asset.chain + '/' + (pairAddress || asset.address),
    createdAt: pair.pairCreatedAt <= Date.now() ? positive(pair.pairCreatedAt) : null,
    price, marketCap: positive(pair.marketCap), fdv: positive(pair.fdv),
    liquidity: amount(pair.liquidity?.usd),
    change: periods(key => pair.priceChange?.[key]),
    volume: periods(key => amount(pair.volume?.[key])),
    buys: periods(key => amount(pair.txns?.[key]?.buys)),
    sells: periods(key => amount(pair.txns?.[key]?.sells)),
    boosted: (pair.boosts?.active > 0) || Boolean(asset.boosted)
  };
}

function fromJupiter(asset, token, receivedAt) {
  const stats = { m5: token.stats5m, h1: token.stats1h, h6: token.stats6h, h24: token.stats24h };
  const recent = stats.m5 || {};
  const audit = token.audit || {};
  const updatedAt = positive(Date.parse(token.updatedAt));
  if (updatedAt > Date.now() || (asset.jupiter?.updatedAt && asset.jupiter.updatedAt >= updatedAt)) return null;
  // Attach these optional token-level indicators to DEX quotes too. Absence
  // of a Jupiter rating must remain distinct from a low or zero rating.
  asset.jupiter = {
    holders: amount(token.holderCount),
    updatedAt,
    topHoldersPercentage: amount(audit.topHoldersPercentage),
    devBalancePercentage: amount(audit.devBalancePercentage),
    isSus: audit.isSus === true,
    mintAuthorityDisabled: authorityDisabled(audit.mintAuthorityDisabled, token.mintAuthority),
    freezeAuthorityDisabled: authorityDisabled(audit.freezeAuthorityDisabled, token.freezeAuthority),
    traders: amount(recent.numTraders),
    netBuyers: amount(recent.numNetBuyers),
    organicBuyers: amount(recent.numOrganicBuyers),
    buyVolume: amount(recent.buyVolume),
    sellVolume: amount(recent.sellVolume),
    organicVolume: volumeTotal(recent.buyOrganicVolume, recent.sellOrganicVolume),
    liquidityChange: number(recent.liquidityChange),
    holderChange: number(recent.holderChange),
    volumeChange: number(recent.volumeChange),
    organicScore: amount(token.organicScore),
    organicScoreLabel: ['low', 'medium', 'high'].includes(token.organicScoreLabel)
      ? token.organicScoreLabel : null
  };
  const result=quote(asset, {
    baseToken: token, priceUsd: token.usdPrice, marketCap: token.mcap,
    fdv: token.fdv, liquidity: { usd: token.liquidity },
    pairCreatedAt: Date.parse(token.firstPool?.createdAt),
    // Jupiter reports token-wide activity. The first pool may no longer be active.
    priceChange: periods(key => stats[key]?.priceChange),
    volume: periods(key => volumeTotal(stats[key]?.buyVolume, stats[key]?.sellVolume)),
    txns: Object.fromEntries(PERIODS.map(key => [key, {
      buys: stats[key]?.numBuys, sells: stats[key]?.numSells
    }]))
  }, 'Jupiter');
  if (result) {
    result.priceAt=updatedAt ?? receivedAt;
    if (updatedAt) asset.reference={source:'Jupiter',price:result.price,at:updatedAt};
  }
  return result;
}

function fromGecko(asset, token, pool) {
  const p = pool.attributes;
  return quote(asset, {
    baseToken: token, priceUsd: p.base_token_price_usd, marketCap: p.market_cap_usd,
    pairAddress: p.address, dexId: pool.relationships?.dex?.data?.id,
    pairCreatedAt: Date.parse(p.pool_created_at),
    fdv: p.fdv_usd, liquidity: { usd: p.reserve_in_usd },
    priceChange: p.price_change_percentage, volume: p.volume_usd, txns: p.transactions
  }, 'GeckoTerminal');
}

function keepDeepest(map, token) {
  if (!token) return;
  const prior = map.get(token.id);
  if (prior) {
    const now = Date.now();
    const fresh = current(token, now);
    const priorFresh = current(prior, now);
    if (fresh !== priorFresh ? !fresh : (token.liquidity ?? -1) <= (prior.liquidity ?? -1)) return;
  }
  map.set(token.id, token);
}

// The feed returns raw provider quotes, before measure() sets observedAt.
const current = (quote,now=Date.now()) => quote && isFreshQuote({...quote,observedAt:now},now);

// HTTP Date may be absent in a browser. When available, retain the original
// response time across polls even if its CDN resets or hides the Age header.
function responseTime(response) {
  const now=Date.now();
  const age=Number(response.headers?.get('age'));
  const date=Date.parse(response.headers?.get('date'));
  return Math.min(Number.isFinite(date) && date>0 ? date : now,
    now-(Number.isFinite(age) && age>0 ? Math.round(age*1000) : 0));
}

function list(items) {
  if (!Array.isArray(items)) throw new Error('Invalid discovery response');
  return items;
}

/** Accepts { watchlist: [{ chain, address }], signal }. Addresses remain
 * quotable after leaving the public discovery lists. */
export function fetchMarkets(options = {}) {
  return scan(options, true);
}

/** Re-price only the requested contracts. Never recycles old prices.
 * DEX Screener may serve a cached snapshot between consecutive polls. */
export function fetchFastQuotes(options = {}) {
  return scan(options, false);
}

async function scan({ watchlist = [], signal, extra = [], checkPrices = false }, discoverMarkets) {
  signal?.throwIfAborted();
  const sources = new Set();
  const warnings = new Set();
  const assets = new Map();
  const alternatives = new Map();
  const quotes = new Map();
  const geckoPools = new Map();
  const newListings = new Set();

  function add(chain, address, icon, boosted) {
    const key = identity(chain, address);
    if (!key) return null;
    const asset = assets.get(key.id) || key;
    asset.image ||= imageURL(icon);
    if (boosted) asset.boosted = true;
    assets.set(key.id, asset);
    return asset;
  }

  async function request(provider, url, accept, timeoutMs=4200) {
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await fetch(url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        cache: 'no-store',
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const at=responseTime(response);
      accept(await response.json(),at);
      sources.add(provider);
    } catch {
      signal?.throwIfAborted();
      warnings.add(provider + ' coverage is limited.');
    }
  }

  async function gecko(chain) {
    // The small GeckoTerminal quota is shared with the candle chart.
    // On manual rescans reuse only the candidate addresses, never old prices.
    const cached = geckoDiscovery.get(chain);
    if (cached && Date.now() - cached.time < 60_000) {
      for (const asset of cached.assets) add(asset.chain, asset.address, asset.image);
      sources.add('GeckoTerminal');
      return;
    }
    const isNew = chain === 'new';
    const url = GECKO + (isNew ? '/new_pools?include=base_token' :
      '/' + chain + '/trending_pools?duration=1h&include=base_token');
    const time = Date.now();
    await request('GeckoTerminal', url, (data,at) => {
      const tokens = new Map(list(data.included).map(item => [item.id, item.attributes]));
      const entries = [];
      for (const pool of list(data.data)) {
        const token = tokens.get(pool?.relationships?.base_token?.data?.id);
        const network = isNew ? pool?.relationships?.network?.data?.id : chain;
        const canonical = ({ eth:'ethereum', polygon_pos:'polygon', avax:'avalanche' })[network] || network;
        const asset = add(canonical, token?.address, token?.image_url);
        if (!asset) continue;
        entries.push({ chain: asset.chain, address: asset.address, image: asset.image });
        if (isNew) newListings.add(asset.id);
        if (!pool.attributes) continue;
        const fallback = fromGecko(asset, token, pool);
        if (fallback) fallback.priceAt=at;
        keepDeepest(alternatives, fallback);
        if (!fallback?.pairAddress || !current(fallback)) continue;
        const flow = pool.attributes.transactions?.m5;
        geckoPools.set(asset.id + ':' + fallback.pairAddress, {
          traders: amount(flow?.unique_traders), buyers: amount(flow?.buyers), sellers: amount(flow?.sellers)
        });
      }
      if (entries.length) geckoDiscovery.set(chain, { time, assets: entries });
    });
  }

  const discover = !discoverMarkets ? [] : [
    ...['token-profiles/latest', 'token-profiles/recent-updates', 'community-takeovers/latest',
      'token-boosts/latest', 'token-boosts/top'].map(path =>
      request('DEX Screener', DEX + '/' + path + '/v1', data => {
        for (const t of list(data)) add(t?.chainId, t?.tokenAddress, t?.icon, path.startsWith('token-boosts'));
      })
    ),
    // Four discovery calls plus one batch lookup per normal minute.
    ...['toptrending', 'toptraded', 'toporganicscore', 'recent'].map(category =>
      request('Jupiter', JUP + '/' + category + (category === 'recent' ? '' : '/5m?limit=100'), (data,at) => {
        for (const t of list(data)) {
          if (t?.mcap > 10_000_000) continue;
          const asset = add('solana', t?.id, t?.icon);
          if (!asset) continue;
          if (category === 'recent') newListings.add(asset.id);
          const candidate = fromJupiter(asset, t,at);
          if (candidate && alternatives.get(asset.id)?.source==='Jupiter') alternatives.set(asset.id, candidate);
          else keepDeepest(alternatives, candidate);
        }
      })
    ),
    ...['eth', 'bsc', 'base', 'new'].map(gecko),
    request('pumpdata.fun', PUMP + '/graduations/since.json', data => {
      for (const t of list(data.graduations)) {
        const asset = add('solana', t?.mint);
        if (asset) newListings.add(asset.id);
      }
    }),
    request('pumpdata.fun', PUMP + '/trending.json?window=1h', data => {
      for (const t of [...list(data.new), ...list(data.hot)]) add('solana', t?.mint);
    })
  ];

  await Promise.all(discover);
  // The directory is an identity source only. Every match needs a fresh pool.
  for (const item of await extra) add(item.chain,item.address);
  if (discoverMarkets) {
    // Keep following promising young pools long enough to build a baseline.
    // This cache holds only identities, never market snapshots.
    for (const [id, entry] of launches) {
      if (entry.until <= Date.now()) launches.delete(id);
      else add(entry.chain, entry.address, entry.image);
    }
  }
  // Give newly discovered candidates the first slots in the optional
  // Jupiter audit batch. Every saved address still gets a DEX lookup.
  for (const item of watchlist) add(item?.chain, item?.address, item?.image);
  if (!discoverMarkets && !assets.size) return { tokens: [], sources: [], warnings: [], fetchedAt: Date.now() };
  const groups = new Map();
  for (const { chain, address } of assets.values()) {
    if (!groups.has(chain)) groups.set(chain, []);
    groups.get(chain).push(address);
  }

  // DEX Screener accepts up to 30 addresses per chain in each request.
  const batches = [];
  for (const [chain, addresses] of groups) {
    for (let i = 0; i < addresses.length; i += 30) {
      const chunk = addresses.slice(i, i + 30);
      batches.push(request('DEX Screener', DEX + '/tokens/v1/' + chain + '/' + chunk.join(','), (data,at) => {
        for (const pair of list(data)) {
          const key = identity(pair?.chainId, pair?.baseToken?.address);
          if (key?.chain !== chain || !chunk.includes(key.address)) continue;
          const row=quote(assets.get(key.id), pair, 'DEX Screener');
          if (row) row.priceAt=at;
          keepDeepest(quotes, row);
        }
      }));
    }
  }
  // One extra bulk request covers recent graduates and promoted Solana
  // tokens that do not appear in Jupiter's trending and volume lists.
  const lookups = (groups.get('solana') || []).filter(address =>
    !assets.get('solana:' + address).jupiter && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)
  ).slice(0, 100);
  function searchJupiter(addresses,timeoutMs) {
    return request('Jupiter', JUP + '/search?query=' + addresses.join(','), (data,at) => {
      for (const t of list(data)) {
        if (!addresses.includes(t?.id)) continue;
        const asset = add('solana', t.id, t.icon);
        keepDeepest(alternatives, fromJupiter(asset, t,at));
      }
    },timeoutMs);
  }
  if (lookups.length && sources.has('Jupiter')) batches.push(searchJupiter(lookups));
  // Priority scans can check a whole Solana batch in one additional request.
  // Use SOL as a block-height reference to reject old last-swap prices.
  if (checkPrices && !discoverMarkets && groups.has('solana')) {
    const sol='So11111111111111111111111111111111111111112';
    const ids=[...new Set([sol,...groups.get('solana')])].slice(0,50);
    batches.push(request('Jupiter', 'https://api.jup.ag/price/v3?ids='+ids.join(','), (data,at)=>{
      const head=data?.[sol]?.blockId;
      if (!Number.isSafeInteger(head)) return;
      for (const address of ids) {
        const asset=assets.get('solana:'+address);
        const price=positive(data[address]?.usdPrice);
        const block=data[address]?.blockId;
        if (!asset || !price || !Number.isSafeInteger(block) || block<head-150 || block>head+150) continue;
        asset.reference={source:'Jupiter',price,at,block};
      }
    }));
  }
  await Promise.all(batches);
  signal?.throwIfAborted();

  // A reference price alone cannot supply cap, trades or volume. Use a
  // complete token snapshot only if the pool lookup failed or has expired.
  if (!discoverMarkets && checkPrices) {
    const missing=lookups.filter(address=>!current(quotes.get('solana:'+address)));
    if (missing.length) await searchJupiter(missing,2500);
  }
  const fetchedAt=Date.now();
  for (const [id, token] of alternatives) {
    const primary=quotes.get(id);
    if (!primary || (!current(primary,fetchedAt) && current(token,fetchedAt))) quotes.set(id, token);
  }
  for (const [id, token] of quotes) {
    const asset = assets.get(id);
    token.image ||= asset.image;
    token.boosted ||= Boolean(asset.boosted);
    if (asset.jupiter) token.jupiter = asset.jupiter;
    if (token.source==='Jupiter') delete token.reference;
    else if (asset.reference) token.reference=asset.reference;
    else if (token.source==='DEX Screener' && alternatives.get(id)?.source==='GeckoTerminal') {
      const other=alternatives.get(id);
      token.reference={source:other.source,price:other.price,at:other.priceAt};
    }
    const flow = geckoPools.get(id + ':' + token.pairAddress);
    if (flow) token.gecko = flow;
    if (newListings.has(id) && !launches.has(id) && token.marketCap >= 4500 &&
        token.liquidity >= 1500 && token.volume.m5 >= 100) {
      const { chain, address, image } = token;
      launches.set(id, { chain, address, image, until: Date.now() + 30 * 60_000 });
      if (launches.size > 150) launches.delete(launches.keys().next().value);
    }
  }
  if (!quotes.size) throw new Error('No fresh market quotes were available. Please retry in a minute.');
  return {
    tokens: [...quotes.values()].sort((a, b) => a.id.localeCompare(b.id)), fetchedAt,
    sources: [...sources].sort(), warnings: [...warnings].sort()
  };
}
