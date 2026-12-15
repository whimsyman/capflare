import test from 'node:test'
import assert from 'node:assert/strict'

const address = 'Gbu7JAKhTVtGyRryg8cYPiKNhonXpUqbrZuCDjfUpump'
const pairAddress = '4KfHWqcSJWsrTq19FLzFYm3cGN4oASAj7ZCiUoFx16KS'
const token = { chain: 'solana', address, pairAddress }
const minute = 60_000
const end = Math.floor(Date.now() / minute) * minute

// Isolate the caches and rate budgets for every test.
const api = t => import(`../web/history.js?test=${encodeURIComponent(t.name)}`)
const candle = (time, price) => [time, 1, 2, 0.5, price, 100]
const ok = data => Response.json(data)
const backup = (mint, rate = 50) => ({
  mint, res: '1m', quote: 'SOL', sol_usd: rate,
  candles: [candle(end - 2 * minute, 0.001), candle(end - minute, 0.002)],
})

test('USD closes are ordered, time-limited, deduplicated and cached', async t => {
  const { fetchHistory } = await api(t)
  const response = {
    meta: { base: { address } },
    data: { attributes: { ohlcv_list: [
      candle(end / 1000, 6), // current, incomplete minute
      candle((end - minute) / 1000, 4),
      candle((end - minute) / 1000, 4),
      candle((end - 2 * minute) / 1000, null),
      candle((end - 3 * minute) / 1000, 0),
      candle((end - 4 * minute) / 1000, 1),
      candle((end - 362 * minute) / 1000, 1),
      null,
    ] } },
  }
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok(response))
  const points = await fetchHistory(token)
  assert.equal(points.source, 'GeckoTerminal')
  assert.equal(points.estimated, false)
  assert.equal(points.intervalMs, minute)
  assert.deepEqual([...points], [
    { time: end - 3 * minute, price: 1, open: 1, high: 2, low: 0.5, volume: 100 },
    // Inconsistent OHLC is unusable as a candle but the real close remains.
    { time: end, price: 4, volume: 100 },
  ])
  assert.deepEqual(await fetchHistory(token), points)
  assert.equal(fetch.mock.callCount(), 1)
  const url = new URL(fetch.mock.calls[0].arguments[0])
  assert.equal(url.searchParams.get('token'), address)
  assert.equal(url.searchParams.get('currency'), 'usd')
  assert.equal(url.searchParams.get('limit'), '360')
})

test('wrong pool token or missing prices cannot generate a chart', async t => {
  const { fetchHistory } = await api(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok({
    meta: { base: { address: '0x999999999999' } },
    data: { attributes: { ohlcv_list: [
      candle((end - 2 * minute) / 1000, 3), candle((end - minute) / 1000, 1),
    ] } },
  }))
  const evm = { chain: 'ethereum', address: '0x000000000000', pairAddress: '0x123456789abc' }
  assert.deepEqual(await fetchHistory(evm), [])
  assert.match(fetch.mock.calls[0].arguments[0], /networks\/eth\/pools\//)
  assert.deepEqual(await fetchHistory({ ...evm, pairAddress: '../../change-me' }), [])
  assert.equal(fetch.mock.callCount(), 1)
})

test('throttled requests switch to clearly labeled SOL conversion, one at a time', async t => {
  const { fetchHistory } = await api(t)
  let concurrent = 0, max = 0, geckoCalls = 0
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('geckoterminal')) {
      geckoCalls++
      return new Response(null, { status: 429 })
    }
    const mint = url.split('/').at(-1).split('.')[0]
    max = Math.max(max, ++concurrent)
    await new Promise(resolve => setTimeout(resolve, 5))
    concurrent--
    return ok(backup(mint))
  })
  const points = await fetchHistory(token)
  assert.equal(points.estimated, true)
  assert.match(points.source, /pumpdata\.fun.*current SOL\/USD/)
  assert.deepEqual(points.map(p => p.price), [0.05, 0.1])
  await Promise.all(['A', 'B'].map(prefix => fetchHistory({ ...token, address: prefix + address })))
  assert.equal(geckoCalls, 1)
  assert.equal(max, 1)
})

test('invalid quotes, failed API calls and missing feeds return no synthetic points', async t => {
  const { fetchHistory } = await api(t)
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('geckoterminal')) throw new TypeError('Network error')
    return ok(backup(address, null))
  })
  assert.deepEqual(await fetchHistory({ ...token, price: 1, change: { h1: 22 } }), [])
  assert.deepEqual(await fetchHistory(null), [])
})

test('an explicit abort prevents further work including the fallback', async t => {
  const { fetchHistory } = await api(t)
  const controller = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    controller.abort()
    throw controller.signal.reason
  })
  await assert.rejects(fetchHistory(token, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})

test('chart requests leave room for discovery on the same public API', async t => {
  const { fetchHistory } = await api(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }))
  await Promise.all(Array.from({ length: 9 }, (_, i) => fetchHistory({
    chain: 'base', address: '0x000000000000' + i, pairAddress: '0x111111111111' + i,
  })))
  assert.equal(fetch.mock.callCount(), 6)
})

test('Robinhood 24h uses completed five-minute bars and separate cache keys', async t => {
  const { fetchHistory } = await api(t)
  const sats = {
    chain: 'robinhood', address: '0x50A6AC23aEC3Bee5Fe0260eC262e810b107B415e',
    pairAddress: '0xff0731eb5a9b86c1727703b967e9cb5787c8bdbd8a5b847dc2f2d47cf7eba905',
  }
  const stop = Math.floor(Date.now() / (5 * minute)) * 5 * minute
  const fetch = t.mock.method(globalThis, 'fetch', async url => ok({
    meta: { base: { address: sats.address.toLowerCase() } },
    data: { attributes: { ohlcv_list: new URL(url).searchParams.get('aggregate') === '1'
      ? [candle((end - 2 * minute) / 1000, 15), candle((end - minute) / 1000, 16)] : [
      candle(stop / 1000, 20), candle((stop - 5 * minute) / 1000, 18),
      candle((stop - 10 * minute) / 1000, 17),
      candle((stop - 23 * 60 * minute) / 1000, 3),
      candle((stop - 25 * 60 * minute) / 1000, 2),
    ] } },
  }))
  assert.equal((await fetchHistory(sats)).length, 2)
  const day = await fetchHistory(sats, { hours: 24 })
  assert.equal(day.intervalMs, 5 * minute)
  assert.deepEqual(day.map(p => p.price), [3, 17, 18])
  assert.equal(day.at(-1).time, stop)
  const url = new URL(fetch.mock.calls[1].arguments[0])
  assert.equal(url.pathname, '/api/v2/networks/robinhood/pools/' + sats.pairAddress + '/ohlcv/minute')
  assert.equal(url.searchParams.get('aggregate'), '5')
  assert.equal(url.searchParams.get('limit'), '288')
})

test('24h backup joins two twelve-hour windows at a consistent SOL rate', async t => {
  const { fetchHistory } = await api(t)
  const ranges = []
  t.mock.method(globalThis, 'fetch', async url => {
    const params = new URL(url).searchParams
    const from = Number(params.get('from'))
    const to = Number(params.get('to'))
    ranges.push([from, to, params.get('res')])
    return ok({ ...backup(address, ranges.length === 1 ? 50 : 100), res: '5m',
      candles: [candle((to - 300) * 1000, 0.002)] })
  })
  const day = await fetchHistory({ ...token, pairAddress: null }, { hours: 24 })
  assert.equal(ranges.length, 2)
  assert.equal(ranges[0][0], ranges[1][1])
  assert.equal(ranges[0][1] - ranges[1][0], 24 * 3600)
  assert.equal(ranges[0][2], '5m')
  assert.deepEqual(day.map(p => p.price), [0.1, 0.1])
  assert.equal(day.estimated, true)
})

const mer = {
  chain: 'solana', dex: 'meteora', address: 'B7e4nEFFZcPj5i1E3pg8HNfm4LFucAUNVQZ82Yd3tech',
  pairAddress: '8rPbjJQKbdy55j8TPpJvKioPes1cy6ztSPJhf8eEJH89',
}
const pool = {
  address: mer.pairAddress, current_price: 2, token_x: { address: mer.address, price: 99 },
  token_y: { address: 'So11111111111111111111111111111111111111112', price: 50 },
}
const dammUrl = 'https://damm-v2.datapi.meteora.ag/pools/' + mer.pairAddress
const dammCandle = (timestamp, volume) => ({ timestamp, open: 1, high: 3, low: 0.5, close: 2, volume })

test('Mermail falls back to verified Meteora pool trades, excluding inactive and unfinished buckets', async t => {
  const { fetchHistory } = await api(t)
  let to
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('geckoterminal')) return new Response(null, { status: 429 })
    if (url === dammUrl) return ok(pool)
    const params = new URL(url).searchParams
    to = Number(params.get('end_time'))
    return ok({ timeframe: '5m', data: [
      dammCandle(to, 20), dammCandle(to - 300, 0),
      dammCandle(to - 600, 30), dammCandle(to + 300, 35),
    ] })
  })
  const points = await fetchHistory(mer)
  assert.equal(fetch.mock.callCount(), 3)
  const url = new URL(fetch.mock.calls[2].arguments[0])
  assert.equal(url.origin + url.pathname, dammUrl + '/ohlcv')
  assert.equal(url.searchParams.get('timeframe'), '5m')
  assert.equal(to - Number(url.searchParams.get('start_time')), 71 * 300)
  assert.equal(points.estimated, true)
  assert.equal(points.intervalMs, 5 * minute)
  assert.match(points.source, /Meteora.*current SOL\/USD/)
  assert.deepEqual([...points], [
    { time: (to - 300) * 1000, price: 100, open: 50, high: 150, low: 25, volume: 30 },
    { time: (to + 300) * 1000, price: 100, open: 50, high: 150, low: 25, volume: 20 },
  ])
  assert.deepEqual(await fetchHistory(mer, { geckoOnly: true }), [])
  assert.equal(await fetchHistory(mer), points)
  assert.equal(fetch.mock.callCount(), 3)
})

test('Meteora 24h backfill joins four non-overlapping pages, newest first', async t => {
  const { fetchHistory } = await api(t)
  const ranges = []
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('geckoterminal')) return new Response(null, { status: 404 })
    if (url === dammUrl) return ok(pool)
    const params = new URL(url).searchParams
    const from = Number(params.get('start_time')), to = Number(params.get('end_time'))
    ranges.push([from, to])
    return ok({ timeframe: '5m', data: [dammCandle(from, 12), dammCandle(to, 24)] })
  })
  const points = await fetchHistory(mer, { hours: 24 })
  assert.equal(ranges.length, 4)
  assert.equal(ranges[0][1] + 300 - ranges.at(-1)[0], 86400)
  assert.ok(ranges.every(([from, to], i) => to - from === 71 * 300 && (!i || to === ranges[i - 1][0] - 300)))
  assert.equal(points.length, 8)
  assert.ok(points.every((p, i) => !i || p.time > points[i - 1].time))
  const sixHours = await fetchHistory(mer)
  assert.deepEqual([...sixHours], points.slice(-2))
  assert.equal(ranges.length, 4)
})

test('Meteora never substitutes an unrelated mint, unknown quote or invalid conversion', async t => {
  const { fetchHistory } = await api(t)
  const bad = [
    { ...pool, token_x: { address } },
    { ...pool, token_y: { address, price: 3 } },
    { ...pool, token_y: { ...pool.token_y, price: 0 } },
    { ...pool, token_y: { ...pool.token_y, price: 5000 } },
    { ...pool, address: pairAddress },
  ]
  const attempts = bad.length
  const fetch = t.mock.method(globalThis, 'fetch', async url => url === dammUrl
    ? ok(bad.pop()) : new Response(null, { status: 404 }))
  for (let i = 0; i < attempts; i++) assert.deepEqual(await fetchHistory(mer), [])
  assert.equal(fetch.mock.callCount(), attempts * 2)
  assert.equal(bad.length, 0)
})

test('pumpdata OHLC prices use the visible exchange rate and volume is already in USD', async t => {
  const { fetchHistory } = await api(t)
  t.mock.method(globalThis, 'fetch', async () => ok({ ...backup(address), candles: [
    [...candle(end - 2 * minute, 1), 23],
    [...candle(end - minute, 2), 24],
  ] }))
  const points = await fetchHistory({ ...token, pairAddress: null })
  assert.deepEqual(points.at(-1), { time: end, price: 100, open: 50, high: 100, low: 25, volume: 24 })
})

test('invalid activity, misaligned buckets and conflicting pool metadata are rejected', async t => {
  const { fetchHistory } = await api(t)
  const asset = { ...token, dex: 'raydium' }
  const rows = [
    candle((end - 3 * minute) / 1000, 1),
    candle((end - minute) / 1000, 2),
    candle((end - 2 * minute) / 1000 + 1, 9),
    [...candle((end - 4 * minute) / 1000, 3).slice(0, 5), -2],
    [...candle((end - 5 * minute) / 1000, 3).slice(0, 5), 0],
  ]
  let actualPool = 'other'
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok({
    meta: { base: { address }, pool: { address: actualPool } },
    data: { attributes: { ohlcv_list: rows } },
  }))
  assert.deepEqual(await fetchHistory(asset), [])
  actualPool = pairAddress
  const prices = await fetchHistory(asset)
  assert.deepEqual(prices.map(p => p.price), [1, 2])
  assert.equal(prices.pairAddress, pairAddress)
  assert.equal(fetch.mock.callCount(), 2)
})

test('a pump.fun mint suffix never substitutes token-wide trades for a known different DEX', async t => {
  const { fetchHistory } = await api(t)
  const fetch = t.mock.method(globalThis, 'fetch', async url => url.includes('geckoterminal')
    ? new Response(null, { status: 404 }) : ok(backup(address)))
  assert.equal((await fetchHistory({ ...token, dex: 'pumpswap' })).length, 2)
  assert.deepEqual(await fetchHistory({ ...token, dex: 'raydium' }), [])
  assert.equal(fetch.mock.callCount(), 3)
})

test('pumpdata excludes buckets with no SOL volume even when USD volume is missing', async t => {
  const { fetchHistory } = await api(t)
  t.mock.method(globalThis, 'fetch', async () => ok({ ...backup(address), candles: [
    ...backup(address).candles,
    [end - 3 * minute, 1, 2, 0.5, 1, 0],
    [end - 4 * minute, 1, 2, 0.5, 1, -4, 21],
  ] }))
  assert.equal((await fetchHistory({ ...token, pairAddress: null })).length, 2)
})

test('explicit quiet intervals are separate from traded closes and inactive malformed rows',async t=>{
  const {fetchHistory}=await api(t)
  const quiet=(n,price)=>[(end-n*minute)/1000,price,price,price,price,0]
  const rows=[candle((end-6*minute)/1000,1), quiet(5,1), quiet(4,1),
    [(end-3*minute)/1000,1,2,1,1,0], quiet(2,-1), candle((end-minute)/1000,2), quiet(0,2)]
  const f=t.mock.method(globalThis,'fetch',async()=>ok({
    meta:{base:{address},pool:{address:pairAddress}}, data:{attributes:{ohlcv_list:rows}}
  }))
  const points=await fetchHistory(token)
  assert.equal(new URL(f.mock.calls[0].arguments[0]).searchParams.get('include_empty_intervals'),'true')
  assert.deepEqual(points.map(p=>p.price),[1,2])
  assert.deepEqual(points.idle,[{time:end-4*minute,price:1},{time:end-3*minute,price:1}])
})

const trade = (id, time, price, extra = {}) => ({
  type: 'trade', id: 'solana_' + id,
  attributes: {
    block_timestamp: new Date(time).toISOString(), from_token_address: address,
    to_token_address: 'SOL', price_from_in_usd: String(price), price_to_in_usd: '88',
    volume_in_usd: '3.5', ...extra,
  },
})

test('5m swap candles use the requested side, closed buckets and unique valid trades', async t => {
  const { fetchHistory } = await api(t)
  const a = trade('a', end - 16000, 2)
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok({ data: [
    trade('future', end + minute, 100),
    trade('wrong', end - 1000, 99, { from_token_address: 'other' }),
    trade('bad', end - 1000, 99, { is_anomalous: true }),
    trade('pool', end - 1000, 99, { pool_address: 'other' }),
    { ...trade('chain', end - 1000, 99), id: 'eth_123' },
    trade('b', end - 2000, 90, { from_token_address: 'SOL', to_token_address: address, price_to_in_usd: '7' }),
    a, a, trade('high', end - 17000, 8), trade('open', end - 19000, 4),
  ] }))
  const bars = await fetchHistory(token, { hours: 1/12 })
  assert.equal(new URL(fetch.mock.calls[0].arguments[0]).pathname, '/api/v2/networks/solana/pools/' + pairAddress + '/trades')
  assert.equal(bars.intervalMs, 5000)
  assert.equal(bars.pairAddress, pairAddress)
  assert.deepEqual([...bars], [
    { time: end - 15000, price: 2, open: 4, low: 2, high: 8, volume: 10.5 },
    { time: end, price: 7, open: 7, low: 7, high: 7, volume: 3.5 },
  ])
  assert.equal(await fetchHistory(token, { hours: 1/12 }), bars)
  assert.equal(fetch.mock.callCount(), 1)
})

test('a quiet pool keeps the dated last swap separate from the empty 5m window', async t => {
  const { fetchHistory } = await api(t)
  const time = end - 17 * minute
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok({ data: [trade('single', time, 3)] }))
  const bars = await fetchHistory({ ...token, dex: 'pumpswap' }, { hours: 1/12 })
  assert.equal(bars.length, 0)
  assert.deepEqual(bars.lastTrade, { time, price: 3 })
  assert.equal(fetch.mock.callCount(), 1)
})

test('one active minute survives and covers a truncated pool trades page', async t => {
  const { fetchHistory } = await api(t)
  const fetch = t.mock.method(globalThis, 'fetch', async url => ok(url.endsWith('/trades') ?
    { data: Array.from({ length: 300 }, (_, i) => trade(i, end - 1000 - i, 3)) } :
    { meta: { base: { address } }, data: { attributes: { ohlcv_list: [candle((end - minute) / 1000, 1)] } } }))
  const hourly = await fetchHistory(token, { hours: 1 })
  const short = await fetchHistory(token, { hours: 1/12 })
  assert.equal(hourly.length, 1)
  assert.equal(short.intervalMs, minute)
  assert.deepEqual([...short], [...hourly])
  assert.equal(short.lastTrade.price, 3)
  assert.equal(hourly.lastTrade, undefined)
  assert.equal(fetch.mock.callCount(), 2)
})

test('5m backup groups real one-second token bars with visible currency approximation', async t => {
  const { fetchHistory } = await api(t)
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('geckoterminal')) return new Response(null, { status: 429 })
    const res = new URL(url).searchParams.get('res')
    return ok({ ...backup(address), res, candles: [
      [...candle(end - 5000, 1), 3], [...candle(end - 1000, 2), 4],
    ] })
  })
  const bars = await fetchHistory({ ...token, dex: 'pumpswap' }, { hours: 1/12 })
  assert.equal(bars.intervalMs, 5000)
  assert.equal(bars.estimated, true)
  assert.match(bars.source, /token trades/)
  assert.deepEqual([...bars], [{ time: end, open: 50, low: 25, high: 100, price: 100, volume: 7 }])
})

test('a one-day chart reserves all 288 slots for completed closes, excluding any cached open candle', async t => {
  const { fetchHistory } = await api(t)
  const step = 5 * minute
  const boundary = Math.floor(end / step) * step
  t.mock.method(Date, 'now', () => boundary + 10_000)
  const rows = Array.from({ length: 288 }, (_, i) => candle((boundary - (i + 1) * step) / 1000, 1))
  let server = boundary + 1_000
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(new URL(url).searchParams.get('before_timestamp'), String(boundary / 1000 - 1))
    return Response.json({ meta: { base: { address } }, data: { attributes: {
      ohlcv_list: [candle(boundary / 1000, 999), ...rows],
    } } }, { headers: { date: new Date(server).toUTCString() } })
  })
  const day = await fetchHistory(token, { hours: 24 })
  assert.equal(day.length, 288)
  assert.equal(day.at(-1).time, boundary)
  server = boundary - 1000
  const earlier = await fetchHistory({ ...token, pairAddress: 'B' + pairAddress }, { hours: 24 })
  assert.equal(earlier.at(-1).time, boundary - step)
  assert.equal(fetch.mock.callCount(), 2)
})

test('a rotating swap page preserves earlier complete 5s bars without summing overlaps or crossing pools', async t => {
  const { fetchHistory } = await api(t)
  let time = end
  t.mock.method(Date, 'now', () => time)
  const pages = [
    { data: [trade('old', end - 2_000, 1), trade('earlier', end - 21_000, 2), trade('first', end - 181_000, 3)] },
    { data: [trade('fresh', end + 11_000, 4), trade('old', end - 2_000, 1), trade('partial', end - 12_000, 5)],
      meta: { next_cursor: 'older' } },
    { data: [trade('different', end - 1_000, 6)] },
  ]
  t.mock.method(globalThis, 'fetch', async () => ok(pages.shift()))
  const short = market => fetchHistory(market, { hours: 1/12 })
  assert.deepEqual((await short(token)).map(p => p.price), [3, 2, 1])
  time += 20_000
  const next = await short(token)
  assert.deepEqual(next.map(p => p.price), [3, 2, 1, 4])
  assert.equal(next.reduce((sum, p) => sum + p.volume, 0), 4 * 3.5)
  assert.deepEqual((await short({ ...token, pairAddress: 'D' + pairAddress })).map(p => p.price), [6])
})

test('the chart respects a provider retry time expressed as an HTTP date', async t => {
  const { fetchHistory } = await api(t)
  let now = end
  t.mock.method(Date, 'now', () => now)
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 429, headers: { 'retry-after': new Date(end + 3 * minute).toUTCString() },
  }))
  const attempt = () => fetchHistory(token, { geckoOnly: true })
  await attempt()
  now += 2 * minute
  await attempt()
  assert.equal(fetch.mock.callCount(), 1)
  now += minute
  await attempt()
  assert.equal(fetch.mock.callCount(), 2)
})

test('simultaneous hourly and six-hour reads share one request for the same completed candles', async t => {
  const {fetchHistory} = await api(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok({
    meta:{base:{address},pool:{address:pairAddress}},
    data:{attributes:{ohlcv_list:[candle((end-minute)/1000, 1)]}}
  }))
  const [hourly,sixHours] = await Promise.all([1,6].map(hours => fetchHistory(token,{hours})))
  assert.equal(fetch.mock.callCount(),1)
  assert.deepEqual([...hourly],[...sixHours])
  assert.equal(hourly.length,1)
})

test('a confirmed 24h history only needs a new call when another five-minute bucket closes', async t => {
  const {fetchHistory} = await api(t)
  const boundary = Math.floor(end / (5*minute)) * (5*minute)
  let time = boundary + 5000
  t.mock.method(Date,'now',()=>time)
  const fetch = t.mock.method(globalThis,'fetch',async url => {
    const before=Number(new URL(url).searchParams.get('before_timestamp'))
    return ok({meta:{base:{address},pool:{address:pairAddress}},
      data:{attributes:{ohlcv_list:[candle(before+1-300,1)]}}})
  })
  const day = () => fetchHistory(token,{hours:24})
  assert.equal((await day())[0].time,boundary)
  time=boundary+5*minute-1
  assert.equal((await day())[0].time,boundary)
  assert.equal(fetch.mock.callCount(),1)
  time++
  assert.equal((await day())[0].time,boundary+5*minute)
  assert.equal(fetch.mock.callCount(),2)
})

test('a stale Age header cannot certify the last bucket even when Date looks current', async t => {
  const {fetchHistory} = await api(t)
  t.mock.method(Date, 'now', () => end + 5000)
  t.mock.method(globalThis,'fetch',async () => Response.json({
    meta:{base:{address},pool:{address:pairAddress}},
    data:{attributes:{ohlcv_list:[candle((end-minute)/1000,2),candle((end-2*minute)/1000,1)]}}
  },{headers:{date:new Date(end).toUTCString(),age:'30'}}))
  const points = await fetchHistory(token)
  assert.deepEqual(points.map(p=>p.time),[end-minute])
})
