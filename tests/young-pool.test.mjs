import test from 'node:test'
import assert from 'node:assert/strict'
import { candleSeries, displaySeries, periodChange, plot } from '../web/plots.js'
import { chartWindow, priceDrawing, renderChart } from '../web/chart.js'

const minute = 60_000, step = 5 * minute
const now = Date.UTC(2026, 11, 14, 17, 7)
const first = Date.UTC(2026, 11, 14, 2, 25)
const final = now - 2 * minute
const address = 'wz7JHJpFPbWLipimUoLtzvCHihLkvRk1RAjZrrupump'
const pairAddress = 'FW5rtUAyUH7VarZyJUjdKbuhvaFRynq7UVrRsCszYuU3'
const t = {
  chain: 'solana', id: 'solana:' + address, address, pairAddress, source: 'DEX Screener',
  dex: 'pumpswap', price: 0.01885, observedAt: now, priceAt: now - 10000,
  createdAt: first - 190000, change: { h24: 78546 },
}
const bar = (time, price, open = price) => ({
  time, price, open, low: Math.min(open, price), high: Math.max(open, price), volume: 42,
})
const history = (rows, meta = {}) => Object.assign(rows, {
  source: 'GeckoTerminal', intervalMs: step, pairAddress, address, chain: t.chain, ...meta,
})
const stamp = (time, price, extra = {}) => ({ id: t.id, pairAddress, source: t.source, time, price, ...extra })
const archived = (time, price, extra = {}) => stamp(time, price, { source: 'GeckoTerminal', cap: null, ...extra })
const line = (bars, cloud = [], local = [], market = t) => displaySeries(market, 24, 'price', local, bars, cloud, now)
const start = bar(first, 0.01484, 0.00002402)
const end = bar(final, 0.0188)

test('young 1D price starts at the first pool close, keeps launch wicks in candles and ends at the visible quote', () => {
  const bars = history([end, bar(final + step, 50), start], { idle: [
    { time: first - step, price: 99 }, { time: first + step, price: start.price },
  ] })
  const data = line(bars, [stamp(first, 98), archived(first, 99)], [
    stamp(first - 1000, start.open), stamp(first, 101), stamp(final + 1000, 100),
  ])
  assert.deepEqual(data.points.map(p => p.value), [start.price, start.price, end.price, t.price])
  assert.equal(data.points[1].idle, true)
  assert.equal(data.points.at(-1).time, t.priceAt)
  assert.equal(data.basis.time, first)
  assert.equal(data.basis.sinceFirstClose, true)
  assert.equal(data.delta, (t.price / start.price - 1) * 100)
  assert.equal(data.partial, true)
  const candles = candleSeries(t, 24, bars)
  assert.equal(candles.points.length, 2)
  assert.equal(chartWindow(data, candles, 'candles').low, start.open)
  const view = chartWindow(data, candles, 'line')
  assert.equal(view.low, start.price)
  assert.equal(view.high, t.price)
  assert.equal(priceDrawing(view, 1).gaps, 1)
})

test('a missing first interval, stale quote or price conflict never supplies a launch return', () => {
  const late = history([bar(first + step, 1), end])
  assert.equal(line(late).basis, null)
  for (const patch of [{ priceAt: now - 3 * minute }, { priceSource: 'Jupiter' },
    { reference: { source: 'Jupiter', price: 1, at: now } }]) {
    assert.equal(line(history([start, end]), [], [], { ...t, ...patch }).basis, null)
  }
  const dayOld = { ...t, createdAt: t.priceAt - 24 * 60 * minute, change: { h24: 3 } }
  assert.equal(periodChange(dayOld, 24, 'price', []).change, 3)
  assert.equal(periodChange(t, 24, 'cap', [], history([start, end])), null)
})

test('similar names, different pools, converted prices and short-term timeframes cannot become 1D history', () => {
  for (const patch of [{ address: 'zK42Ztz6TdFUgd1f7cULoJMduX2B91auZpFK7hvpump' },
    { pairAddress: 'another' }, { pairAddress: undefined }, { chain: 'base' }, { intervalMs: minute },
    { source: 'pumpdata.fun', estimated: true }, { estimated: true }]) {
    const bars = history([start, end], patch)
    assert.deepEqual(line(bars).points.map(p => p.value), [t.price])
    assert.equal(line(bars).basis, null)
    assert.equal(candleSeries(t, 24, bars).points.length, 0)
  }
})

test('verified archived closes work offline, with later same-pool scanner marks and explicit gaps', () => {
  const cloud = [
    stamp(first - 1000, 0.00001), stamp(first + minute, 43), archived(first, start.price),
    archived(first + step, 0.015), stamp(final - 3 * minute, 0.0187), stamp(final, 0.0188),
    stamp(final + 10, 99, { source: 'Jupiter' }), stamp(final + 11, 99, { pairAddress: 'other' }),
  ]
  const data = line([], cloud)
  assert.deepEqual(data.points.map(p => p.value), [start.price, 0.015, 0.0187, 0.0188, t.price])
  assert.equal(data.segments.length, 2)
  assert.equal(data.partial, true)
  assert.equal(data.delta, (t.price / start.price - 1) * 100)
  assert.deepEqual(data.basis, periodChange(t, 24, 'price', [], [], now, cloud))
  assert.equal(line([], [archived(first + step, 1)]).basis, null)
  for (const extra of [{ pairAddress: 'other' }, { id: 'other' }, { time: first + 1 },
    { cap: 900 }, { cap: undefined }, { source: t.source }, { source: null }, { estimated: true }]) {
    assert.equal(line([], [archived(first, 1, extra)]).basis, null)
  }
})

function surface() {
  const nodes = { '.plot': { dataset: {} }, output: {}, '.cross': {}, '.cursor-dot': {} }
  const spans = { span: {}, small: {} }
  const spot = { querySelector: () => ({ querySelector: tag => spans[tag] }) }
  return {
    spans, dataset: { plot: t.id }, isConnected: true, ownerDocument: { activeElement: {} },
    classList: { contains: key => key === 'large' }, contains: () => false,
    querySelector: key => nodes[key], querySelectorAll: () => [], closest: name => name === '.spotlight' ? spot : null,
  }
}

test('a shorter-than-24h chart labels the basis and the dashed gap explicitly', () => {
  const el = surface(), historyRows = history([start, end])
  renderChart(el, { series: line(historyRows), bars: candleSeries(t, 24, historyRows), hours: 24, metric: 'price', id: 1 })
  assert.match(el.innerHTML, /\+27% since first close/)
  assert.match(el.innerHTML, /Partial range/)
  assert.match(el.innerHTML, /Dashed gaps/)
  assert.doesNotMatch(el.innerHTML, /78,546/)
})

test('the spotlight displays the same first-close comparison and never requests a token substitute', async ctx => {
  ctx.mock.method(Date, 'now', () => now)
  const fetch = ctx.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('?asset=')) return Response.json({ asset: t.id, points: [[first, start.price, null, pairAddress, 'GeckoTerminal']] })
    return new Response(null, { status: 429 })
  })
  const el = surface()
  await plot(el, t, 24)
  assert.equal(fetch.mock.callCount(), 2)
  assert.match(el.spans.span.outerHTML, /\+27%/)
  assert.equal(el.spans.small.textContent, 'since first close')
  assert.match(el.innerHTML, /\+27% since first close/)
})
