// Public API limits (per IP) are shared with other tabs and devices.
// GeckoTerminal documents ~10 requests/min, including discovery. Use up to
// 6/min here. pumpdata.fun allows one scan at once and 300 keyless scans/day.
// Meteora DAMM v2 allows 10/s. Only use it for direct, on-demand backfill.
// https://api.geckoterminal.com/docs/index.html  https://pumpdata.fun/openapi.json
// https://damm-v2.datapi.meteora.ag/api-docs/openapi.json
const minute = 60_000
const intraday = { interval: 1, limit: 360 }
const day = { interval: 5, limit: 288 }
const meteoraIntraday = { interval: 5, limit: 72 }
const wrappedSol = 'So11111111111111111111111111111111111111112'
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const networks = new Map(Object.entries({
  ethereum: 'eth', solana: 'solana', base: 'base', bsc: 'bsc',
  polygon: 'polygon_pos', arbitrum: 'arbitrum', optimism: 'optimism',
  avalanche: 'avax', avax: 'avax', sonic: 'sonic', robinhood: 'robinhood',
  monad: 'monad', hyperevm: 'hyperevm', unichain: 'unichain', sui: 'sui-network',
  tron: 'tron', pulsechain: 'pulsechain', zksync: 'zksync', linea: 'linea',
  fantom: 'ftm', cronos: 'cro', scroll: 'scroll', mantle: 'mantle', celo: 'celo',
  abstract: 'abstract', berachain: 'berachain', megaeth: 'megaeth', worldchain: 'world-chain',
}))
const gecko = { limit: 6, requests: [], resume: 0 }
const pump = { limit: 5, requests: [], resume: 0 }
const meteora = { limit: 10, requests: [], resume: 0 }
const meteoraPages = new Map()
const cache = new Map()
let pumpQueue = Promise.resolve()

async function request(url, provider, signal) {
  signal?.throwIfAborted()
  const now = Date.now()
  provider.requests = provider.requests.filter(t => now - t < minute)
  if (now < provider.resume || provider.requests.length >= provider.limit) return null
  provider.requests.push(now)
  try {
    const timeout = AbortSignal.timeout(provider === pump ? 8000 : 4500)
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    })
    if (response.ok) return await response.json()
    if (response.status === 429 || response.status === 503) {
      const wait = Number(response.headers.get('retry-after')) * 1000
      const error = await response.json().catch(() => ({}))
      provider.resume = Date.now() + Math.max(minute, wait || 0, Number(error?.retryAfterMs) || 0)
    }
  } catch {
    // Chart outages should not affect the scanner. Propagate explicit cancellation.
    signal?.throwIfAborted()
  }
  return null
}

function closes(rows, unit, { interval, limit }, rate = 1, volumeIndex = 5) {
  if (!Array.isArray(rows) || !Number.isFinite(rate) || rate <= 0) return []
  const now = Date.now()
  const windowSize = interval * limit * minute
  const points = new Map()
  for (const row of rows) {
    if (!Array.isArray(row) || !Number.isSafeInteger(row[0]) || !Number.isFinite(row[4])) continue
    // All feeds timestamp candle opens. Chart the close at the interval end.
    const time = row[0] * unit + interval * minute
    const price = row[4] * rate
    const volume = row[volumeIndex]
    // Some sources repeat the prior close in buckets without any swaps.
    if (time % (interval * minute) !== 0 ||
        (volume != null && (!Number.isFinite(volume) || volume <= 0)) ||
        (volumeIndex === 6 && row[5] != null && (!Number.isFinite(row[5]) || row[5] <= 0))) continue
    if (time > now - windowSize && time <= now && price > 0 && Number.isFinite(price)) {
      const point = { time, price }
      const [, open, high, low, close] = row
      if ([open, high, low].every(Number.isFinite) && low > 0 &&
          low <= Math.min(open, close) && high >= Math.max(open, close) &&
          Number.isFinite(high * rate)) {
        Object.assign(point, { open: open * rate, high: high * rate, low: low * rate })
      }
      if (Number.isFinite(volume) && volume > 0) point.volume = volume
      points.set(time, point)
    }
  }
  return Object.assign([...points.values()].sort((a, b) => a.time - b.time), {
    intervalMs: interval * minute,
  })
}

async function poolHistory({ chain, pairAddress, address }, range, signal) {
  const network = networks.get(chain)
  if (!network || typeof pairAddress !== 'string' || !/^[a-zA-Z0-9]{10,100}$/.test(pairAddress)) return []
  // Specify the token to avoid silently plotting the other side of the pool.
  const url = `https://api.geckoterminal.com/api/v2/networks/${network}/pools/${pairAddress}/ohlcv/minute?aggregate=${range.interval}&limit=${range.limit}&currency=usd&token=${address}&include_empty_intervals=true`
  const result = await request(url, gecko, signal)
  const canonical = value => /^0x/i.test(value) ? String(value).toLowerCase() : value
  const sides = [result?.meta?.base?.address, result?.meta?.quote?.address]
  if (!sides.some(side => side && canonical(side) === canonical(address))) return []
  const pool = result.meta.pool?.address
  if (pool != null && canonical(pool) !== canonical(pairAddress)) return []
  const rows = result.data?.attributes?.ohlcv_list
  const points = closes(rows, 1000, range)
  // The provider can explicitly confirm a minute with no trades. Keep its
  // carried close separate from swaps, OHLC bars, baselines and training.
  if (Array.isArray(rows)) {
    const quiet = rows.filter(r => Array.isArray(r) && r[5] === 0 &&
      r[1] === r[4] && r[2] === r[4] && r[3] === r[4])
    const active = new Set(points.map(p => p.time))
    points.idle = closes(quiet.map(r => r.slice(0, 5)), 1000, range)
      .filter(p => !active.has(p.time)).map(({time,price}) => ({time,price}))
  }
  return Object.assign(points, { source: 'GeckoTerminal', estimated: false, pairAddress })
}

async function pumpHistory(address, range, signal) {
  const step = range.interval * minute
  let to = Math.floor(Date.now() / step) * step / 1000
  // pumpdata.fun limits five-minute candles to twelve hours per scan.
  const pages = range === day ? 2 : 1
  const limit = range.limit / pages
  let rate = null
  const rows = []
  for (let i = 0; i < pages; i++) {
    const from = to - limit * step / 1000
    const res = range.interval + 'm'
    const url = `https://pumpdata.fun/candles/${address}.json?res=${res}&from=${from}&to=${to}&limit=${limit}`
    const result = await request(url, pump, signal)
    if (result?.mint !== address || result.quote !== 'SOL' || result.res !== res ||
        !Array.isArray(result.candles)) break
    if (!i) rate = result.sol_usd ?? null
    for (const row of result.candles) {
      if (Array.isArray(row) && row[0] >= from * 1000 && row[0] < to * 1000) rows.push(row)
    }
    to = from
  }
  // The backup feed reports real token/SOL candles plus one current SOL/USD
  // quote. Keep the conversion visible, as it excludes historic SOL/USD drift.
  // Column 5 is the SOL amount. Column 6 is the provider's USD volume.
  const points = closes(rows, 1, range, rate, 6)
  return Object.assign(points, { source: 'pumpdata.fun (token trades, ≈ USD at current SOL/USD)', estimated: true, solRate: rate })
}

async function meteoraHistory({ address, pairAddress }, range, signal) {
  // Dexscreener groups multiple Meteora programs together. Only accept a
  // verified DAMM v2 pool with the requested mint priced in SOL or USDC.
  if (typeof pairAddress !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pairAddress)) return []
  // Reuse pool metadata and the latest page if a user toggles 6h / 24h.
  const now = Date.now()
  for (const [key, entry] of meteoraPages) if (entry.expires <= now) meteoraPages.delete(key)
  const url = `https://damm-v2.datapi.meteora.ag/pools/${pairAddress}`
  const pool = meteoraPages.get(url)?.value ?? await request(url, meteora, signal)
  if (pool?.address !== pairAddress || pool.token_x?.address !== address) return []
  const quote = pool.token_y
  if (![wrappedSol, usdc].includes(quote?.address) || !Number.isFinite(quote.price) || quote.price <= 0) return []
  // Check simultaneous market references, never the historical candles.
  // A large unit/quote discrepancy would create jumps at archive boundaries.
  const usd = pool.token_x.price
  if (Number.isFinite(usd) && usd > 0 && Number.isFinite(pool.current_price)) {
    const ratio = pool.current_price * quote.price / usd
    if (ratio < 0.5 || ratio > 2) return []
  }
  if (!meteoraPages.has(url)) meteoraPages.set(url, { value: pool, expires: now + minute })

  // The smallest interval is five minutes. Request up to six hours per
  // page, newest first, with inclusive UNIX-second bounds on candle opens.
  const bars = range === day ? day : meteoraIntraday
  const step = bars.interval * minute / 1000
  let to = Math.floor(Date.now() / (step * 1000)) * step - step
  const rows = []
  for (let remaining = bars.limit; remaining > 0; remaining -= meteoraIntraday.limit) {
    const from = to - (meteoraIntraday.limit - 1) * step
    signal?.throwIfAborted()
    const pageUrl = `${url}/ohlcv?timeframe=5m&start_time=${from}&end_time=${to}`
    const page = meteoraPages.get(pageUrl)?.value ?? await request(pageUrl, meteora, signal)
    if (page?.timeframe !== '5m' || !Array.isArray(page.data)) break
    if (!meteoraPages.has(pageUrl)) meteoraPages.set(pageUrl, { value: page, expires: now + minute })
    for (const bar of page.data) {
      if (!Number.isFinite(bar?.volume) || bar.volume <= 0 || bar.timestamp < from || bar.timestamp > to) continue
      rows.push([bar.timestamp, bar.open, bar.high, bar.low, bar.close, bar.volume])
    }
    to = from - step
  }
  const currency = quote.address === wrappedSol ? 'SOL' : 'USDC'
  return Object.assign(closes(rows, 1000, bars, quote.price), {
    source: `Meteora DAMM v2 (≈ USD at current ${currency}/USD)`, estimated: true, pairAddress,
    solRate: quote.address === wrappedSol ? quote.price : null,
  })
}

/**
 * Up to 6h of completed one-minute closes, or five-minute closes when hours=24.
 * Meteora backfill uses five-minute bars for both windows.
 * Results are oldest first with gaps preserved or [] when unavailable.
 * Each point has time (close, epoch ms) and price (close, USD), plus optional
 * open, high, low, and volume in USD when supplied by the provider.
 * On success the array has .intervalMs, .source (credit this in the UI) and
 * .estimated (true for USD converted at a single reference price). Caller aborts
 * reject. Results stay in memory for one minute. Reserve provider calls for
 * user-requested details. Scanner previews use collected quotes.
 */
export async function fetchHistory(token, { signal, hours = 6, geckoOnly = false } = {}) {
  signal?.throwIfAborted()
  if (typeof token?.address !== 'string' || !/^[a-zA-Z0-9]{10,100}$/.test(token.address)) return []
  const range = hours === 24 ? day : intraday
  const key = `${token.chain}:${token.address}:${token.pairAddress}:${token.dex}:${range.interval}`
  const now = Date.now()
  for (const [id, entry] of cache) if (entry.expires <= now) cache.delete(id)
  const cached = cache.get(key)?.points
  if (cached && (!geckoOnly || cached.source === 'GeckoTerminal')) return cached

  let points = await poolHistory(token, range, signal)
  if (points.length < 2 && !geckoOnly && token.chain === 'solana' && token.dex === 'meteora') {
    points = await meteoraHistory(token, range, signal)
  }
  // A pump suffix identifies the launch venue. A token may now trade in
  // an entirely different pool. Never substitute that other venue's bars.
  const isPump = token.chain === 'solana' && (['pumpfun', 'pumpswap'].includes(token.dex) ||
    (token.address.endsWith('pump') && (!token.pairAddress || !token.dex)))
  if (points.length < 2 && isPump && !geckoOnly) {
    // The provider rejects concurrent requests from the same client.
    const pending = pumpQueue.then(() => pumpHistory(token.address, range, signal))
    pumpQueue = pending.catch(() => {})
    points = await pending
  }
  signal?.throwIfAborted()
  if (points.length < 2) return []
  cache.set(key, { points, expires: now + minute })
  return points
}
