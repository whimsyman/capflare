// Public API limits (per IP) are shared with other tabs and devices.
// GeckoTerminal documents ~10 requests/min, including discovery. Use up to
// 6/min here. pumpdata.fun allows one scan at once and 300 keyless scans/day.
// https://api.geckoterminal.com/docs/index.html  https://pumpdata.fun/openapi.json
const minute = 60_000
const windowSize = 360 * minute
const networks = new Map(Object.entries({
  ethereum: 'eth', solana: 'solana', base: 'base', bsc: 'bsc',
  polygon: 'polygon_pos', arbitrum: 'arbitrum', optimism: 'optimism',
  avalanche: 'avax', avax: 'avax', sonic: 'sonic',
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

function closes(rows, unit, rate = 1) {
  if (!Array.isArray(rows) || !Number.isFinite(rate) || rate <= 0) return []
  const now = Date.now()
  const points = new Map()
  for (const row of rows) {
    if (!Array.isArray(row) || !Number.isFinite(row[0]) || !Number.isFinite(row[4])) continue
    // Both APIs timestamp candle opens. Chart the close at the end of its minute.
    const time = row[0] * unit + minute
    const price = row[4] * rate
    if (time > now - windowSize && time <= now && price > 0 && Number.isFinite(price)) {
      points.set(time, { time, price })
    }
  }
  return [...points.values()].sort((a, b) => a.time - b.time)
}

async function poolHistory({ chain, pairAddress, address }, signal) {
  const network = networks.get(chain)
  if (!network || typeof pairAddress !== 'string' || !/^[a-zA-Z0-9]{10,100}$/.test(pairAddress)) return []
  // Specify the token to avoid silently plotting the other side of the pool.
  const url = `https://api.geckoterminal.com/api/v2/networks/${network}/pools/${pairAddress}/ohlcv/minute?aggregate=1&limit=360&currency=usd&token=${address}`
  const result = await request(url, gecko, signal)
  const canonical = value => chain === 'solana' ? value : String(value).toLowerCase()
  const sides = [result?.meta?.base?.address, result?.meta?.quote?.address]
  if (!sides.some(side => side && canonical(side) === canonical(address))) return []
  const points = closes(result.data?.attributes?.ohlcv_list, 1000)
  return Object.assign(points, { source: 'GeckoTerminal', estimated: false })
}

async function pumpHistory(address, signal) {
  const from = Math.floor((Date.now() - windowSize) / minute) * 60
  const url = `https://pumpdata.fun/candles/${address}.json?res=1m&from=${from}&limit=360`
  const result = await request(url, pump, signal)
  if (result?.mint !== address || result.quote !== 'SOL' || result.res !== '1m') return []
  // The backup feed reports real token/SOL candles plus one current SOL/USD
  // quote. Keep the conversion visible, as it excludes historic SOL/USD drift.
  const points = closes(result.candles, 1, result.sol_usd ?? null)
  return Object.assign(points, { source: 'pumpdata.fun (at current SOL/USD)', estimated: true })
}

/**
 * Up to 6 hours of completed one-minute closes, oldest first, gaps preserved.
 * Returns [{time: epoch milliseconds, price: USD}, ...] or [] when unavailable.
 * On success the array has .source (credit this in the UI) and .estimated
 * (true for USD converted at a single SOL/USD reference price). Caller aborts
 * reject. Results stay in memory for one minute. Prefer just the first three
 * cards every few minutes plus user-requested details, not the full table.
 */
export async function fetchHistory(token, { signal } = {}) {
  signal?.throwIfAborted()
  if (typeof token?.address !== 'string' || !/^[a-zA-Z0-9]{10,100}$/.test(token.address)) return []
  const key = `${token.chain}:${token.address}:${token.pairAddress}`
  const now = Date.now()
  for (const [id, entry] of cache) if (entry.expires <= now) cache.delete(id)
  if (cache.has(key)) return cache.get(key).points

  let points = await poolHistory(token, signal)
  const isPump = token.chain === 'solana' && (token.address.endsWith('pump') ||
    ['pumpfun', 'pumpswap'].includes(token.dex))
  if (points.length < 2 && isPump) {
    // The provider rejects concurrent requests from the same client.
    const pending = pumpQueue.then(() => pumpHistory(token.address, signal))
    pumpQueue = pending.catch(() => {})
    points = await pending
  }
  signal?.throwIfAborted()
  if (points.length < 2) return []
  cache.set(key, { points, expires: now + minute })
  return points
}
