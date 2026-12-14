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
  assert.deepEqual([...points], [{ time: end - 3 * minute, price: 1 }, { time: end, price: 4 }])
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
