import test from 'node:test'
import assert from 'node:assert/strict'
import { updateCohort, dueQuotes, splitCohort, trainModel, predict,
  launchStudy, launchContext, fetchLaunch } from '../web/model.js'
import { cells } from '../web/launch-study.js'
import { labHTML } from '../web/lab.js'

const DAY=86_400_000, MINUTE=60_000, T=Date.UTC(2026,0,1)
const token = (id, overrides={}) => ({
  id:'solana:'+id, address:id, chain:'solana', observedAt:T,
  eligible:true, stage:'Quiet', earlyScore:20, riskScore:15, age:12*MINUTE,
  price:0.01, marketCap:30_000, liquidity:12_000, trades:21,
  volume:{m5:1500}, change:{m5:-1,h1:5}, buyShare:0.55, ...overrides
})
const strong = {stage:'Accelerating', earlyScore:87, buyShare:0.72, acceleration:4}

test('cohorts include low scores, exclude invalid or unsafe entries and freeze features',()=>{
  const t=token('alpha')
  const rows=updateCohort([], [t, t, token('b',{eligible:false}), token('c',{stage:'Danger'}),
    token('d',{price:NaN}), token('e',{marketCap:9999}), token('f',{liquidity:2999})],T)
  assert.equal(rows.length,1)
  assert.deepEqual(updateCohort(rows, [token('alpha',{...strong,price:2,observedAt:T+DAY-1})],T+DAY-1),rows)
  assert.deepEqual(dueQuotes(rows,T+DAY-2*MINUTE),[])
  assert.deepEqual(dueQuotes(rows,T+DAY),[{chain:'solana',address:'alpha'}])
  assert.equal(trainModel(rows,T).summary.pending,1)
  assert.equal(trainModel(rows,T).ready,false)
})

test('24h exit uses the first timely mark after trading assumptions even if token loses eligibility',()=>{
  const start=updateCohort([],[token('a'),token('b'),token('c')],T)
  const end=updateCohort(start,[token('a',{price:0.02,observedAt:T+DAY}),token('b',{price:0.021,observedAt:T+DAY}),
    token('c',{price:0.002,eligible:false,stage:'Danger',observedAt:T+DAY})],T+DAY)
  const {active,archive}=splitCohort(end)
  assert.equal(active.length,0)
  assert.equal(archive.length,3)
  assert.equal(end[0].net,2*0.99**2)
  assert.equal(end[2].net,0.2*0.99**2)
  assert.deepEqual(dueQuotes(end,T+DAY),[])
  assert.equal(trainModel(end,T+2*DAY).summary.positives,1)
  assert.equal(updateCohort(end,[token('a',{observedAt:T+DAY+MINUTE})],T+DAY+MINUTE).length,4)
  assert.deepEqual(updateCohort(end,[], T+61*DAY),[])
})

test('retry through minute 15, then record missing instead of inventing a return',()=>{
  const row=updateCohort([],[token('a')],T)
  const retry=updateCohort(row,[],T+DAY)
  assert.equal(splitCohort(retry).active.length,1)
  assert.ok(updateCohort(retry,[token('a',{observedAt:T+DAY+15*MINUTE})],T+DAY+15*MINUTE)[0].net>0)
  const late=updateCohort(retry,[token('a',{price:100,observedAt:T+DAY+16*MINUTE})],T+DAY+16*MINUTE)
  assert.equal(late[0].net,null)
  const {summary}=trainModel(late,T+2*DAY)
  assert.equal(summary.missing,1)
  assert.equal(summary.labeled,0)
  assert.equal(summary.coverage,0)
})

test('cohort windows use observed prices and reject stale, replayed and premature provider marks',()=>{
  const due=T+DAY
  const rows=updateCohort([], [token('a'),token('b',{source:'Jupiter',staleFlow:true}),
    token('c',{observedAt:undefined}),token('d',{priceAt:T-10*MINUTE})],T+5000)
  assert.equal(rows.length,1)
  assert.equal(rows[0].start,T)
  for(const patch of [{observedAt:due-1},{priceAt:due-1},{observedAt:due+2000},
    {source:'Jupiter',jupiter:{updatedAt:due-1}},
    {observedAt:undefined},{source:'Jupiter',staleFlow:true}]) {
    assert.deepEqual(updateCohort(rows,[token('a',{observedAt:due,price:.04,...patch})],due+1000),rows)
  }
  const closed=updateCohort(rows,[token('a',{observedAt:due,price:.03,
    source:'DEX Screener',jupiter:{updatedAt:due-10*MINUTE}})],due+5000)
  assert.equal(closed[0].end,due)
  assert.equal(closed[0].net,3*.99**2)
  assert.deepEqual(updateCohort(closed,[token('a',{observedAt:due})],due+6000),closed)
})

test('validation counts use the same evaluation even when the collector has since added entries',()=>{
  const rows=updateCohort([], [token('a'),token('b')],T)
  const model=trainModel(rows,T)
  const html=labHTML({model,observations:302,active:120,started:T})
  assert.match(html,/2 entries at evaluation/)
  assert.match(html,/In progress<\/span><b[^>]*>2<\/b>/)
  assert.match(html,/302 entries since/)
})

// Artificial unit-test data only. Each day includes two risk groups whose
// event rates overlap. Do not expect classification with certainty.
function history() {
  const rows=[]
  for(let day=0; day<30; day++) {
    const now=T+day*DAY, entries=[], exits=[]
    for(let i=0;i<100;i++) {
      const id=day+'-'+i
      entries.push(token(id,{observedAt:now,...(i<30 ? strong : {})}))
      exits.push(token(id,{observedAt:now+DAY,price:i<15 || i>=97 ? 0.025 : 0.009}))
    }
    const cohort=updateCohort([],entries,now)
    rows.push(...updateCohort(cohort,exits,now+DAY))
  }
  return rows
}
const now=T+31*DAY

test('purged OOS calibration, tied rankings, cold-start and freshness gates',()=>{
  const rows=history()
  const model=JSON.parse(JSON.stringify(trainModel([...rows,...rows],now)))
  const s=model.summary
  assert.equal(model.ready,true,JSON.stringify(s))
  assert.equal(s.train,1400)
  assert.equal(s.calibration,500)
  assert.equal(s.test,700)
  assert.equal(s.sampled,3000)
  assert.equal(s.testStart,T+23*DAY)
  assert.equal(s.calibrationStart,T+16*DAY)
  assert.equal(s.baselineRate,0.18)
  assert.equal(s.precision,0.5)
  assert.ok(s.auc>0.7 && s.auc<1 && s.brier<s.baselineBrier)
  const t=token('candidate',{...strong,observedAt:now})
  assert.ok(Math.abs(predict(model,t,now)-0.5)<0.04)
  const legacy=structuredClone(model)
  delete legacy.summary.networks
  assert.equal(predict(legacy,t,now),null)
  assert.equal(predict(model,{...t,source:'DEX Screener',reference:{source:'Jupiter',at:now,price:.015}},now),null)
  assert.equal(predict(model,token('other'),now),null)
  assert.equal(predict(model,{...t,eligible:false},now),null)
  assert.equal(predict(model,{...t,chain:'base'},now),null)
  assert.equal(predict(model,{...t,observedAt:now+2*DAY},now+2*DAY),null)
  assert.equal(predict(trainModel([],now),t,now),null)
  assert.equal(trainModel(rows,T+28*DAY).ready,false)
})

test('a good pooled result cannot authorize forecasts on a network with reversed ranking',()=>{
  // Preserve the pooled outcomes. On Base, all high-scored entries lose and
  // all low-scored entries win. Both groups have enough samples for testing.
  const rows=history().flatMap((r,i)=>{
    const k=i%100
    const base=(k>=15 && k<30) || k>=97
    return [base ? {...r,id:r.id.replace('solana:','base:')} : r,
      {...r,id:r.id+'b'}, {...r,id:r.id+'c'}]
  })
  const model=JSON.parse(JSON.stringify(trainModel(rows,now)))
  const check=model.summary.networks.find(r=>r.chain==='base')
  assert.equal(model.ready,true)
  assert.deepEqual(model.chains,['solana'])
  assert.equal(check.ready,false)
  assert.equal(check.auc,0)
  assert.equal(check.coverage,1)
  assert.ok(check.brier>check.baselineBrier)
  assert.equal(check.test,126)
  const t=token('candidate',{...strong,observedAt:now})
  assert.ok(predict(model,t,now)>0)
  assert.equal(predict(model,{...t,id:'base:candidate',chain:'base'},now),null)
  const missing=rows.map(r=>r.id.startsWith('base:') && r.start>=T+28*DAY ? {...r,net:null} : r)
  const revised=trainModel(missing,now)
  const network=revised.summary.networks.find(r=>r.chain==='base')
  assert.equal(revised.ready,true)
  assert.ok(network.testCoverage<0.85)
  assert.ok(network.reasons.some(r=>r.includes('coverage')))
  assert.ok(network.reasons.some(r=>r.includes('Recent')))
})

test('disputed quotes cannot enter a cohort or lock in its closing return',()=>{
  const disputed=at=>token('a',{observedAt:at,source:'DEX Screener',
    reference:{price:.012,source:'Jupiter',at}})
  assert.deepEqual(updateCohort([],[disputed(T)],T),[])
  const rows=updateCohort([],[token('a')],T)
  assert.deepEqual(updateCohort(rows,[disputed(T+DAY)],T+DAY),rows)
  const later=token('a',{price:.005,observedAt:T+DAY+MINUTE})
  const [closed]=updateCohort(rows,[later],later.observedAt)
  assert.equal(closed.net,.5*.99**2)
})

test('embargoes and held-out labels cannot change fitted parameters',()=>{
  const rows=history(), model=trainModel(rows,now)
  const changed=rows.map((r,i)=>[14,15,21,22].includes(Math.floor(i/100)) ||
    (r.start>=model.summary.testStart && i%100===0) ? {...r,net:0.2} : r)
  const result=trainModel(changed,now)
  assert.deepEqual(result.w,model.w)
  assert.deepEqual(result.scale,model.scale)
  assert.notEqual(result.summary.baselineRate,model.summary.baselineRate)
})

test('withhold poor out-of-sample skill and incomplete cohorts',()=>{
  const rows=history()
  const flipped=rows.map((r,i)=>i>=2300 ? {...r,net:i%100>60 ? 3:0.5} : r)
  const model=trainModel(flipped,now)
  assert.equal(model.ready,false)
  assert.ok(model.summary.auc<0.5)
  assert.equal(model.w,undefined)
  const gaps=rows.map((r,i)=>i%4===0 ? {...r,net:null}:r)
  assert.equal(trainModel(gaps,now).ready,false)
})

test('secondary study stays separate and reports counted historical peaks',async()=>{
  assert.equal(Object.values(cells).reduce((n,c)=>n+c[0],0),launchStudy.measured)
  assert.ok(Date.parse(launchStudy.testFrom)-Date.parse(launchStudy.trainTo)>2*DAY)
  for(const m of launchStudy.metrics) assert.ok(Math.abs(m.positives/launchStudy.test-m.baselineRate)<1e-8)
  const fixture={created:'2026-12-14T00:05:00Z',matches:{buckets:{b_launches:'1',b_grads:'0',b_bundle:'1-3'}}}
  const asOf=Date.parse('2026-12-14T00:10:00Z')
  const sample=launchContext(fixture,asOf)
  assert.equal(sample.n,cells['1|0|1-3'][0])
  assert.equal(sample.rates[0].rate,cells['1|0|1-3'][1]/sample.n)
  assert.equal(launchContext(null),null)
  assert.equal(launchContext({...fixture,created:'2026-12-14T00:04:59Z'},asOf),null)
  assert.equal(launchContext(fixture,asOf-1),null)
  assert.equal(launchContext({...fixture,matches:{buckets:{b_launches:'2-5',b_grads:'1+',b_bundle:'0'}}},asOf),null)
  assert.equal(await fetchLaunch('bad/address'),null)
})
