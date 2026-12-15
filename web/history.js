// Public API limits (per IP) are shared with other tabs and devices.
// GeckoTerminal documents ~10 requests/min, including discovery. Use up to
// 6/min here. pumpdata.fun allows one scan at once and 300 keyless scans/day.
// Meteora DAMM v2 allows 10/s. Only use it for direct, on-demand backfill.
// https://api.geckoterminal.com/docs/index.html  https://pumpdata.fun/openapi.json
// https://damm-v2.datapi.meteora.ag/api-docs/openapi.json
const minute = 60_000
// Allow for scanner quote lag when filtering to a five-minute window.
const seconds = { interval: 1 / 60, limit: 480 }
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
const tradePages = new Map()
const pending = new Map()
let pumpQueue = Promise.resolve()

function request(url, provider, signal) {
  // Range toggles and the short-chart fallback can need the same candles.
  // Share an in-flight response, but isolate independently cancellable reads.
  if (signal || provider !== gecko) return read(url, provider, signal)
  if (!pending.has(url)) {
    pending.set(url, read(url, provider).finally(() => pending.delete(url)))
  }
  return pending.get(url)
}

async function read(url, provider, signal) {
  signal?.throwIfAborted()
  const now = Date.now()
  provider.requests = provider.requests.filter(t => now - t < minute)
  if (now < provider.resume || provider.requests.length >= provider.limit) return null
  provider.requests.push(now)
  try {
    const timeout = AbortSignal.timeout(provider === pump ? 8000 : 4500)
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    })
    if (response.ok) {
      // A response that crossed a bucket boundary in transit cannot certify
      // that bucket. The Date header is not always exposed over CORS.
      const date = Date.parse(response.headers.get('date'))
      const age = Number(response.headers.get('age'))
      const cutoff = Math.min(now, Number.isFinite(date) ? date : now,
        Number.isFinite(age) && age > 0 ? Date.now() - age * 1000 : now)
      return { data: await response.json(), cutoff }
    }
    if (response.status === 429 || response.status === 503) {
      const retry = response.headers.get('retry-after')
      const wait = Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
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

const canonical = value => /^0x/i.test(value) ? String(value).toLowerCase() : value
function poolUrl({ chain, pairAddress }) {
  const network = networks.get(chain)
  if (!network || typeof pairAddress !== 'string' || !/^[a-zA-Z0-9]{10,100}$/.test(pairAddress)) return null
  return `https://api.geckoterminal.com/api/v2/networks/${network}/pools/${pairAddress}`
}

// Pool swaps and one-second bars are ordered by their event/open times.
// Only publish completed intervals. A gap is never a zero-volume OHLC bar.
function aggregate(rows, intervalMs, start, end) {
  const bars = new Map()
  for (const row of rows) {
    const time = (Math.floor(row.time / intervalMs) + 1) * intervalMs
    if (time - intervalMs < start || time > end) continue
    const current = bars.get(time)
    if (!current) bars.set(time, { ...row, time })
    else {
      current.high = Math.max(current.high, row.high)
      current.low = Math.min(current.low, row.low)
      current.price = row.price
      if (current.volume != null && row.volume != null) current.volume += row.volume
      else delete current.volume
    }
  }
  return Object.assign([...bars.values()], { intervalMs })
}

async function swapHistory(token, range, signal) {
  const url = poolUrl(token)
  if (!url) return []
  const { data: result, cutoff: fetched } = await request(url + '/trades', gecko, signal) || {}
  const { chain, pairAddress, address } = token
  const pool = result?.meta?.pool?.address
  if (!Array.isArray(result?.data) || (pool != null && canonical(pool) !== canonical(pairAddress))) return []
  const now = Date.now(), mint = canonical(address), prefix = networks.get(chain) + '_'
  const swaps = new Map()
  // GeckoTerminal sends newest first. Reverse before stable sorting so that
  // swaps in the same block retain their published execution sequence.
  for (const trade of result.data.slice().reverse()) {
    const a = trade?.attributes
    if (trade?.type !== 'trade' || typeof trade.id !== 'string' || !trade.id.startsWith(prefix) ||
        !a || a.is_anomalous || typeof a.block_timestamp !== 'string' ||
        (a.pool_address != null && canonical(a.pool_address) !== canonical(pairAddress))) continue
    const from = canonical(a.from_token_address) === mint
    const to = canonical(a.to_token_address) === mint
    if (from === to) continue
    const time = Date.parse(a.block_timestamp)
    const price = Number(from ? a.price_from_in_usd : a.price_to_in_usd)
    const volume = Number(a.volume_in_usd)
    if (!Number.isFinite(time) || time > now || time < now - 24 * 60 * minute ||
        !Number.isFinite(price) || price <= 0 || !Number.isFinite(volume) || volume <= 0) continue
    swaps.set(trade.id, { time, open: price, high: price, low: price, price, volume })
  }
  if (!swaps.size) return []
  const rows = [...swaps.values()].sort((a, b) => a.time - b.time)
  const step = range === seconds ? 5000 : minute
  // A full page may start partway through a bucket. Exclude that bucket.
  const cutoff = result.data.length >= 300 || result.meta?.next_cursor ? rows[0].time + 1 : 0
  const start = now - range.limit * range.interval * minute
  const points = aggregate(rows, step, Math.max(cutoff, start), fetched)
  // Busy pools rotate through a full trades page within the selected 5m.
  // Retain only earlier completed buckets from the very same pool and mint.
  // Never sum overlapping pages or merge buckets from a partial page.
  if (range === seconds) {
    for (const [id, page] of tradePages) if (page.expires <= now) tradePages.delete(id)
    const id = url + ':' + address
    const previous = tradePages.get(id)
    if (cutoff && previous) {
      const boundary = Math.ceil(cutoff / step) * step
      points.unshift(...previous.bars.filter(p => p.time - step >= start && p.time <= boundary && p.time <= fetched))
    }
    if (points.length) tradePages.set(id, { bars: points.slice(), expires: now + 8 * minute })
  }
  const { time, price } = rows.at(-1)
  return Object.assign(points, { source: 'GeckoTerminal', estimated: false, pairAddress,
    address, chain, lastTrade: { time, price }, truncated: cutoff > now - 5 * minute })
}

async function poolHistory(token, range, signal) {
  const base = poolUrl(token)
  if (!base) return []
  const { address, pairAddress } = token
  // Specify the token to avoid silently plotting the other side of the pool.
  // Request closed intervals only. Otherwise a cached, still-open candle
  // displaces the oldest close and can be mistaken for a completed bar.
  const step = range.interval * minute
  const before = Math.floor(Date.now() / step) * step / 1000 - 1
  const url = `${base}/ohlcv/minute?aggregate=${range.interval}&limit=${range.limit}&currency=usd&token=${address}&include_empty_intervals=true&before_timestamp=${before}`
  const { data: result, cutoff } = await request(url, gecko, signal) || {}
  const sides = [result?.meta?.base?.address, result?.meta?.quote?.address]
  if (!sides.some(side => side && canonical(side) === canonical(address))) return []
  const pool = result.meta.pool?.address
  if (pool != null && canonical(pool) !== canonical(pairAddress)) return []
  const raw = result.data?.attributes?.ohlcv_list
  const rows = Array.isArray(raw) ? raw.filter(row => Array.isArray(row) &&
    row[0] <= before && row[0] * 1000 + step <= cutoff) : []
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
  return Object.assign(points, { source: 'GeckoTerminal', estimated: false, pairAddress, address, chain: token.chain })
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
    const res = range === seconds ? '1s' : range.interval + 'm'
    const url = `https://pumpdata.fun/candles/${address}.json?res=${res}&from=${from}&to=${to}&limit=${limit}`
    const { data: result, cutoff } = await request(url, pump, signal) || {}
    if (result?.mint !== address || result.quote !== 'SOL' || result.res !== res ||
        !Array.isArray(result.candles)) break
    if (!i) rate = result.sol_usd ?? null
    for (const row of result.candles) {
      if (Array.isArray(row) && row[0] >= from * 1000 && row[0] < to * 1000 && row[0] + step <= cutoff) rows.push(row)
    }
    to = from
  }
  // The backup feed reports real token/SOL candles plus one current SOL/USD
  // quote. Keep the conversion visible, as it excludes historic SOL/USD drift.
  // Column 5 is the SOL amount. Column 6 is the provider's USD volume.
  let points = closes(rows, 1, range, rate, 6)
  if (range === seconds) {
    const whole = points.filter(p => p.open != null).map(p => ({ ...p, time: p.time - 1000 }))
    points = aggregate(whole, 5000, to * 1000, (to + limit) * 1000)
  }
  return Object.assign(points, { source: 'pumpdata.fun (token trades, ≈ USD at current SOL/USD)', estimated: true, solRate: rate, address, chain: 'solana' })
}

async function meteoraHistory({ address, pairAddress }, range, signal) {
  // Dexscreener groups multiple Meteora programs together. Only accept a
  // verified DAMM v2 pool with the requested mint priced in SOL or USDC.
  if (typeof pairAddress !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pairAddress)) return []
  // Reuse pool metadata and the latest page if a user toggles 6h / 24h.
  const now = Date.now()
  for (const [key, entry] of meteoraPages) if (entry.expires <= now) meteoraPages.delete(key)
  const url = `https://damm-v2.datapi.meteora.ag/pools/${pairAddress}`
  const pool = meteoraPages.get(url)?.value ?? (await request(url, meteora, signal))?.data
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
    const response = meteoraPages.get(pageUrl)?.value ?? await request(pageUrl, meteora, signal)
    const page = response?.data
    if (page?.timeframe !== '5m' || !Array.isArray(page.data)) break
    if (!meteoraPages.has(pageUrl)) meteoraPages.set(pageUrl, { value: response, expires: now + minute })
    for (const bar of page.data) {
      if (!Number.isFinite(bar?.volume) || bar.volume <= 0 || bar.timestamp < from || bar.timestamp > to ||
          (bar.timestamp + step) * 1000 > response.cutoff) continue
      rows.push([bar.timestamp, bar.open, bar.high, bar.low, bar.close, bar.volume])
    }
    to = from - step
  }
  const currency = quote.address === wrappedSol ? 'SOL' : 'USDC'
  return Object.assign(closes(rows, 1000, bars, quote.price), {
    source: `Meteora DAMM v2 (≈ USD at current ${currency}/USD)`, estimated: true, pairAddress,
    solRate: quote.address === wrappedSol ? quote.price : null, address, chain: 'solana',
  })
}

/**
 * Five-second bars from pool swaps for hours < 1, up to 6h of completed
 * one-minute closes otherwise, or five-minute closes when hours=24.
 * When available, .lastTrade is the latest swap, not a candle or a quote.
 * Meteora backfill uses five-minute bars for both windows.
 * Results are oldest first with gaps preserved or [] when unavailable.
 * Each point has time (close, epoch ms) and price (close, USD), plus optional
 * open, high, low, and volume in USD when supplied by the provider.
 * On success the array has .intervalMs, .source (credit this in the UI) and
 * .estimated (true for USD converted at a single reference price). Caller aborts
 * reject. Cache through the next close for current 24h charts, otherwise
 * up to one minute (15s for five-second charts). Reserve calls for
 * user-requested details. Scanner previews use collected quotes.
 */
export async function fetchHistory(token, { signal, hours = 6, geckoOnly = false } = {}) {
  signal?.throwIfAborted()
  if (typeof token?.address !== 'string' || !/^[a-zA-Z0-9]{10,100}$/.test(token.address)) return []
  const range = hours > 0 && hours < 1 ? seconds : hours === 24 ? day : intraday
  const prefix = `${token.chain}:${token.address}:${token.pairAddress}:${token.dex}:`
  const key = prefix + range.interval
  const now = Date.now()
  for (const [id, entry] of cache) if (entry.expires <= now) cache.delete(id)
  const cached = cache.get(key)?.points
  if (cached && (!geckoOnly || cached.source === 'GeckoTerminal')) return cached

  let points
  if (range === seconds) {
    points = await swapHistory(token, range, signal)
    // A burst of swaps can exhaust the 300-trade page in a few seconds.
    // Prefer whole minutes over showing only that burst for the entire chart.
    if (!points.lastTrade || (points.truncated && (!points.length || points[0].time > now - 2 * minute))) {
      const minuteBars = cache.get(prefix + intraday.interval)?.points
      const backup = minuteBars?.source === 'GeckoTerminal' ? minuteBars : await poolHistory(token, intraday, signal)
      if (backup.length && (!points.length || backup.some(p => p.time > now - 5 * minute && p.time < points[0].time))) {
        if (!minuteBars) cache.set(prefix + intraday.interval, { points: backup, expires: now + minute })
        points = Object.assign([], backup, { lastTrade: points.lastTrade })
      }
    }
  } else {
    points = await poolHistory(token, range, signal)
    if (hours === 1 && !points.length && !points.idle?.length) points = await swapHistory(token, range, signal)
  }
  if (!points.length && !points.lastTrade && !geckoOnly && token.chain === 'solana' && token.dex === 'meteora') {
    points = await meteoraHistory(token, range, signal)
  }
  // A pump suffix identifies the launch venue. A token may now trade in
  // an entirely different pool. Never substitute that other venue's bars.
  const isPump = token.chain === 'solana' && (['pumpfun', 'pumpswap'].includes(token.dex) ||
    (token.address.endsWith('pump') && (!token.pairAddress || !token.dex)))
  if (!points.length && !points.lastTrade && isPump && !geckoOnly) {
    // The provider rejects concurrent requests from the same client.
    const pending = pumpQueue.then(() => pumpHistory(token.address, range, signal))
    pumpQueue = pending.catch(() => {})
    points = await pending
  }
  signal?.throwIfAborted()
  if (!points.length && !points.lastTrade) return []
  let expires = now + (range === seconds ? 15_000 : minute)
  if (range === day && points.source === 'GeckoTerminal' && points.pairAddress === token.pairAddress) {
    // A confirmed final five-minute bucket cannot be followed by another
    // completed bucket before the next boundary. Retry incomplete series
    // and approximate currency conversions on the shorter schedule.
    const step = day.interval * minute
    const boundary = Math.floor(now / step) * step
    if (points.at(-1)?.time === boundary || points.idle?.at(-1)?.time === boundary) {
      expires = boundary + step
    }
  }
  cache.set(key, { points, expires })
  return points
}
