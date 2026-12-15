import test from 'node:test'
import assert from 'node:assert/strict'
import { chartWindow, closeAverage, priceDrawing, renderChart } from '../web/chart.js'
import { displaySeries, candleSeries } from '../web/plots.js'
import { copyViewport, createSpotlight, leaders } from '../web/spotlight.js'

const minute = 60_000
const now = Date.UTC(2026, 9, 22, 14)
const at = minutesAgo => now - minutesAgo * minute
const market = {
  id: 'solana:mint', pairAddress: 'pool', source: 'DEX Screener', observedAt: now,
  price: 2, marketCap: 40_000, change: { h1: 12 },
}
const noBars = { interval: minute, points: [] }
const line = values => ({ points: values.map((value, i) => ({
  value, time: at(values.length - 1 - i), source: market.source,
})), start: at(60), end: now, fresh: true, range: '1h' })
const history = (rows, extra = {}) => Object.assign(rows, {
  source: 'GeckoTerminal', pairAddress: market.pairAddress, intervalMs: minute, ...extra,
})

test('zoom and pan use elapsed time and recompute bounds from the visible quotes', () => {
  const series = line(Array.from({ length: 20 }, (_, i) => 20 - i))
  const recent = chartWindow(series, noBars, 'line', 2)
  assert.equal(recent.end, now)
  assert.equal(recent.start, at(9.5))
  assert.equal(recent.points.length, 10)
  assert.deepEqual([recent.low, recent.high], [1, 10])
  assert.ok(recent.x(recent.points[0].time) > recent.pad)
  assert.ok(recent.y(10) < recent.y(1))
  const early = chartWindow(series, noBars, 'line', 2, 90 * minute)
  assert.equal(early.start, at(19))
  assert.equal(early.end, at(9.5))
  assert.deepEqual([early.low, early.high], [11, 20])
  assert.equal(early.x(early.start), early.pad)
  assert.equal(chartWindow(series, noBars, 'line', 100, -minute).zoom, 5)
  assert.equal(series.points.length, 20)
})

test('a panned viewport remains at the selected time while the live edge moves', () => {
  const series = line(Array.from({ length: 30 }, (_, i) => i + 1))
  const next = { ...series, end: now + minute, points: [...series.points.slice(1), { time: now + minute, value: 31 }] }
  const view = chartWindow(series, noBars, 'line', 2, 8 * minute)
  const later = chartWindow(next, noBars, 'line', 2, 8 * minute, view.end)
  assert.deepEqual(later.points, view.points)
  assert.equal(later.end, view.end)
  assert.equal(chartWindow(next, noBars, 'line', 2).end, now + minute)
})

function completed(count = 24) {
  return candleSeries(market, 1, history(Array.from({ length: count }, (_, i) => ({
    time: at(count - i), open: i + .5, high: i + 2, low: i + .25, price: i + 1, volume: 40 + i,
  }))))
}

test('EMA uses completed closes, restarts after a missing candle and retains its seed on zoom', () => {
  const bars = completed(22)
  bars.points.splice(10, 1)
  const averages = closeAverage(bars)
  assert.deepEqual(averages.map(a => a.value), [5, 6, 16, 17, 18])
  assert.deepEqual(averages.map(a => a.breakBefore), [true, false, true, false, false])
  const series = line(Array.from({ length: 24 }, (_, i) => i))
  const full = chartWindow(series, bars, 'candles', 1, 0, 0, true)
  const zoom = chartWindow(series, bars, 'candles', 4, 0, 0, true)
  assert.deepEqual(zoom.overlay, full.overlay.slice(-3))
  const { drawing } = priceDrawing(full, 'ema')
  assert.match(drawing, /class="ema-line" d="M[^"]+ M/)
  assert.doesNotMatch(drawing, /NaN|Infinity/)
  assert.equal(chartWindow(series, completed(9), 'line').canAverage, false)
  assert.equal(chartWindow(series, { ...bars, hideVolume: true }, 'line').canAverage, false)
})

test('sparse zoom falls back to actual observations, with dashed gaps and no filled area', () => {
  const series = line([1, 2, 3, 4, 5, 6, 7, 8])
  for (const point of series.points.slice(0, -1)) point.time -= 50 * minute
  series.points.at(-1).breakBefore = true
  const view = chartWindow(series, noBars, 'line', 2)
  assert.equal(view.zoom, 1)
  assert.deepEqual(view.points.map(p => p.time), series.points.map(p => p.time))
  const { drawing, gaps } = priceDrawing(view, 'gapped')
  assert.equal(gaps, 1)
  assert.match(drawing, /class="guide"[^>]+stroke-dasharray/)
  assert.doesNotMatch(drawing, /class="area"|NaN|Infinity/)
})

test('flat micro-prices have a finite scale and single observations never draw a trend', () => {
  for (const values of [[], [1e-10], Array(12).fill(1e-10)]) {
    const view = chartWindow(line(values), noBars, 'line')
    const { drawing, ticks } = priceDrawing(view, 'tiny')
    if (values.length < 2) {
      assert.equal(drawing, '')
      assert.deepEqual(ticks, [])
      continue
    }
    assert.ok(ticks.every(Number.isFinite))
    assert.ok(view.lower < 1e-10 && view.upper > 1e-10)
    assert.ok(view.y(1e-10) > view.top && view.y(1e-10) < view.plotBottom)
    assert.doesNotMatch(drawing, /NaN|Infinity|class="area"/)
  }
})

test('candles use completed market extremes and recorded volume, never the spot quote', () => {
  const bars = candleSeries(market, 1, history([
    { time: at(9), open: 8, price: 7, low: 6, high: 10, volume: 60 },
    { time: at(8), open: 7, price: 7, low: 7, high: 7, volume: 0 },
    { time: at(1), open: 7, price: 9, low: 5, high: 11 },
    { time: at(-1), open: 7, price: 20, low: 1, high: 25, volume: 800 },
  ]))
  const series = line([1, 2])
  const view = chartWindow(series, bars, 'candles')
  assert.equal(view.candles, true)
  assert.deepEqual([view.low, view.high, view.end], [5, 11, at(1)])
  assert.equal(view.hasVolume, true)
  const { drawing, gaps } = priceDrawing(view, 'bars')
  assert.equal(gaps, 1)
  assert.equal(drawing.match(/class="candle"/g).length, 2)
  assert.equal(drawing.match(/<rect /g).length, 3) // two bodies and one volume bar
  assert.doesNotMatch(drawing, /class="trace"|NaN|Infinity/)
  assert.equal(chartWindow(series, { ...bars, hideVolume: true }, 'line').hasVolume, false)
  assert.equal(chartWindow(series, { ...bars, points: bars.points.slice(1) }, 'candles').candles, false)
})

test('a converted series stands alone and yields to fresher measured USD observations', () => {
  const converted = history([5, 4, 3, 2, 1].map(n => ({ time: at(n), price: n * 10 })), {
    estimated: true, source: 'pumpdata.fun (at current SOL/USD)',
  })
  const data = displaySeries(market, 1, 'price', [], converted, [], now)
  assert.deepEqual(data.points.map(p => p.value), [50, 40, 30, 20, 10])
  assert.ok(data.points.every(p => p.converted))
  assert.equal(chartWindow(data, noBars, 'line').end, at(1))
  const el = surface()
  renderChart(el, { series: data, bars: { ...noBars, source: converted.source, estimated: true },
    hours: 1, metric: 'price', id: 1 })
  assert.match(el.innerHTML, /≈ USD/)
  el.graph.onkeydown({ key: 'End', preventDefault() {} })
  assert.match(el.output.textContent, /≈ \$10/)
  assert.equal(Number(el.graph.dataset.inspectedTime), at(1))
  const local = [6, 5, 4, 3, 2, 1].map(n => ({ time: at(n), price: n / 10 }))
  const direct = displaySeries(market, 1, 'price', local, converted, [], now)
  assert.equal(direct.points.at(-1).value, market.price)
  assert.ok(direct.points.every(p => !p.converted))
  for (const remote of [
    Object.assign(converted.slice(0, 3), { estimated: true, intervalMs: minute }),
    Object.assign(converted.slice(), { estimated: true, intervalMs: minute, pairAddress: 'other' }),
  ]) {
    assert.deepEqual(displaySeries(market, 1, 'price', [], remote, [], now).points.map(p => p.value), [market.price])
  }
})

test('cap windows include only measured caps for the selected pool and provider', () => {
  const quote = { source: market.source, pairAddress: market.pairAddress, price: 700 }
  const data = displaySeries(market, 1, 'cap', [], history([{ time: at(20), price: 3 }]), [
    { ...quote, time: at(60), cap: 80_000 },
    { ...quote, time: at(30), cap: null },
    { ...quote, time: at(25), cap: 1, pairAddress: 'other' },
    { ...quote, time: at(12), cap: 20, source: 'Jupiter' },
    { time: at(50), cap: 999_999 },
  ], now)
  const view = chartWindow(data, noBars, 'line')
  assert.deepEqual(view.points.map(p => p.value), [80_000, 40_000])
  assert.equal(data.delta, -50)
  assert.equal(view.hasVolume, false)
  const el = surface()
  renderChart(el, { series: data, bars: noBars, hours: 1, metric: 'cap', id: 1 })
  assert.match(el.innerHTML, /aria-label="Market cap/)
  assert.doesNotMatch(el.innerHTML, /data-chart="candles"|Vol · USD/)
  assert.equal(el.dataset.trend, 'fall')
})

// The renderer needs only the chart surface and overlay elements for inspection.
function surface() {
  const graph = { dataset: {}, getBoundingClientRect: () => ({ left: 50, width: 320, height: 150 }) }
  const output = { style: {}, offsetWidth: 150, offsetHeight: 20 }
  const nodes = { '.plot': graph, output, '.cross': { style: {} }, '.cursor-dot': { style: {} } }
  return {
    dataset: {}, ownerDocument: { activeElement: {} }, contains: () => false,
    querySelector: selector => nodes[selector], querySelectorAll: () => [],
    graph, output,
  }
}

test('narrow-screen touch stays visible after a tap and the chart restores keyboard control', () => {
  const el = surface(), bars = completed(60)
  el.dataset.style = 'candles'
  el.dataset.ema = 'on'
  el.graph.getBoundingClientRect = () => ({ left: 15, width: 198, height: 215 })
  el.graph.focus = () => { el.ownerDocument.activeElement = el.graph }
  renderChart(el, { series: line([1, 2]), bars, hours: 1, metric: 'price', id: 12, tag: 'Sampled now' })
  assert.match(el.innerHTML, /EMA 9 · 1m/)
  assert.match(el.innerHTML, /Last close/)
  assert.doesNotMatch(el.innerHTML, /Sampled now/)
  el.graph.onpointerdown({ pointerType: 'touch', clientX: 212 })
  el.graph.onpointerup({ pointerType: 'touch' })
  el.graph.onpointerleave()
  assert.equal(el.output.hidden, false)
  assert.match(el.output.textContent, /GeckoTerminal[\s\S]*C \$60 · Vol \$99[\s\S]*EMA 9  \$56/)
  assert.equal(el.output.style.left, '48px')
  el.graph.onkeydown({ key: 'Escape', preventDefault() {} })
  assert.equal(el.output.hidden, true)
  el.graph.onkeydown({ key: 'Home', preventDefault() {} })
  assert.equal(el.output.style.left, '0px')
  assert.doesNotMatch(el.output.textContent, /EMA/)
  el.graph.onpointercancel()
  assert.equal(el.graph.dataset.inspectedTime, undefined)
})

test('on a delayed candle feed, the clock reports the actual history window', () => {
  const el = surface(), bars = completed()
  el.dataset.style = 'candles'
  bars.points.splice(-5)
  renderChart(el, { series: line([1, 2]), bars, hours: 1, metric: 'price', id: 12, tag: 'Sampled now', cachedHistory: true })
  assert.match(el.innerHTML, /Delayed · /)
  assert.match(el.innerHTML, /Cached history/)
  assert.doesNotMatch(el.innerHTML, /Sampled now/)
})

test('waiting, disputed, and missing history views never show an invented trace or price scale', () => {
  for (const [loading, conflict, message] of [[true, false, /Loading/], [false, true, /Quotes disagree/],
    [false, false, /No earlier price/]]) {
    const el = surface()
    renderChart(el, { series: line(conflict ? [] : [2]), bars: noBars, hours: 1, metric: 'price',
      id: 1, loading, conflict })
    assert.match(el.innerHTML, message)
    assert.doesNotMatch(el.innerHTML, /NaN|Infinity|class="trace"|data-zoom-by=/)
    el.graph.onpointermove({ clientX: 50 })
    assert.equal(el.graph.dataset.inspectedTime, undefined)
  }
})

test('confirmed idle intervals disclose no trades and are excluded from observation counts', () => {
  const trades = history([{ time: at(3), price: 1 }], {
    idle: [{ time: at(2), price: 1 }, { time: at(1), price: 1 }],
  })
  const series = displaySeries(market, 1 / 12, 'price', [], trades, [], now)
  const el = surface()
  renderChart(el, { series, bars: noBars, hours: 1 / 12, metric: 'price', id: 1 })
  assert.match(el.innerHTML, /2 observations/)
  el.graph.onkeydown({ key: 'ArrowLeft', preventDefault() {} })
  assert.equal(Number(el.graph.dataset.inspectedTime), at(1))
  assert.match(el.output.textContent, /No trades/)
  el.graph.onpointermove({ clientX: 9999 })
  assert.equal(Number(el.graph.dataset.inspectedTime), now)
  assert.doesNotMatch(el.output.textContent, /No trades/)
  assert.equal(el.output.style.left, '170px')
})

test('spotlight rankings use distinct contracts and preserve each metric’s eligibility rules', () => {
  const row = (id, change, earlyScore, acceleration, h1, stage = 'Watch') => ({
    ...market, id, symbol: id, chain: 'solana', dex: 'Example', stage, eligible: true,
    change: { h1: change }, earlyScore, acceleration, volume: { h1, m5: 900 },
    buys: { m5: 4 }, sells: { m5: 3 },
  })
  const items = [row('A', 30, 99, 6, 4000), row('B', 4, 88, 5, 3000), row('C', 6, 5, 3, 2000),
    row('D', 5, 1, 1, 10_000), row('E', 100, 100, 20, 50_000, 'Danger')]
  assert.deepEqual(leaders(items).map(p => p.token.id), ['A', 'B', 'C', 'D'])
  assert.deepEqual(leaders(items, true).map(p => p.token.id), ['E', 'D', 'A', 'B'])
  assert.equal(leaders([items[0], items[0]]).length, 1)
  assert.deepEqual(leaders([]), [])

  // No mounted chart here, so this tests selection without network requests.
  const root = { querySelector: () => null, replaceChildren() { this.innerHTML = '' } }
  const spot = createSpotlight(root, () => '')
  spot.render(items)
  spot.pick('C')
  spot.range(6)
  spot.render([...items].reverse())
  assert.equal(spot.id, 'C')
  assert.equal(spot.hours, 6)
  spot.toggle()
  spot.render(items)
  assert.doesNotMatch(root.innerHTML, /data-plot=/)
  spot.pick('B')
  spot.render(items)
  assert.match(root.innerHTML, /data-plot="B"/)
  spot.reset()
  assert.equal(spot.hours, 1)
  spot.render([])
  assert.equal(root.innerHTML, '')
})

test('viewport transfers style and zoom but copies inspection only for a focused graph', () => {
  const source = surface()
  source.dataset = { zoom: '2', offset: '15000', style: 'candles', request: 'obsolete', plot: 'old' }
  source.graph.dataset.inspectedTime = String(at(2))
  const target = { dataset: { plot: 'current' } }
  copyViewport(source, target)
  assert.deepEqual(target.dataset, { plot: 'current', zoom: '2', offset: '15000', style: 'candles' })
  source.ownerDocument.activeElement = source.graph
  copyViewport(source, target)
  assert.equal(target.dataset.inspectedTime, String(at(2)))
})

function spotlightSurface() {
  const root = { querySelector: () => null, replaceChildren() { this.innerHTML = '' } }
  return { root, spot: createSpotlight(root, () => '') }
}

function listing(marker, patch = {}) {
  // Both mints deliberately share the first five and final four characters.
  const address = 'zK42Z' + marker.repeat(34) + 'pump'
  return {
    ...market, chain: 'solana', id: 'solana:' + address, address, dex: 'pumpswap',
    symbol: 'DOOMSDAY', change: { m5: 2, h1: 8, h6: 5, h24: 6.5 },
    volume: { h1: 3000, m5: 50 }, eligible: false, ...patch,
  }
}

test('a direct mint selection survives missing rows, namesakes and changed ranking order', () => {
  const a = listing('a'), b = listing('b', { symbol: 'Doomsday', price: 3 })
  const { root, spot } = spotlightSurface()
  spot.render([b, a], false, a.id)
  assert.equal(spot.id, a.id)
  assert.match(root.innerHTML, /Solana · zK42Za…aapump/)
  assert.match(root.innerHTML, /pick-contract">zK42Zb…bbpump/)
  assert.ok(root.innerHTML.includes('title="Solana · ' + a.address))
  spot.range(24)
  spot.render([b], false, b.id)
  assert.equal(spot.id, a.id)
  assert.match(root.innerHTML, /spot-unavailable/)
  assert.match(root.innerHTML, /Solana · zK42Za…aapump/)
  assert.ok(root.innerHTML.includes('data-highlight="' + b.id + '"'))
  assert.doesNotMatch(root.innerHTML, /data-plot=|class="spot-value"/)
  spot.render([])
  assert.match(root.innerHTML, /spot-unavailable/)
  spot.render([b, a])
  assert.equal(spot.hours, 24)
  assert.ok(root.innerHTML.includes('data-plot="' + a.id + '"'))
  spot.render([b])
  spot.pick(b.id)
  spot.render([b])
  assert.equal(spot.id, b.id)
  assert.ok(root.innerHTML.includes('data-plot="' + b.id + '"'))
  assert.doesNotMatch(root.innerHTML, /spot-unavailable/)
})

test('a namesake never silently replaces even an automatically selected spotlight', () => {
  const a = listing('a'), b = listing('b')
  const { root, spot } = spotlightSurface()
  spot.render([a])
  spot.render([b])
  assert.equal(spot.id, a.id)
  assert.match(root.innerHTML, /spot-unavailable/)
  spot.reset()
  spot.render([b])
  assert.equal(spot.id, b.id)
})

test('explicit selection stays unavailable when another market remains, even on first render', () => {
  const a = listing('a'), other = listing('b', { symbol: 'OTHER' })
  const { root, spot } = spotlightSurface()
  spot.pick(a.id)
  spot.render([other], true)
  assert.equal(spot.id, a.id)
  assert.match(root.innerHTML, /spot-unavailable/)
  assert.ok(root.innerHTML.includes('data-highlight="' + other.id + '"'))
  assert.doesNotMatch(root.innerHTML, /data-plot=/)
})

test('rolling returns require a complete period as of the provider timestamp', () => {
  for (const [hours, expected] of [[1 / 12, '+2%'], [1, '+8%'], [6, '+5%'], [24, '+6.5%']]) {
    const { root, spot } = spotlightSurface()
    const t = listing('a', { createdAt: now - hours * 3_600_000, priceAt: now - 1 })
    spot.pick(t.id)
    spot.range(hours)
    spot.render([t])
    const header = () => root.innerHTML.split('class="spot-value"')[1].split('</div>')[0]
    assert.match(header(), /—/)
    assert.doesNotMatch(header(), /%/)
    spot.render([{ ...t, priceAt: now }])
    assert.ok(header().includes(expected))
  }
  const recent = listing('b', { age: 15 * minute })
  assert.equal(leaders([recent]).some(p => p.label === 'Rising · 1h'), false)
  assert.equal(leaders([recent], true)[0].label, 'Price · USD')
  assert.doesNotMatch(leaders([recent], true)[0].display, /%/)
})

test('plotted change follows the zoomed line and the first visible candle open', () => {
  const el = surface()
  const series = line([4, 5, 6, 10, 12, 11, 10, 9])
  series.basis = {change: 44, sinceFirstClose: true, time: at(6)}
  el.dataset.zoom = '2'
  renderChart(el, {series, bars: noBars, hours: 1, metric: 'price', id: 55})
  assert.match(el.innerHTML, /visible-change">-25%/)
  assert.doesNotMatch(el.innerHTML, /since first close/)
  assert.equal(el.dataset.trend, 'fall')
  el.dataset.style = 'candles'
  el.dataset.zoom = '1'
  const bars = completed(3)
  Object.assign(bars.points[0], {open: 6,high: 6})
  renderChart(el, {series,bars,hours: 1, metric: 'price', id: 56})
  assert.match(el.innerHTML, /visible-change">-50%/)
  assert.equal(el.dataset.trend, 'fall')
})
