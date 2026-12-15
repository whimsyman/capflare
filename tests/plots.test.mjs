import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSeries, candleSeries, displaySeries, inspectSeries, observe, periodChange, plot, recentQuotes } from '../web/plots.js'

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

test('older chart ticks release discovery tuples after the eight-minute quote window', () => {
  const market = { ...token, id: 'base:0x123456789abc' }
  for(let age=12;age>=0;age--) {
    const time=now-age*minute
    observe([{ ...market, priceAt: time, observedAt: time + minute }], time + minute)
  }
  const recent=recentQuotes({ ...market, observedAt: now + minute, priceAt: now })
  assert.equal(recent.length,12)
  assert.ok(recent.every(p=>p.price===market.price && p.cap===market.marketCap))
  assert.ok(recent.filter(p=>p.time<now-8*minute).every(p=>p.discoverySample===null))
  assert.ok(recent.filter(p=>p.time>=now-8*minute).every(p=>Array.isArray(p.discoverySample)))
})

test('candle buckets must be unique, valid and closed as of the provider quote', () => {
  const bar = { open: 1, high: 2, low: 0.8 }
  const input = [point(4, 1.2, bar), point(4, 1.3, bar), point(3, 1.5, { ...bar, volume: 0 }),
    point(2, 1, { ...bar, pairAddress: 'wrong' }), point(0.25, 1.5, bar)]
  const bars = candleSeries({ ...token, priceAt: now - 30_000 }, 1, input)
  assert.deepEqual(bars.points.map(b => b.value), [1.3])
})

test('a live quote follows the last pool close without replacing it or splicing old polling ticks into history', () => {
  const fresh = { ...token, observedAt: now + 25_000, price: 7 }
  const candles = Object.assign([point(2, 1), point(1, 2), point(0, 3)], {
    source: 'GeckoTerminal', pairAddress: token.pairAddress, intervalMs: minute,
  })
  const ticks = [point(1.5, 99), point(0.5, 88), point(-0.25, 4)]
  const data = displaySeries(fresh, 1, 'price', ticks, candles, [], fresh.observedAt)
  assert.deepEqual(data.points.map(p => p.value), [1, 2, 3, 4, 7])
  assert.equal(data.points.at(-1).time, fresh.observedAt)
  assert.equal(data.segments.length, 1)
  assert.deepEqual(ticks.map(p => p.price), [99, 88, 4])
})

test('an estimated row or a misaligned OHLC bucket cannot become a pool candle', () => {
  const bars = Object.assign([point(1.5, 1), point(1, 4, { estimated: true }), point(0, 1)].map(p => ({
    ...p, open: 1, high: 4, low: 1,
  })), { source: 'GeckoTerminal', pairAddress: token.pairAddress, intervalMs: minute })
  assert.deepEqual(candleSeries(token, 1, bars).points.map(p => p.time), [now])
  assert.deepEqual(displaySeries(token, 1, 'price', [], bars, [], now).points.map(p => p.value), [token.price])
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
      this.html=html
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

test('a verified cloud baseline supplies cap changes only for the selected pool and source',()=>{
  const row={source:token.source,pairAddress:token.pairAddress,id:token.id,cap:40_000}
  const data=buildSeries(token,1,'cap',[],[],[
    point(60,10,{...row,pairAddress:'wrong'}),point(60,21,{...row,source:'Jupiter'}),
    point(59,1,row),point(56,1,{...row,cap:52_000})
  ])
  assert.equal(data.delta,100)
  assert.deepEqual(data.points.map(p=>p.value),[40_000,52_000,80_000])
  assert.equal(data.segments[0].length,2)
  assert.equal(data.segments.length,2)
})

test('a thinly traded pool has continuous confirmed idle intervals without fabricated candles or changes',()=>{
  const bars=Object.assign([point(5,1),point(1,1.8)],{
    source:'GeckoTerminal',pairAddress:token.pairAddress,intervalMs:minute,
    idle:[point(4,1),point(3,1),point(2,1)]
  })
  const s=buildSeries(token,1/12,'price',[],bars,[])
  assert.equal(s.measured,3)
  assert.equal(s.points.length,6)
  assert.equal(s.segments.length,1)
  assert.equal(s.points.filter(p=>p.idle).length,3)
  assert.equal(candleSeries(token,1/12,bars).points.length,0)
  assert.equal(periodChange(token,1/12,'price',[],Object.assign([],{idle:bars.idle})).change,30)
})

test('scanner previews use the archive without spending candle calls or stretching a flat series',async t=>{
  const at=Date.now(), id='solana:cardPreviewTest'
  const row={...token,observedAt:at,id,buys:{h1:0},sells:{h1:5}}
  const element={dataset:{plot:id},isConnected:true,classList:{contains:()=>false,add(){},remove(){}}}
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({asset:id,
    points:Array.from({length:20},(_,i)=>[at-(i+1)*3*minute,2,80000,row.pairAddress,row.source])}))
  await plot(element,row,1)
  assert.equal(fetch.mock.callCount(),1)
  assert.match(fetch.mock.calls[0].arguments[0],/\?asset=/)
  assert.match(element.innerHTML,/5 sells/)
  assert.doesNotMatch(element.innerHTML,/<svg/)
  await plot(element,{...row,price:2.2},1)
  assert.match(element.innerHTML,/class="trace"/)
  assert.equal(fetch.mock.callCount(),1)
})

test('a sparse chart draws a labeled guide, keeps focus, and snaps the tooltip to a real price',async t=>{
  const at=Date.now(),id='base:0xabcdef123456'
  const current={...token,id,observedAt:at,change:{h1:-2}}
  const el=chartElement(id)
  t.mock.method(globalThis,'fetch',async url=>url.includes('?asset=') ?
    Response.json({asset:id,points:[55,27,22].map(n=>[at-n*minute,2.2,83_000,current.pairAddress,current.source])}):
    new Response(null,{status:429}))
  await plot(el,current,1)
  assert.equal(el.dataset.trend,'fall')
  assert.match(el.html,/class="guide"/)
  assert.match(el.html,/y-labels/)
  assert.doesNotMatch(el.html,/NaN|Infinity|class="area"/)
  const graph=el.querySelector('.plot')
  graph.onpointermove({clientX:160})
  assert.match(el.querySelector('output').textContent,/\$2\.2/)
  assert.ok([55,27,22].some(n=>at-n*minute===Number(graph.dataset.inspectedTime)))
})
