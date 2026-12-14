import { ageText, dateTime, esc, fmt, icon, pct } from './ui.js'
import { labelStage, multiples, stats, checkpointStats } from './outcomes.js'
import { launchStudy } from './model.js'

const num = n => Number.isFinite(n) ? fmt(n,0) : '—'
const rate = (r,digits=1) => Number.isFinite(r) ? fmt(100*r,digits)+'%' : '—'
const ratio = (a,b) => b ? rate(a/b) : '—'
const stamp = ms => Number.isFinite(ms) ? esc(dateTime(ms)) : '—'
const ago = (ms,now) => esc(ageText(Math.max(0,now-ms)))+' ago'
const metric = (label,value,tone='') => `<div><span>${label}</span><b class="${tone}">${value}</b></div>`
const median = r => Number.isFinite(r) ? pct(100*r) : '—'
const tone = r => r>0 ? 'up' : r<0 ? 'negative' : ''
const clamp = n => Number.isFinite(n) ? Math.min(100,Math.max(0,n)) : 0
const day = iso => new Date(iso).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'})

export function checkpointView(results){
  const rows=results?.filter(r=>r.elapsed>0 && r.n>=0 && r.n<=r.elapsed) || []
  if(!rows.length)return ''
  return `<div class="checkpoint-view"><table aria-label="Historical price changes after signals">
    <thead><tr><th>After</th><th>Recorded</th><th>Higher</th><th>Median</th><th>Middle 50%</th></tr></thead>
    <tbody>${rows.map(r=>`<tr><th scope="row">${r.minutes===15?'15m':num(r.minutes/60)+'h'}</th>
      <td>${num(r.n)} / ${num(r.elapsed)}</td><td>${ratio(r.up,r.n)}</td>
      <td class="${tone(r.median)}">${median(r.median)}</td><td>${r.n>=4?median(r.lower)+' to '+median(r.upper):'—'}</td></tr>`).join('')}</tbody></table></div>`
}
function observed(report,log,now) {
  const cloud=!!report?.stats
  const s=cloud ? report.stats : stats(log,now)
  const stages=['Watch','Accelerating','Breakout'].map(stage=>({
    stage, ...(cloud ? report.stageStats?.find(r=>r.stage===stage) : stats(log.filter(e=>e.stage===stage),now))
  }))
  const stale=cloud && (report.failure || now-report.asOf>600_000)
  const source=cloud ? 'Cloud · '+ago(report.asOf,now) : 'This device'
  let offset=0
  const segments=stages.map((r,i)=>{
    const share=s.count ? clamp(100*r.count/s.count) : 0
    const arc=`<circle class="lab-s${i}" cx="60" cy="60" r="51" pathLength="100"
      stroke-dasharray="${share} ${100-share}" stroke-dashoffset="${-offset}" />`
    offset+=share
    return arc
  }).join('')
  const starts=(cloud?report.signals:log)?.filter(e=>!e.final&&e.start+86400000>now).map(e=>e.start) || []
  const first=starts.length ? Math.min(...starts)+86400000 : null
  const pending=s.count-s.mature
  const checkpoints=checkpointView(cloud?report.checkpoints?.overall:checkpointStats(log,now))
  return `<section class="lab-card lab-wide lab-outcomes">
    <div class="lab-head"><h2>Signal outcomes</h2><span class="${stale?'warn':''}">${stale?'Delayed · ':''}${source}</span></div>
    <div class="lab-values">
      ${metric('Tracking',num(pending))}${metric('24h closes',num(s.settled))}${metric('Missed closes',num(s.missed))}
      ${metric('Median 24h',median(s.median),tone(s.median))}
    </div>
    <div class="lab-comparison">
      <div><h3>Signals by stage</h3><div class="lab-stage">
      <div class="lab-ring">
        <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="51"/>${segments}</svg>
        <b>${num(s.count)}</b><span>Signals</span>
      </div>
      <table class="lab-ledger" aria-label="24-hour outcomes by entry stage"><thead><tr><th>Entry stage</th><th>Total</th><th>Closed</th><th>Median</th></tr></thead>
        <tbody>${stages.map((r,i)=>`<tr><th scope="row"><i class="lab-s${i}"></i>${labelStage(r.stage)}</th>
          <td>${num(r.count)}</td><td>${num(r.settled)}</td><td class="${tone(r.median)}">${median(r.median)}</td></tr>`).join('')}</tbody>
      </table>
      </div></div>
      <div><h3>Returns after entry</h3>${checkpoints?checkpoints+'<p>Recorded counts quotes from completed windows. Higher shows the share that rose above the entry price.</p>':
        '<div class="lab-awaiting">'+icon('clock',18)+'<span>Checkpoint results are unavailable for this sample.</span></div>'}</div>
    </div>
    ${s.mature ? `<div class="lab-milestones"><h3>Milestones within 24 hours</h3><div class="lab-peak">
      ${[...multiples.map((k,i)=>[k+'×',s.hits[i]]),['$1M cap',s.million],['−50%',s.halved]].map(([label,hits],i)=>
        `<div class="lab-hit"><span>${label}</span><div><i class="${i===5?'lab-loss':''}" style="width:${clamp(100*hits/s.mature)}%"></i></div>
          <b>${num(hits)}</b> ${ratio(hits,s.mature)}</div>`).join('')}
      </div><p>${num(s.winners)} closed higher and ${num(s.settled-s.winners)} closed flat or lower. One signal can reach several milestones. Rates include all ${num(s.mature)} elapsed windows, even those with missing closes.</p></div>` :
      `<div class="lab-pending">${icon('clock',17)}<div><strong>${first?(cloud&&report.signals.length<s.count?'A 24h window ends ':'Next 24h window ends ')+stamp(first):pending?'Waiting for closing prices':'Waiting for qualifying signals'}</strong>
        <p>As windows close, see how often prices hit 2×, 5×, 10× or 100×, fall by half, or reach a $1M market cap.</p></div></div>`}
    <p>Results cover up to 14 days and exclude trading costs. Each close uses the first fresh quote within five minutes after its checkpoint. The median excludes missing closes. Scans can miss highs and lows.${!cloud?' Keep Capflare open to collect local results.':''}</p>
  </section>`
}

function historic() {
  const h=launchStudy
  const max=Math.max(...h.metrics.map(m=>m.precision))
  return `<section class="lab-card">
    <div class="lab-head"><h2>Historical launch study</h2><a href="https://pumpdata.fun/record" target="_blank" rel="noreferrer">pumpdata.fun ${icon('outward',14)}</a></div>
    <p>${num(h.test)} pump.fun launches in the test period · ${day(h.testFrom)} – ${day(h.testTo)}, ${h.to.slice(0,4)}</p>
    <div class="lab-hist">
      <div class="lab-pair lab-key"><span>Peak</span><span></span><span><i></i>Top 10%</span><span><i></i>All</span><span>Lift</span></div>
      ${h.metrics.map(m=>`<div class="lab-pair">
        <strong>${m.multiple}×</strong><div class="lab-twin" aria-hidden="true"><i style="width:${100*m.precision/max}%"></i><i style="width:${100*m.baselineRate/max}%"></i></div>
        <b>${rate(m.precision,2)}</b><span>${rate(m.baselineRate,2)}</span><span>${fmt(m.lift,2)}×</span>
      </div>`).join('')}
    </div>
    <p>A <strong>separate model</strong> ranked launches by deployer history and early buyers. Each row shows how often market cap reached that multiple of its five-minute value in the next 24 hours.</p>
    <details><summary>Study design and limits</summary>
      <p>Of ${num(h.launches)} launches from ${day(h.from)} to ${day(h.to)}, ${num(h.measured)} (${rate(h.coverage)}) met the provider’s pricing, capitalization and data coverage criteria. We trained on ${num(h.train)} through ${day(h.trainTo)}, skipped two days, then tested the remaining period.</p>
      <p>For each multiple we compared the top tenth of ranked launches with all test launches. Ties split proportionally. Lift divides those two rates. Peaks exclude fees and slippage and may have been impossible to trade. The source groups every peak above 20× together.</p>
    </details>
  </section>`
}

function validation(report,localModel,now) {
  const remote=!!report?.model
  const model=remote ? report.model : localModel
  const s=model?.summary
  if(!s) return '<section class="lab-card"><div class="lab-head"><h2>Forecast validation</h2></div><div class="lab-awaiting">'+icon('clock',18)+'<span>Validation data are unavailable. Live probability estimates stay hidden until a model passes the checks.</span></div></section>'
  const stale=now-model.trainedAt>36*3600000 || remote && (report.failure || now-report.asOf>600_000 || now<report.asOf)
  const cleared=model.ready && s.networks?.some(n=>n.ready)
  const status=stale?'Evaluation expired':cleared?'Checks passed':s.days<30?'Collecting outcomes':'Estimates withheld'
  const evaluated=Number.isFinite(s.brier)
  // The collector refreshes between evaluations. Keep all validation counts
  // on one snapshot so the entry count reconciles with the outcomes below.
  const collection=remote ? ' The cloud collector has logged '+num(report.observations)+' entries since '+stamp(report.started)+'.' : ''
  return `<section class="lab-card">
    <div class="lab-head"><h2>Forecast validation</h2><span class="${cleared&&!stale?'up':''}">${status}</span></div>
    <p>Can a token double after 24 hours with a modeled 1% cost on each side? This test includes eligible tokens even when they never triggered a signal.</p>
    <div class="lab-progress">
      <div><strong>${num(s.days)} days measured · 30 required</strong><span>${num(s.sampled)} entries at evaluation</span></div>
      <div class="lab-track" role="progressbar" aria-label="Minimum observation days" aria-valuemin="0" aria-valuemax="30" aria-valuenow="${Math.min(30,s.days)}"><i style="width:${clamp(s.days/30*100)}%"></i></div>
    </div>
    <div class="lab-values ${s.days>=30?'lab-validation':''}">
      ${metric('In progress',num(s.pending))}${metric('Known exits',num(s.labeled))}
      ${metric('Missing exits',num(s.missing))}${metric('Coverage',s.labeled+s.missing ? rate(s.coverage) : '—')}
      ${s.days>=30 ? metric('Training',num(s.train))+metric('Calibration',num(s.calibration))+metric('Holdout',num(s.test)) : ''}
    </div>
    ${evaluated?`<p>On unseen dates, the highest-ranked tenth doubled ${rate(s.precision,2)} of the time versus ${rate(s.baselineRate,2)} overall. Lift was ${fmt(s.lift,2)}×.</p>`:''}
    <p>${s.labeled?num(s.positives)+' of '+num(s.labeled)+' measured entries doubled after costs. ':''}${s.days<30?'Days count once the 24h exit windows close. ':!model.ready?esc(s.reasons?.[0])+' ':''}Last evaluation ${stamp(model.trainedAt)} used up to 60 days of entries.${collection}</p>
    <details><summary>How forecasts qualify</summary>
      <p>The model uses the first available quote from 24 hours to 24 hours and 15 minutes after entry. Missing exits lower coverage and can bias results. Each day counts after its outcomes mature. Testing uses the newest dates, separate from training and calibration, with two days skipped between each period.</p>
      <p>Minimums are 800 training, 300 calibration and 400 holdout observations with both outcomes sufficiently represented, plus 85% coverage. Predictions must beat a constant rate on average and on at least 60% of test days, show at least 1.25× lift, and pass ranking and calibration checks.</p>
      <p>Each network must also pass coverage, ranking and calibration checks on its own, with at least 200 training, 75 calibration and 100 test cases.</p>
      ${(s.networks||[]).map(n=>'<p>'+esc(n.chain)+' · '+num(n.test)+' test cases · '+(n.ready?'Passed':esc(n.reasons[0]))+'</p>').join('')}
      ${evaluated?`<p>Probability error (Brier score) ${fmt(s.brier,5)} vs ${fmt(s.baselineBrier,5)} for the constant baseline. Lower is better. Ranking AUC ${fmt(s.auc,3)}. Calibration error ${rate(s.ece,2)}.</p>`:''}
      ${(s.reasons||[]).slice(1).map(r=>'<p>'+esc(r)+'</p>').join('')}
    </details>
  </section>`
}

export function labHTML(report, log=[], localModel=null) {
  const now=Date.now()
  return `<div class="lab">${observed(report,log,now)}${validation(report,localModel,now)}${historic()}</div>`
}
