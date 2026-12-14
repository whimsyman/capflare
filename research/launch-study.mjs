// Run with Node 22+. All inputs are daily, public, aggregate pumpdata.fun records.
// Age-5m insider/curve information in /free/launch may actually be the latest
// reading. Use only launch-time history and the initial ten seconds of buyers.
// Never use "matches_row" or wallet classifications computed after the event.
import { strict as assert } from 'node:assert'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

const first = '2026-10-13', last = '2026-12-12'
const cache = join(tmpdir(), 'capflare-launch-study')
await mkdir(cache, {recursive:true})
const digest = createHash('sha256')
async function record(day) {
  const path = join(cache, day+'.json')
  let data
  try {
    data = await readFile(path, 'utf8')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    for (let i=0; i<4; i++) {
      await sleep(700)
      const response = await fetch('https://pumpdata.fun/record.json?day='+day, {signal:AbortSignal.timeout(20000)})
      if (response.ok) {
        data = await response.text()
        assert.equal(JSON.parse(data).day, day)
        await writeFile(path, data)
        break
      }
      if (![429,503].includes(response.status)) throw new Error(day+' HTTP '+response.status)
      await sleep(Math.max(10_000, Number(response.headers.get('retry-after'))*1000 || 0))
    }
  }
  assert.ok(data, day+' unavailable')
  digest.update(data)
  const r = JSON.parse(data)
  assert.equal(r.day, day)
  assert.equal(r.age_s, 300)
  assert.equal(r.window_s, 86400)
  assert.equal(r.counts.measured, r.overall.n)
  assert.equal(r.counts.measured, r.by_similar.reduce((sum,g)=>sum+g.n,0))
  return r
}

const peakBuckets = ['<2x','2-5x','5-10x','10-20x','20x+']
const multiples = [2,5,10,20]
function pool(days) {
  const cells = {}
  for (const day of days) {
    const sums = [0,0,0,0,0]
    for (const g of day.by_similar) {
      const b = g.buckets
      const key = [b.b_launches, b.b_grads, b.b_bundle].join('|')
      const c = cells[key] ??= [0,0,0,0,0]
      const hits = peakBuckets.map(k=>g.peak_buckets[k])
      assert.equal(g.n,hits.reduce((a,b)=>a+b))
      for(let i=0;i<5;i++) {
        sums[i]+=hits[i]
        c[i]+=hits.slice(i).reduce((a,b)=>a+b)
      }
    }
    assert.deepEqual(sums,peakBuckets.map(k=>day.overall.peak_buckets[k]))
  }
  return cells
}

// One fixed temporal holdout. Skip two UTC launch days to separate every
// 24h+5m outcome window from test inputs, even for a 23:59:59 launch.
const sum = (rows,f) => rows.reduce((s,c)=>s+f(c),0)
const size = cells => sum(Object.values(cells), c=>c[0])
const round = n => Number(n.toPrecision(7))
const source = new URL('./launch-counts.json', import.meta.url)
if (process.argv.includes('--refresh')) {
  const days = []
  for (let t=Date.parse(first); t<=Date.parse(last); t+=86400000) {
    days.push(await record(new Date(t).toISOString().slice(0,10)))
  }
  const sets = [days.slice(0,-16),days.slice(-16,-14),days.slice(-14)]
  const snapshot = {
    source:'https://pumpdata.fun/record.json?day='+last, sha256:digest.digest('hex'),
    partitions:sets.map(set=>({
      from:set[0].day, to:set.at(-1).day, days:set.length,
      launches:sum(set,d=>d.counts.launches), cells:pool(set)
    }))
  }
  await writeFile(source,JSON.stringify(snapshot)+'\n')
}
const {partitions,sha256,source:provider}=JSON.parse(await readFile(source,'utf8'))
const train=partitions[0], test=partitions[2], fit=train.cells, held=test.cells
assert.equal(train.from,first)
assert.equal(test.to,last)
assert.ok(Date.parse(test.from)-Date.parse(train.to)>2*86400000)
const cells={}
for(const part of partitions) {
  for(const [key,counts] of Object.entries(part.cells)) {
    const group=cells[key]??=[0,0,0,0,0]
    counts.forEach((n,i)=>{ group[i]+=n })
  }
}
function evaluate(multiple,i) {
  const prior = sum(Object.values(fit),c=>c[i+1])/size(fit)
  const n = size(held), positives = sum(Object.values(held),c=>c[i+1])
  const baselineRate = positives/n
  // Smooth each training bucket with 100 prior-mean pseudo-observations.
  const groups = Object.entries(held).map(([key,c])=>{
    const past = fit[key] || [0,0,0,0,0]
    return {p:(past[i+1]+100*prior)/(past[0]+100), n:c[0], hits:c[i+1]}
  }).sort((a,b)=>a.p-b.p)
  let negatives = 0, concordant = 0, brier = 0, ece = 0, seen = 0
  for (const g of groups) {
    const losses = g.n-g.hits
    const fraction = Math.max(0, Math.min(1, (seen+g.n-.9*n)/g.n))
    g.selected = g.hits*fraction
    concordant+=g.hits*(negatives+losses/2)
    negatives+=losses
    seen+=g.n
    brier+=g.hits*(1-g.p)**2+losses*g.p**2
    ece+=Math.abs(g.n*g.p-g.hits)
  }
  const precision = sum(groups,g=>g.selected)/(.1*n)
  return {multiple, positives, baselineRate:round(baselineRate), precision:round(precision),
    lift:round(precision/baselineRate), auc:round(concordant/(positives*negatives)),
    brier:round(brier/n), baselineBrier:round(baselineRate*(1-prior)**2+(1-baselineRate)*prior**2),
    ece:round(ece/n)}
}
const launches=sum(partitions,p=>p.launches), measured=size(cells)
const study = {
  from:first, to:last, days:sum(partitions,p=>p.days), launches, measured, coverage:round(measured/launches),
  train:size(fit), trainTo:train.to, test:size(held), testFrom:test.from,
  testTo:test.to, metrics:multiples.map(evaluate), source:provider, sha256
}
const generated = '// Aggregate launch cohorts. Rebuild with node research/launch-study.mjs\n' +
  'export const launchStudy = '+JSON.stringify(study,null,2)+'\n'+
  '// Key: deployer launches | prior graduations | buyers in first 10s. Values: n, >=2x, >=5x, >=10x, >=20x.\n'+
  'export const cells = '+JSON.stringify(cells)+'\n'
await writeFile(new URL('../web/launch-study.js', import.meta.url),generated)
console.log(study)
