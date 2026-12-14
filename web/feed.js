// The same read-only, keyless feed runs in a browser and the desktop app.
const DEX = 'https://api.dexscreener.com';
const JUP = 'https://api.jup.ag/tokens/v2';
const GECKO = 'https://api.geckoterminal.com/api/v2/networks';
const PUMP = 'https://pumpdata.fun';
const PERIODS = ['m5', 'h1', 'h6', 'h24'];
const imageHosts = new Set(['cdn.dexscreener.com', 'static.datapi.jup.ag', 'coin-images.coingecko.com']);
const geckoDiscovery = new Map();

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

function fromJupiter(asset, token) {
  const stats = { m5: token.stats5m, h1: token.stats1h, h6: token.stats6h, h24: token.stats24h };
  // Attach these optional token-level indicators to DEX quotes too. Absence
  // of a Jupiter rating must remain distinct from a low or zero rating.
  asset.jupiter = {
    holders: amount(token.holderCount),
    topHoldersPercentage: amount(token.audit?.topHoldersPercentage),
    isSus: token.audit?.isSus === true,
    organicScore: amount(token.organicScore),
    organicScoreLabel: ['low', 'medium', 'high'].includes(token.organicScoreLabel)
      ? token.organicScoreLabel : null
  };
  return quote(asset, {
    baseToken: token, priceUsd: token.usdPrice, marketCap: token.mcap,
    fdv: token.fdv, liquidity: { usd: token.liquidity },
    pairCreatedAt: Date.parse(token.firstPool?.createdAt),
    // Jupiter reports token-wide activity. The first pool may no longer be active.
    priceChange: periods(key => stats[key]?.priceChange),
    volume: periods(key => {
      const buy = amount(stats[key]?.buyVolume);
      const sell = amount(stats[key]?.sellVolume);
      return buy === null || sell === null ? null : buy + sell;
    }),
    txns: Object.fromEntries(PERIODS.map(key => [key, {
      buys: stats[key]?.numBuys, sells: stats[key]?.numSells
    }]))
  }, 'Jupiter');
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
  const current = map.get(token.id);
  if (!current || (token.liquidity ?? -1) > (current.liquidity ?? -1)) map.set(token.id, token);
}

function list(items) {
  if (!Array.isArray(items)) throw new Error('Invalid discovery response');
  return items;
}

/** Fetch one complete scan. Pass saved { chain, address } entries to keep
 * following their quotes when they leave the public discovery lists. */
export async function fetchMarkets({ watchlist = [], signal } = {}) {
  signal?.throwIfAborted();
  const sources = new Set();
  const warnings = new Set();
  const assets = new Map();
  const alternatives = new Map();
  const quotes = new Map();

  function add(chain, address, icon, boosted) {
    const key = identity(chain, address);
    if (!key) return null;
    const asset = assets.get(key.id) || key;
    asset.image ||= imageURL(icon);
    if (boosted) asset.boosted = true;
    assets.set(key.id, asset);
    return asset;
  }

  async function request(provider, url, accept) {
    try {
      const timeout = AbortSignal.timeout(4200);
      const response = await fetch(url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      accept(await response.json());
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
    const url = GECKO + '/' + chain + '/trending_pools?duration=1h&include=base_token';
    const time = Date.now();
    await request('GeckoTerminal', url, data => {
      const tokens = new Map(list(data.included).map(item => [item.id, item.attributes]));
      const entries = [];
      for (const pool of list(data.data)) {
        const token = tokens.get(pool?.relationships?.base_token?.data?.id);
        const asset = add(chain === 'eth' ? 'ethereum' : chain, token?.address, token?.image_url);
        if (!asset) continue;
        entries.push(asset);
        if (pool.attributes) keepDeepest(alternatives, fromGecko(asset, token, pool));
      }
      if (entries.length) geckoDiscovery.set(chain, { time, assets: entries });
    });
  }

  const discover = [
    ...['token-profiles/latest', 'token-profiles/recent-updates', 'community-takeovers/latest',
      'token-boosts/latest', 'token-boosts/top'].map(path =>
      request('DEX Screener', DEX + '/' + path + '/v1', data => {
        for (const t of list(data)) add(t?.chainId, t?.tokenAddress, t?.icon, path.startsWith('token-boosts'));
      })
    ),
    ...['toptrending', 'toptraded'].map(category =>
      request('Jupiter', JUP + '/' + category + '/5m?limit=100', data => {
        for (const t of list(data)) {
          if (t?.mcap > 10_000_000) continue;
          const asset = add('solana', t?.id, t?.icon);
          if (asset) keepDeepest(alternatives, fromJupiter(asset, t));
        }
      })
    ),
    ...['eth', 'bsc', 'base'].map(gecko),
    request('pumpdata.fun', PUMP + '/graduations/since.json', data => {
      for (const t of list(data.graduations)) add('solana', t?.mint);
    }),
    request('pumpdata.fun', PUMP + '/trending.json?window=1h', data => {
      for (const t of [...list(data.new), ...list(data.hot)]) add('solana', t?.mint);
    })
  ];

  await Promise.all(discover);
  // Give newly discovered candidates the first slots in the optional
  // Jupiter audit batch. Every saved address still gets a DEX lookup.
  for (const item of watchlist) add(item?.chain, item?.address, item?.image);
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
      batches.push(request('DEX Screener', DEX + '/tokens/v1/' + chain + '/' + chunk.join(','), data => {
        for (const pair of list(data)) {
          const key = identity(pair?.chainId, pair?.baseToken?.address);
          if (key?.chain !== chain || !chunk.includes(key.address)) continue;
          keepDeepest(quotes, quote(assets.get(key.id), pair, 'DEX Screener'));
        }
      }));
    }
  }
  // One extra bulk request covers recent graduates and promoted Solana
  // tokens that do not appear in Jupiter's trending and volume lists.
  const lookups = (groups.get('solana') || []).filter(address =>
    !assets.get('solana:' + address).jupiter && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)
  ).slice(0, 100);
  if (lookups.length && sources.has('Jupiter')) {
    batches.push(request('Jupiter', JUP + '/search?query=' + lookups.join(','), data => {
      for (const t of list(data)) {
        if (!lookups.includes(t?.id)) continue;
        const asset = add('solana', t.id, t.icon);
        keepDeepest(alternatives, fromJupiter(asset, t));
      }
    }));
  }
  await Promise.all(batches);
  signal?.throwIfAborted();

  for (const [id, token] of alternatives) {
    if (!quotes.has(id)) quotes.set(id, token);
  }
  for (const [id, token] of quotes) {
    const asset = assets.get(id);
    token.image ||= asset.image;
    token.boosted ||= Boolean(asset.boosted);
    if (asset.jupiter) token.jupiter = asset.jupiter;
  }
  if (!quotes.size) throw new Error('No fresh market quotes were available. Please retry in a minute.');
  return {
    tokens: [...quotes.values()].sort((a, b) => a.id.localeCompare(b.id)), fetchedAt: Date.now(),
    sources: [...sources].sort(), warnings: [...warnings].sort()
  };
}
