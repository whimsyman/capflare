import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSeries, candleSeries, inspectSeries, observe, periodChange, plot, recentQuotes } from '../web/plots.js'

const minute = 60_000, now = Date.UTC(2026, 10, 2)
const token = {
  id: 'base:0x000000000000', address:'0x000000000000', chain:'base',
  source: 'DEX Screener', pairAddress: '0x111111111111',
  price: 2, marketCap: 80_000, observedAt: now, change: { m5: 30, h1: 40, h6: 50, h24: 60 },
}
const point = (age, price, patch = {}) => ({ time: now - age * minute, price, ...patch })

test('cards never reverse-engineer observations from reported percentage changes', () => {
  const series = buildSeries(token, 6, 'price', [], [], [], false)
  assert.equal(series.points.length, 1)
  assert.equal(series.points[0].value, token.price)
  assert.equal(series.partial, true)
})

test('series honors the actual price timestamp, excludes later values and separates archives and providers', () => {
  const t = { ...token, priceAt: now - 30_000 }
  const local = [
    point(3, 1, { source: token.source }), point(2, 9000, { pairAddress: 'wrong' }),
    point(1, 40, { source: 'Jupiter' }), point(0.25, 30),
  ]
  const remote = Object.assign([point(4, 1.1), point(3, 1.2)], { source: 'GeckoTerminal' })
  const archive = [point(25, 0.6), point(2, 999)]
  const series = buildSeries(t, 1, 'price', local, remote, archive)
  assert.equal(series.end, t.priceAt)
  assert.deepEqual(series.points.map(p => p.value), [0.6, 1.1, 1, 2])
  assert.match(series.points[0].source, /pool unknown/)
  assert.equal(series.points.at(-1).source, token.source)
  assert.equal(series.segments.length, 4)
  assert.equal(inspectSeries(series.points, now - 3.5 * minute, series.gap), null)
  assert.equal(series.max, 2)
  const mismatched = Object.assign(remote, { pairAddress: 'wrong' })
  assert.equal(buildSeries(t, 1, 'price', [], mismatched, []).measured, 1)
})

test('stale, conflicting and future quotes cannot become a current endpoint or a displayed change', () => {
  for (const patch of [{ priceAt: now - 3 * minute }, { priceAt: now + 100 }, { source: 'Jupiter', staleFlow: true },
    { reference: { price: 1, source: 'Jupiter', at: now } }]) {
    const data = buildSeries({ ...token, ...patch }, 1, 'price', [], [], [])
    assert.equal(data.fresh, false)
    assert.equal(data.measured, 0)
    assert.equal(data.delta, null)
    assert.equal(data.min, null)
  }
  const expired = buildSeries(token, 1, 'price', [], [], [], true, false, now + 5 * minute)
  assert.equal(expired.end, now + 5 * minute)
  assert.equal(expired.measured, 0)
})

test('period changes match the displayed metric and ignore estimates and unrelated pools', () => {
  const history = [
    point(60, 180, { source: 'Jupiter', cap: 2 }),
    point(60, 110, { pairAddress: 'wrong', cap: 3 }),
    point(60, 70, { estimated: true, cap: 4 }),
    point(59.75, 1, { cap: 160_000, source: token.source }),
  ]
  assert.equal(buildSeries(token, 1, 'price', history, [], []).delta, 100)
  assert.equal(buildSeries(token, 1, 'cap', history, [], []).delta, -50)
  assert.equal(buildSeries(token, 1, 'cap', [], [], history).delta, null)
  const fallback = Object.assign([point(60, 6)], { estimated: true })
  assert.equal(periodChange(token, 1, 'price', [], fallback).change, 40)
  assert.equal(periodChange({ ...token, priceSource: 'Other' }, 1, 'price', [], fallback), null)
  assert.equal(periodChange({ ...token, createdAt: now - minute }, 1, 'price', history), null)
})

test('fast samples remain inspectable, skip repeated provider timestamps and reset on source or pool changes', () => {
  const sample = (seconds, patch = {}) => ({ ...token, observedAt: now + seconds * 1000, ...patch })
  for (const t of [sample(0), sample(10), sample(20), sample(30, { priceAt: now + 20_000 })])
    observe([t], t.observedAt)
  assert.equal(recentQuotes(sample(40)).length, 3)
  const next = sample(50, { source: 'GeckoTerminal' })
  assert.equal(recentQuotes(next).length, 0)
  observe([next], next.observedAt)
  assert.equal(recentQuotes(sample(60)).length, 0)
  assert.equal(recentQuotes(sample(60, { source: next.source })).length, 1)
  const switched = sample(70, { source: next.source, pairAddress: 'new-pool' })
  observe([switched], switched.observedAt)
  assert.equal(recentQuotes(sample(80, { source: next.source })).length, 0)
})

test('candle buckets must be unique, valid and closed as of the provider quote', () => {
  const bar = { open: 1, high: 2, low: 0.8 }
  const input = [point(4, 1.2, bar), point(4, 1.3, bar), point(3, 1.5, { ...bar, volume: 0 }),
    point(2, 1, { ...bar, pairAddress: 'wrong' }), point(0.25, 1.5, bar)]
  const bars = candleSeries({ ...token, priceAt: now - 30_000 }, 1, input)
  assert.deepEqual(bars.points.map(b => b.value), [1.3])
})

// Minimal DOM surface used by plot(). Each render replaces the focused SVG,
// just as replacing the details markup does in a browser.
function chartElement(id) {
  const ownerDocument = { activeElement: {} }
  let children
  return {
    ownerDocument, classList: { contains: name => name === 'large' },
    dataset: { plot: id }, isConnected: true, closest: () => null,
    getBoundingClientRect: () => ({ top: 20 }),
    querySelector: key => children?.[key] || null, querySelectorAll: () => [],
    contains: el => Object.values(children || {}).includes(el),
    set innerHTML(html) {
      if (this.contains(ownerDocument.activeElement)) ownerDocument.activeElement = null
      children = {
        '.plot': {
          dataset: {}, style: {}, matches: key => key === '.plot',
          getBoundingClientRect: () => ({ left: 0, top: 56, width: 500, height: 184 }),
          focus() { ownerDocument.activeElement = this },
        },
        '.cursor-dot': { style: {} }, '.cross': { style: {} },
        output: { style: {}, offsetWidth: 130, offsetHeight: 22 },
      }
    },
  }
}

test('late history and dialog refreshes preserve keyboard inspection by timestamp and keep the cursor aligned', async t => {
  const at = Date.now()
  const current = { ...token, observedAt: at }
  for (const offset of [40_000, 20_000, 0]) {
    const observedAt = at - offset
    observe([{ ...current, observedAt, price: offset ? 1 : 2 }], observedAt)
  }
  const el = chartElement(current.id)
  t.mock.method(globalThis, 'fetch', async url => url.includes('?asset=')
    ? Response.json({ asset: current.id, points: [[at - 5 * minute, 0.9, 23000]] })
    : new Response(null, { status: 404 }))
  const pending = plot(el, current, 1)
  const graph = el.querySelector('.plot')
  graph.focus()
  graph.onkeydown({ key: 'ArrowLeft', preventDefault() {} })
  const selected = String(at - 20_000)
  assert.equal(graph.dataset.inspectedTime, selected)
  await pending
  const next = el.querySelector('.plot')
  assert.notEqual(next, graph)
  assert.equal(el.ownerDocument.activeElement, next)
  assert.equal(next.dataset.inspectedTime, selected)
  assert.match(el.querySelector('.cursor-dot').style.top, /^\d+(\.\d+)?px$/)
  next.onpointerleave()
  assert.equal(next.dataset.inspectedTime, selected)
  const reopened = chartElement(current.id)
  reopened.dataset.inspectedTime = selected
  await plot(reopened, current, 1)
  const refreshed = reopened.querySelector('.plot')
  assert.equal(refreshed.dataset.inspectedTime, selected)
  refreshed.onkeydown({ key: 'ArrowLeft', preventDefault() {} })
  assert.equal(refreshed.dataset.inspectedTime, String(at - 40_000))
  refreshed.onblur()
  assert.equal(refreshed.dataset.inspectedTime, undefined)
})
