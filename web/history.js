// Public API limits (per IP) are shared with other tabs and devices.
// GeckoTerminal documents ~10 requests/min, including discovery. Use up to
// 6/min here. pumpdata.fun allows one scan at once and 300 keyless scans/day.
// https://api.geckoterminal.com/docs/index.html  https://pumpdata.fun/openapi.json
const minute = 60_000
const intraday = { interval: 1, limit: 360 }
const day = { interval: 5, limit: 288 }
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
const cache = new Map()
let pumpQueue = Promise.resolve()

async function request(url, provider, signal) {
  signal?.throwIfAborted()
  const now = Date.now()
  provider.requests = provider.requests.filter(t => now - t < minute)
  if (now < provider.resume || provider.requests.length >= provider.limit) return null
  provider.requests.push(now)
  try {
    const timeout = AbortSignal.timeout(provider === gecko ? 4500 : 8000)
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

function closes(rows, unit, { interval, limit }, rate = 1) {
  if (!Array.isArray(rows) || !Number.isFinite(rate) || rate <= 0) return []
  const now = Date.now()
  const windowSize = interval * limit * minute
  const points = new Map()
  for (const row of rows) {
    if (!Array.isArray(row) || !Number.isFinite(row[0]) || !Number.isFinite(row[4])) continue
    // Both APIs timestamp candle opens. Chart the close at the interval end.
    const time = row[0] * unit + interval * minute
    const price = row[4] * rate
    if (time > now - windowSize && time <= now && price > 0 && Number.isFinite(price)) {
      points.set(time, { time, price })
    }
  }
  return [...points.values()].sort((a, b) => a.time - b.time)
}

async function poolHistory({ chain, pairAddress, address }, range, signal) {
  const network = networks.get(chain)
  if (!network || typeof pairAddress !== 'string' || !/^[a-zA-Z0-9]{10,100}$/.test(pairAddress)) return []
  // Specify the token to avoid silently plotting the other side of the pool.
  const url = `https://api.geckoterminal.com/api/v2/networks/${network}/pools/${pairAddress}/ohlcv/minute?aggregate=${range.interval}&limit=${range.limit}&currency=usd&token=${address}`
  const result = await request(url, gecko, signal)
  const canonical = value => /^0x/i.test(value) ? String(value).toLowerCase() : value
  const sides = [result?.meta?.base?.address, result?.meta?.quote?.address]
  if (!sides.some(side => side && canonical(side) === canonical(address))) return []
  const points = closes(result.data?.attributes?.ohlcv_list, 1000, range)
  return Object.assign(points, { source: 'GeckoTerminal', estimated: false })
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
    rows.push(...result.candles)
    to = from
  }
  // The backup feed reports real token/SOL candles plus one current SOL/USD
  // quote. Keep the conversion visible, as it excludes historic SOL/USD drift.
  const points = closes(rows, 1, range, rate)
  return Object.assign(points, { source: 'pumpdata.fun (at current SOL/USD)', estimated: true })
}

/**
 * Up to 6h of completed one-minute closes, or five-minute closes when hours=24.
 * Results are oldest first with gaps preserved.
 * Returns [{time: epoch milliseconds, price: USD}, ...] or [] when unavailable.
 * On success the array has .source (credit this in the UI) and .estimated
 * (true for USD converted at a single SOL/USD reference price). Caller aborts
 * reject. Results stay in memory for one minute. Prefer just the first three
 * cards every few minutes plus user-requested details, not the full table.
 */
export async function fetchHistory(token, { signal, hours = 6, geckoOnly = false } = {}) {
  signal?.throwIfAborted()
  if (typeof token?.address !== 'string' || !/^[a-zA-Z0-9]{10,100}$/.test(token.address)) return []
  const range = hours === 24 ? day : intraday
  const key = `${token.chain}:${token.address}:${token.pairAddress}:${range.interval}`
  const now = Date.now()
  for (const [id, entry] of cache) if (entry.expires <= now) cache.delete(id)
  if (cache.has(key)) return cache.get(key).points

  let points = await poolHistory(token, range, signal)
  const isPump = token.chain === 'solana' && (token.address.endsWith('pump') ||
    ['pumpfun', 'pumpswap'].includes(token.dex))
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
