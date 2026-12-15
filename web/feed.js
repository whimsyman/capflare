// The same read-only, keyless feed runs in the browser, desktop app and worker.
import {isFreshQuote} from './freshness.js';
import {freshRanks, rememberRanks, researchLinks} from './attention.js';

const DEX = 'https://api.dexscreener.com';
const JUP = 'https://api.jup.ag/tokens/v2';
const GECKO = 'https://api.geckoterminal.com/api/v2/networks';
const PUMP = 'https://pumpdata.fun';
const PERIODS = ['m5', 'h1', 'h6', 'h24'];
const imageHosts = new Set(['cdn.dexscreener.com', 'static.datapi.jup.ag', 'coin-images.coingecko.com']);
const minute = 60_000;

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
    boosted: asset.boosted || (pair.boosts?.active == null ? null : pair.boosts.active > 0)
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

// Discovery and priority requests share per-session budgets. GeckoTerminal
// leaves six calls/minute for charts and one spare. Smooth Jupiter's 30
// requests/minute across ten-second windows. Reserve a priority request by
// polling three lists and one audit batch. Shared IPs can throttle earlier.
function budget(limit, interval = minute) {
  let until = 0, times = [];
  return {
    take(now) {
      times = times.filter(t => now - t < interval);
      if (now < until || times.length >= limit) return false;
      times.push(now);
      return true;
    },
    backoff(response) {
      const header = response.headers?.get('retry-after');
      const now = Date.now();
      const delay = Number(header) * 1000 || Date.parse(header) - now;
      until = Math.max(until, now + (delay > 0 ? delay : interval));
    }
  };
}

export function createMarketFeed() {
  const state = {
    geckoDiscovery: new Map(), jupiterDiscovery: new Map(), launches: new Map(), attention: new Map(),
    limits: {
      'GeckoTerminal': budget(3), Jupiter: budget(5, 10_000),
      'DEX Screener': budget(300), profiles: budget(60), 'pumpdata.fun': budget(8)
    }
  };
  return {
    // Watchlist addresses remain quotable after leaving discovery lists.
    fetchMarkets: (options = {}) => scan(options, true, state),
    // Re-price requested contracts only. Never recycle old prices.
    fetchFastQuotes: (options = {}) => scan(options, false, state)
  };
}

export const {fetchMarkets, fetchFastQuotes} = createMarketFeed();

async function scan({ watchlist = [], signal, extra = [], checkPrices = false, previous = [] },
    discoverMarkets, {geckoDiscovery, jupiterDiscovery, launches, attention, limits}) {
  signal?.throwIfAborted();
  const sources = new Set();
  const warnings = new Set();
  const assets = new Map();
  const alternatives = new Map();
  const quotes = new Map();
  const geckoPools = new Map();
  const newListings = new Set();
  const ranks = new Map();
  const profiles = new Map();

  function rank(id, source, window, position, at, pairAddress) {
    if (!ranks.has(id)) ranks.set(id, []);
    ranks.get(id).push({ source, window, rank: position, at, pairAddress });
  }

  function links(id, items, fromGecko = false) {
    if (!Array.isArray(items) || !items.length) return;
    const checked = researchLinks({attention: {links: items}})
      .filter(link => fromGecko || link.label !== 'CoinGecko');
    if (checked.length) profiles.set(id, [...(profiles.get(id) || []), ...checked]);
  }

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
    const limit = provider === 'DEX Screener' && !url.startsWith(DEX + '/tokens/v1/')
      ? limits.profiles : limits[provider];
    try {
      if (!limit.take(Date.now())) throw new Error('Request budget reached');
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await fetch(url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        cache: 'no-store',
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
      });
      if (response.status === 429) limit.backoff(response);
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const at=responseTime(response);
      accept(await response.json(),at);
      sources.add(provider);
    } catch {
      signal?.throwIfAborted();
      warnings.add(provider + ' coverage is limited.');
    }
  }

  async function gecko(chain, refresh = true) {
    // Keep the original rank time on a cached identity. A repeat scan still
    // needs a new quote, and never reuses old pool prices or trading totals.
    const cached = geckoDiscovery.get(chain);
    if (!refresh || (cached && Date.now() - cached.time < minute)) {
      if (!cached || Date.now() - cached.time > 3 * minute) return;
      for (const item of cached.assets) {
        const asset = add(item.chain, item.address, item.image);
        if (item.position) rank(asset.id, 'GeckoTerminal', '1h', item.position, cached.at, item.pairAddress);
        links(asset.id, item.links, true);
      }
      sources.add('GeckoTerminal');
      return;
    }
    const isNew = chain === 'new';
    const url = GECKO + (isNew ? '/new_pools?include=base_token' :
      '/' + chain + '/trending_pools?duration=1h&include=base_token');
    const time = Date.now();
    await request('GeckoTerminal', url, (data,at) => {
      const tokens = new Map(list(data.included).map(item => [item?.id, item?.attributes]));
      const entries = [];
      for (const [index, pool] of list(data.data).slice(0, 20).entries()) {
        const id = pool?.relationships?.base_token?.data?.id;
        const token = tokens.get(id);
        const network = isNew ? pool?.relationships?.network?.data?.id : chain;
        if (!network || !token?.address || id !== network + '_' + token.address) continue;
        const canonical = ({ eth:'ethereum', polygon_pos:'polygon', avax:'avalanche' })[network] || network;
        const asset = add(canonical, token?.address, token?.image_url);
        if (!asset) continue;
        const item = { chain: asset.chain, address: asset.address, image: asset.image };
        entries.push(item);
        if (/^[a-z0-9-]{1,100}$/.test(token.coingecko_coin_id || '')) {
          item.links = [{url: 'https://www.coingecko.com/en/coins/' + token.coingecko_coin_id}];
          links(asset.id, item.links, true);
        }
        if (isNew) newListings.add(asset.id);
        if (!pool.attributes) continue;
        const fallback = fromGecko(asset, token, pool);
        if (fallback) fallback.priceAt=at;
        keepDeepest(alternatives, fallback);
        if (!fallback?.pairAddress || !current(fallback)) continue;
        if (!isNew) {
          item.position = index + 1;
          item.pairAddress = fallback.pairAddress;
          rank(asset.id, 'GeckoTerminal', '1h', item.position, at, item.pairAddress);
        }
        const flow = pool.attributes.transactions?.m5;
        geckoPools.set(asset.id + ':' + fallback.pairAddress, {
          at, traders: amount(flow?.unique_traders), buyers: amount(flow?.buyers), sellers: amount(flow?.sellers)
        });
      }
      geckoDiscovery.set(chain, { time, at, assets: entries });
    });
  }

  // Poll the Solana trend and recent Jupiter lists on each full scan.
  // Alternate the two supplementary lists. Bring their last identities,
  // never their old audit totals or quotes, into the next DEX batch.
  async function jupiter(category, refresh = true) {
    const cached = jupiterDiscovery.get(category);
    if (!refresh || (cached && Date.now() - cached.time < 10_000)) {
      if (!cached || Date.now() - cached.time > 3 * minute) return;
      for (const entry of cached.assets) {
        const asset = add('solana', entry.address, entry.image);
        if (entry.position) rank(asset.id, 'Jupiter', '5m', entry.position, cached.at);
      }
      sources.add('Jupiter');
      return;
    }
    const path = category + (category === 'recent' ? '' : '/5m?limit=100');
    await request('Jupiter', JUP + '/' + path, (data, at) => {
      const entries = [];
      for (const [index, t] of list(data).slice(0, 100).entries()) {
        const key = identity('solana', t?.id);
        if (!key) continue;
        // Preserve public positions before applying our market cap filter.
        const position = category === 'toptrending' ? index + 1 : null;
        if (position) rank(key.id, 'Jupiter', '5m', position, at);
        if (t.mcap > 10_000_000) continue;
        const asset = add('solana', t.id, t.icon);
        entries.push({address: asset.address, image: asset.image, position});
        if (category === 'recent') newListings.add(asset.id);
        const candidate = fromJupiter(asset, t, at);
        if (candidate && alternatives.get(asset.id)?.source === 'Jupiter') alternatives.set(asset.id, candidate);
        else keepDeepest(alternatives, candidate);
      }
      jupiterDiscovery.set(category, {time: Date.now(), at, assets: entries});
    });
  }

  // Solana trades on every poll. Rotate the other four discovery lists
  // in pairs so a normal session sees all networks across two scans.
  const rotation = Math.floor(Date.now() / minute) % 2;
  const discover = !discoverMarkets ? [] : [
    ...['token-profiles/latest', 'token-profiles/recent-updates', 'community-takeovers/latest',
      'token-boosts/latest', 'token-boosts/top', 'ads/latest'].map(path =>
      request('DEX Screener', DEX + '/' + path + '/v1', data => {
        for (const t of list(data).slice(0, 100)) {
          // This list can span several days. Count a placement in the last
          // day as promotion, never as evidence of public interest.
          const ad = path === 'ads/latest';
          if (ad) {
            const age = Date.now() - Date.parse(t?.date);
            if (!(age >= 0 && age < 24 * 60 * minute)) continue;
          }
          const asset = add(t?.chainId, t?.tokenAddress, t?.icon, ad || path.startsWith('token-boosts'));
          if (asset) links(asset.id, t?.links);
        }
      })
    ),
    jupiter('toptrending'), jupiter('recent'),
    jupiter('toptraded', rotation === 0), jupiter('toporganicscore', rotation === 1),
    gecko('solana'), gecko('eth', rotation === 0), gecko('new', rotation === 0),
    gecko('base', rotation === 1), gecko('bsc', rotation === 1),
    request('pumpdata.fun', PUMP + '/graduations/since.json', data => {
      for (const t of list(data.graduations)) {
        const asset = add('solana', t?.mint);
        if (asset) newListings.add(asset.id);
      }
    }),
    request('pumpdata.fun', PUMP + '/trending.json?window=1h&limit=50', (data, at) => {
      // Only "hot" ranks the full eligible cohort by net SOL inflow.
      // The new lane is for discovery and must not produce another vote.
      for (const t of list(data.new).slice(0, 50)) {
        const asset = add('solana', t?.mint);
        if (asset) newListings.add(asset.id);
      }
      const asOf = Date.parse(data.as_of);
      for (const [index, t] of list(data.hot).slice(0, 50).entries()) {
        const asset = add('solana', t?.mint);
        if (asset && data.window === '1h' && data.window_complete === true &&
            asOf <= Date.now() && positive(t.net_sol)) {
          rank(asset.id, 'pumpdata.fun', '1h', index + 1, Math.min(at, asOf));
        }
      }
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
          if (row) {
            links(key.id, pair.info?.socials);
            row.priceAt=at;
          }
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
  for (const [id, item] of attention) {
    if (fetchedAt - item.at > 3 * minute) attention.delete(id);
  }
  const baseline = new Map(previous.map(item => [item.id, item]));
  for (const [id, token] of alternatives) {
    const primary=quotes.get(id);
    if (!primary || (!current(primary,fetchedAt) && current(token,fetchedAt))) quotes.set(id, token);
  }
  for (const [id, token] of quotes) {
    const asset = assets.get(id);
    token.image ||= asset.image;
    if (asset.boosted) token.boosted = true;
    if (asset.jupiter) token.jupiter = asset.jupiter;
    if (token.source==='Jupiter') delete token.reference;
    else if (asset.reference) token.reference=asset.reference;
    else if (token.source==='DEX Screener' && alternatives.get(id)?.source==='GeckoTerminal') {
      const other=alternatives.get(id);
      token.reference={source:other.source,price:other.price,at:other.priceAt};
    }
    const flow = geckoPools.get(id + ':' + token.pairAddress);
    if (flow) token.gecko = flow;
    // A fast poll can refresh a quote or its social links without renewing
    // attention timestamps. A full scan drops ranks that left their lists.
    const saved = attention.get(id) || baseline.get(id);
    if (!discoverMarkets && saved?.boosted && fetchedAt - saved.at <= 3 * minute) token.boosted = true;
    const raw = {
      ranks: discoverMarkets ? ranks.get(id) : saved?.attention?.ranks,
      links: [...(profiles.get(id) || []), ...(discoverMarkets ? [] : saved?.attention?.links || [])]
    };
    token.attention = raw;
    const currentRanks = discoverMarkets ? rememberRanks(token, saved, fetchedAt) : freshRanks(token, fetchedAt);
    const checked = researchLinks(token);
    if (currentRanks.length || checked.length) token.attention = {ranks: currentRanks, links: checked};
    else delete token.attention;
    if (discoverMarkets) {
      if (token.attention || token.boosted) {
        attention.set(id, {
          id, pairAddress: token.pairAddress, at: fetchedAt, attention: token.attention, boosted: token.boosted
        });
      }
      else attention.delete(id);
    }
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
