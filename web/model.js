// Portable, deterministic forward study. This model never trains on the
// separate launch study: different population, feature clocks and outcome.
import { cells, launchStudy } from './launch-study.js'
import { reliableQuote } from './freshness.js'
import { freshQuotesById, quoteTime } from './signals.js'
export { launchStudy }

const DAY = 86_400_000
const GRACE = 15 * 60_000
const RETENTION = 60 * DAY
const VERSION = 1
const COST = 0.01
const finite = Number.isFinite
const bounded = v => Math.max(-1, Math.min(1, v))
const dayOf = row => Math.floor(row.start / DAY)
const chainOf = row => row.id.split(':')[0]

function candidate(t) {
  return t.eligible === true && t.stage !== 'Danger' && t.marketCap >= 10_000 &&
    t.marketCap <= 3_000_000 && t.liquidity >= 5_000 && finite(t.price) && t.price > 0
}

// Store signed hundredths. All transformations use entry-time information and
// fixed bounds. Missing holder quality has a separate indicator.
function features(t) {
  const j = t.staleFlow ? null : t.jupiter
  return [
    Math.log(t.marketCap/150_000)/3,
    Math.log(t.liquidity/30_000)/3,
    Math.log(1+(t.age ?? DAY)/60_000)/5-1,
    (t.change?.m5 ?? 0)/30, (t.change?.h1 ?? 0)/100,
    Math.log(1+(t.acceleration ?? 0))/2-0.5,
    Math.log(1+(t.trades ?? 0))/3-1,
    Math.log(1+(t.volume?.m5 ?? 0)/t.liquidity),
    2*(t.buyShare ?? 0.5)-1,
    (t.earlyScore ?? 50)/50-1, (t.riskScore ?? 50)/50-1,
    (j?.organicScore ?? 50)/50-1, finite(j?.organicScore) ? 1 : 0,
    (j?.topHoldersPercentage ?? 40)/40-1,
    (t.liquidityChange ?? 0)/20, (t.holderChange ?? 0)/10,
    t.boosted ? 1 : 0
  ].map(v=>finite(v) ? Math.round(100*bounded(v)) : 0)
}
const WIDTH = features({}).length

// Persist active between scans, append archive exactly once to private storage.
// For local use, the entire unpartitioned array can be passed to every call.
export function splitCohort(rows) {
  const active = [], archive = []
  for (const r of rows) (r.end == null ? active : archive).push(r)
  return {active, archive}
}

export function dueQuotes(rows, now=Date.now()) {
  const due = []
  for (const r of rows) {
    const late = now - r.start - DAY
    if (r.v !== VERSION || r.end != null || late < -60_000 || late > GRACE) continue
    const [chain,address] = r.id.split(':')
    due.push({chain,address})
  }
  return due
}

export function updateCohort(rows, tokens, now=Date.now()) {
  const market = freshQuotesById(tokens, now)
  const next = []
  for (const r of rows) {
    if (r.v !== VERSION || now-r.start > RETENTION) continue
    if (r.end != null) {
      next.push(r)
      const t = market.get(r.id)
      if (t && r.end >= quoteTime(t)) market.delete(r.id)
      continue
    }
    const t = market.get(r.id)
    market.delete(r.id)
    const due = r.start+DAY
    // Sample exits even after momentum, liquidity or signal quality collapse.
    // Never substitute a stale mark, an intraday high or a late observation.
    const observed = t && quoteTime(t)>=due && t.observedAt<=due+GRACE
    if (!observed && now<=due+GRACE) {
      next.push(r)
      continue
    }
    const net = observed ? t.price/r.entry * (1-COST)**2 : null
    next.push({...r, end:observed ? t.observedAt : now, net:finite(net) ? net : null})
  }
  for (const t of market.values()) {
    if (!candidate(t)) continue
    next.push({v:VERSION,id:t.id,start:t.observedAt,entry:t.price,x:features(t)})
  }
  return next
}

const hit = r => Number(r.net >= 2)
const wins = rows => rows.reduce((n,r)=>n+hit(r),0)
const logit = p => Math.log(p/(1-p))
const sigmoid = x => 1/(1+Math.exp(-x))
function linear(w,x) {
  let z = 0
  for(let i=0;i<WIDTH;i++) z+=w[i]*x[i]
  return w[WIDTH]+z/100
}

// L2 logistic regression with a free intercept. A fixed step avoids fitting a
// learning rate on the holdout. The feature vector has squared norm <= WIDTH.
function fit(rows) {
  const w = Array(WIDTH+1).fill(0)
  const gradient = new Float64Array(WIDTH+1)
  w[WIDTH] = logit(wins(rows)/rows.length)
  for(let k=0;k<75;k++) {
    gradient.fill(0)
    for (const r of rows) {
      const error = sigmoid(linear(w,r.x))-hit(r)
      for (let j=0;j<WIDTH;j++) gradient[j]+=error*r.x[j]/100
      gradient[WIDTH]+=error
    }
    for(let j=0;j<=WIDTH;j++) {
      const penalty = j===WIDTH ? 0 : 0.002*w[j]
      w[j]-=0.35*(gradient[j]/rows.length+penalty)
    }
  }
  return w
}

// Platt scaling on a later partition. Solve for intercept and slope together
// with a small ridge toward the identity transform and bounded Newton steps.
function calibrate(rows, w) {
  let a=0, b=1
  for(let k=0;k<16;k++) {
    let aa=1, ab=0, bb=1, da=a, db=b-1
    for(const r of rows) {
      const z=linear(w,r.x), p=sigmoid(a+b*z), v=p*(1-p)
      da+=p-hit(r)
      db+=z*(p-hit(r))
      aa+=v
      ab+=v*z
      bb+=v*z*z
    }
    const det=aa*bb-ab*ab
    a-=bounded((bb*da-ab*db)/det)
    b-=bounded((aa*db-ab*da)/det)
  }
  return [a,b]
}

// Top-decile precision uses fractional inclusion at ties. AUC assigns half
// credit to tied pairs. Calibration error uses ten fixed probability bins.
function validate(rows,w,[a,b],baseline) {
  const ranked = rows.map(r=>({day:dayOf(r),y:hit(r),p:sigmoid(a+b*linear(w,r.x))}))
    .sort((l,r)=>r.p-l.p)
  const n=ranked.length, positives=wins(rows), baselineRate=positives/n
  let brier=0, baselineBrier=0, concordant=0, seen=0, topHits=0
  const bins=Array(10).fill(0), daily=new Map()
  for(const {p,y,day} of ranked) {
    const err=(p-y)**2, ref=(baseline-y)**2
    brier+=err
    baselineBrier+=ref
    daily.set(day,(daily.get(day)||0)+ref-err)
    bins[Math.min(9,Math.floor(p*10))]+=p-y
  }
  for(let i=0;i<n;) {
    let j=i, groupHits=0
    while (j<n && ranked[i].p===ranked[j].p) groupHits+=ranked[j++].y
    const negatives=j-i-groupHits
    concordant+=negatives*(seen+groupHits/2)
    seen+=groupHits
    topHits+=groupHits*Math.max(0,Math.min(1,(n/10-i)/(j-i)))
    i=j
  }
  const precision=topHits/(n/10)
  return {brier:brier/n, baselineBrier:baselineBrier/n, baselineRate, precision,
    lift:precision/baselineRate, auc:concordant/(positives*(n-positives)),
    ece:bins.reduce((s,b)=>s+Math.abs(b),0)/n,
    improvedDays:[...daily.values()].filter(delta=>delta>0).length,
    testDays:daily.size, testPositives:positives}
}

function checkSkill(metrics, slope, reasons) {
  if(slope<=0 || metrics.auc<0.6 || metrics.lift<1.25) reasons.push('Insufficient holdout ranking skill.')
  if(metrics.brier>=metrics.baselineBrier || metrics.testDays<7 ||
      metrics.improvedDays<0.6*metrics.testDays) reasons.push('No consistent edge over the constant baseline.')
  if(metrics.ece>Math.min(0.05,metrics.baselineRate*0.35)) reasons.push('Calibration error too high.')
}

// Evaluate the frozen pooled fit on each network. A large, well-ranked
// network can otherwise conceal poor ranking or calibration on another.
// The comparison rate is known from that network's calibration period.
function networkChecks(matured,labeled,train,calibration,test,testStart,w,scale,now) {
  const groups=new Map()
  for(const r of matured) {
    const chain=chainOf(r)
    if(!groups.has(chain)) groups.set(chain,{chain,total:0,labeled:0,due:0,train:[],calibration:[],test:[]})
    const group=groups.get(chain)
    group.total++
    if(dayOf(r)>=testStart) group.due++
  }
  for(const r of labeled) groups.get(chainOf(r)).labeled++
  for(const [name,rows] of [['train',train],['calibration',calibration],['test',test]]) {
    for(const r of rows) groups.get(chainOf(r))[name].push(r)
  }
  return [...groups.values()].map(g=>{
    const reasons=[]
    const result={chain:g.chain,train:g.train.length,calibration:g.calibration.length,test:g.test.length,
      coverage:g.labeled/g.total,testCoverage:g.due ? g.test.length/g.due : 0,reasons}
    if(result.coverage<0.85 || result.testCoverage<0.85) reasons.push('Network endpoint coverage below 85%.')
    if(!g.test.some(r=>now-r.end<=2*DAY)) reasons.push('Recent network endpoints are missing.')
    for(const [name,set,min,events] of [['training',g.train,200,10],['calibration',g.calibration,75,5],['test',g.test,100,5]]) {
      const positive=wins(set)
      if(set.length<min || Math.min(positive,set.length-positive)<events) {
        reasons.push('Need '+min+' network '+name+' quotes including '+events+' examples of each outcome.')
      }
    }
    if(!reasons.length) {
      Object.assign(result,validate(g.test,w,scale,wins(g.calibration)/g.calibration.length))
      checkSkill(result,scale[1],reasons)
    }
    return {...result,ready:!reasons.length}
  })
}

// UTC launch-day cohorts, oldest first. Two entire entry days are excluded
// around each split so even the latest 24h+15m label precedes the next input.
export function trainModel(rows, now=Date.now()) {
  const unique=new Map()
  for(const r of rows) {
    if (r.v!==VERSION || typeof r.id!=='string' || !r.id.includes(':') || !finite(r.start) || r.start>now || now-r.start>RETENTION ||
        !Array.isArray(r.x) || r.x.length!==WIDTH || !r.x.every(v=>finite(v)&&Math.abs(v)<=100)) continue
    unique.set(r.id+'@'+r.start,r)
  }
  const sampled=[...unique.values()]
  const matured=sampled.filter(r=>r.start+DAY+GRACE<=now)
  const labeled=matured.filter(r=>finite(r.net) && r.net>=0 && finite(r.end) && r.end>=r.start+DAY && r.end<=r.start+DAY+GRACE)
  const days=[...new Set(matured.map(dayOf))].sort((a,b)=>a-b)
  const reasons=[]
  const summary={
    sampled:sampled.length,pending:sampled.length-matured.length,
    missing:matured.length-labeled.length,labeled:labeled.length,
    positives:wins(labeled),days:days.length,coverage:matured.length ? labeled.length/matured.length : 0,
    train:0, calibration:0, test:0, brier:null, baselineBrier:null, precision:null,
    baselineRate:null,lift:null,auc:null,ece:null,networks:[],reasons
  }
  const model={version:VERSION,ready:false,trainedAt:now,summary}
  if (days.length<30) reasons.push('Need 30 UTC days of matured cohorts.')
  if (matured.length && summary.coverage<0.85) reasons.push('Less than 85% of endpoint quotes observed.')
  if (days.length<30) return model

  const testStart=days.at(-Math.max(7,Math.floor(days.length/5)))
  const calibrationStart=days[days.indexOf(testStart)-2-Math.max(5,Math.floor(days.length/6))]
  const train=labeled.filter(r=>dayOf(r)<calibrationStart-2)
  const calibration=labeled.filter(r=>dayOf(r)>=calibrationStart && dayOf(r)<testStart-2)
  const test=labeled.filter(r=>dayOf(r)>=testStart)
  Object.assign(summary,{train:train.length,calibration:calibration.length,test:test.length,
    calibrationStart:calibrationStart*DAY,testStart:testStart*DAY})
  if(test.length < 0.85*matured.filter(r=>dayOf(r)>=testStart).length) reasons.push('Test coverage below 85%.')
  if(!test.some(r=>now-r.end<=2*DAY)) reasons.push('Recent endpoint data are missing.')
  for(const [name,set,min,events] of [['training',train,800,40],['calibration',calibration,300,15],['test',test,400,20]]) {
    const positive=wins(set)
    if(set.length<min || Math.min(positive,set.length-positive)<events) {
      reasons.push('Need '+min+' '+name+' quotes including '+events+' examples of each outcome.')
    }
  }
  if(reasons.length) return model
  const w=fit(train), scale=calibrate(calibration,w)
  Object.assign(summary,validate(test,w,scale,wins(calibration)/calibration.length))
  checkSkill(summary,scale[1],reasons)
  if(reasons.length) return model
  summary.networks=networkChecks(matured,labeled,train,calibration,test,testStart,w,scale,now)
  const chains=summary.networks.filter(r=>r.ready).map(r=>r.chain)
  if(!chains.length) reasons.push('No network passed its own validation checks.')
  if(!reasons.length) Object.assign(model,{ready:true,w,scale,chains})
  return model
}

export function predict(model,t,now=Date.now()) {
  // Version 1 describes the unchanged feature schema. Older reports only
  // counted network rows and lack the per-network validation below.
  if(model?.ready!==true || model.version!==VERSION || !t || !candidate(t) ||
      !Array.isArray(model.chains) || !model.chains.includes(t.chain) ||
      !Array.isArray(model.summary?.networks) || !model.summary.networks.some(r=>r?.chain===t.chain && r.ready===true) ||
      !finite(model.trainedAt) || now-model.trainedAt>36*3_600_000 || model.trainedAt>now+60_000 ||
      !reliableQuote(t,now) ||
      !Array.isArray(model.w) || model.w.length!==WIDTH+1 || !model.w.every(finite) ||
      !Array.isArray(model.scale) || model.scale.length!==2 || !model.scale.every(finite) || model.scale[1]<=0) return null
  const [a,b]=model.scale
  const z=a+b*linear(model.w,features(t))
  return finite(z) ? sigmoid(z) : null
}

// Reference frequencies only. These describe launches measured at minute 5,
// including those that later stopped trading. Never feed them into predict().
export function launchContext(launch, now=Date.now()) {
  // The latest launch in the last UTC day could have an outcome as late as
  // 00:05 two days later. Exclude overlapping cohorts and unfinished entries.
  const birth=Date.parse(launch?.created)
  if(!finite(birth) || birth<Date.parse(launchStudy.to)+2*DAY+300_000 || now-birth<300_000) return null
  const b=launch?.matches?.buckets
  if (!b) return null
  const values=cells[[b.b_launches,b.b_grads,b.b_bundle].join('|')]
  if (!values || values[0]<500) return null
  const [n,...hits]=values
  return {n,days:launchStudy.days,
    brief:b.b_launches+' deployer launch'+(b.b_launches==='1'?'':'es')+' · '+
      b.b_grads+' prior graduations · '+b.b_bundle+' buyers in the first 10s',
    rates:hits.map((count,i)=>({multiple:launchStudy.metrics[i].multiple,hits:count,rate:count/n}))}
}

const launchCache=new Map()
let launchResume=0
export async function fetchLaunch(mint,signal) {
  if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return null
  if(launchCache.has(mint)) return launchCache.get(mint)
  if(Date.now()<launchResume) return null
  try {
    const timeout=AbortSignal.timeout(6000)
    const res=await fetch('https://pumpdata.fun/free/launch/'+mint, {
      signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
      credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'
    })
    if(res.status===429 || res.status===402) {
      const delay=Number(res.headers.get('retry-after'))*1000
      launchResume=Date.now()+Math.max(delay||0,300_000)
    }
    if(!res.ok) return null
    const launch=await res.json()
    if(launch.mint!==mint) return null
    const context=launchContext(launch)
    if(context) launchCache.set(mint,context)
    return context
  } catch { return null }
}
