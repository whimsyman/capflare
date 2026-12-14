import {esc,icon,money,price,percent,factor,fmt,pct,dateTime,ageText} from './ui.js';
import {rankedSetups} from './radar.js';
import {phantomTokenLink} from './phantom.js';
import {isFreshQuote} from './freshness.js';
import {labelStage} from './outcomes.js';

const label=s=>'<span class="stage '+s.stage+'">'+labelStage(s.stage)+'</span>';
const val=n=>n==null?'—':fmt(n)+'%';
const metric=(k,v,note)=>`<div class="set-cell"><small>${k}</small><strong>${v}</strong><span>${note}</span></div>`;
const range=s=>s.breakout?`<div class="range-box">
  <div><span>Prior range · ${s.windowMinutes}m</span><b>${val(s.rangePct)}</b></div>
  <div class="range-track" title="Current price relative to the prior low and high"><i style="left:${Math.min(100,Math.max(0,s.rangePositionPct))}%"></i></div>
  <div><span>${price(s.support)}</span><span>${price(s.breakout)}</span></div></div>`:
  `<div class="range-box gathering"><span>Prior range</span><b>${s.sampleCount} prior quote${s.sampleCount===1?'':'s'}</b><span>Waiting for price history</span></div>`;

function observation(s){
  if(!s.eligible)return s.disqualifiers[0];
  if(s.stage==='Early')return 'Demand and growth agree while price is contained';
  if(s.missing.length)return s.missing[0];
  if(s.score<60)return 'Evidence is below 60 points';
  return 'Waiting for price to settle inside the prior range';
}

export function setupDetail(t,entry){
  const s=t.setup;
  if(!s)return '';
  const line=entry?'First flagged on this device at '+price(entry.price)+' · '+dateTime(entry.start)+' · '+percent((t.price/entry.price-1)*100)+' since':'';
  return `<section class="setup-analysis">
    <div class="split"><h3>Pre-breakout check</h3>${label(s)}</div>
    <p class="reason">${esc(observation(s))}</p>
    ${line?'<p>'+line+'</p>':''}
    <div class="setup-bands">${range(s)}
      <div class="level-lines"><span>To prior high <b>${s.distancePct==null?'—':s.distancePct<0?'Above range':pct(s.distancePct)}</b></span>
      <span>To prior low <b>${s.support==null?'—':t.price<s.support?'Below range':pct(100*(s.support/t.price-1))}</b></span>
      <span>Volume pace <b>${factor(s.volumeRatio)}</b></span></div>
    </div>
    <p class="fine">${s.volumeBasis?'Volume baseline · '+esc(s.volumeBasis)+'. ':''}Levels use up to 30 minutes of prior same-pool quotes. They can break in either direction.</p>
    <details class="setup-explain"><summary>Evidence · ${s.score}/100</summary>
    ${s.parts.map(([name,n,max])=>`<div class="part"><span>${esc(name)}</span><span class="bar"><i style="width:${100*n/max}%"></i></span><b>${n} / ${max}</b></div>`).join('')}
    ${s.penalty?'<p>Risk and eligibility deductions · −'+s.penalty+'</p>':''}
    ${s.reasons.length?'<p>'+s.reasons.map(esc).join(' · ')+'</p>':''}
    ${s.disqualifiers.length?'<p class="blocked">'+s.disqualifiers.map(esc).join(' · ')+'</p>':''}
    ${s.missing.length?'<p>'+s.missing.map(esc).join(' · ')+'</p>':''}
    <p>Buying by trade count · ${val(s.buyPct)}. Buying by dollar volume · ${val(s.buyVolumePct)}. Prior range narrowing · ${pct(s.compressionPct)}. Cap change in that window · ${pct(s.capGrowth)}.</p>
    </details>
  </section>`;
}

function card(t,entry,{identity,star,alternatives=()=>''}){
  const id=esc(t.id),s=t.setup;
  const age=entry?esc(ageText(Math.max(0,Date.now()-entry.start))):'';
  const demand=s.trades==null?'No trade counts':fmt(t.buys.m5,0)+' buys · '+fmt(t.sells.m5,0)+' sells';
  const reason=s.eligible?s.reasons.slice(0,2).join(' · '):s.disqualifiers.slice(1,3).join(' · ');
  return `<article class="setup-card" aria-label="${esc(t.symbol)} · ${esc(labelStage(s.stage))}">
    <div class="set-head">${star(t)}<button data-open="${id}">${identity(t,true)}</button>
      ${label(s)}<span class="evidence" title="This score measures activity. It cannot predict the chance of a gain."><span>Evidence <b>${s.score}<small>/100</small></b></span>
        <span class="evidence-track" aria-hidden="true"><i style="width:${s.score}%"></i></span></span></div>
    ${alternatives(t)}
    <button class="set-market" data-open="${id}" title="View ${esc(t.symbol)} market details">
      ${metric('Price',price(t.price),percent(t.change.m5)+' · 5m')}
      ${metric('Market cap',money(t.marketCap),money(t.liquidity)+' liquidity')}
      ${metric('Volume pace',factor(s.volumeRatio),money(t.volume.m5)+' in 5m')}
      ${metric('Buy share · 5m',val(s.buyPct),demand)}
      ${range(s)}
    </button>
    <div class="set-foot"><div class="set-observation"><span>${esc(observation(s))}</span>
    ${entry?`<small>Early at ${price(entry.price)} · ${age} ago · ${percent((t.price/entry.price-1)*100)} since</small>`:reason?'<small>'+esc(reason)+'</small>':''}</div>
    <div class="set-buttons"><button class="btn" data-open="${id}" aria-label="View ${esc(t.symbol)} chart">${icon('trend',15)} Chart</button><button class="btn" data-levels="${id}" aria-label="Set price alert for ${esc(t.symbol)}">${icon('bell',15)} Price alert</button>
    ${phantomTokenLink(t)}</div></div>
  </article>`;
}

export function matchesSetupFilters(t,filters){
  return (!filters.small||t.marketCap<=100000)&&
    (!filters.tight||t.setup.rangePct!=null&&t.setup.rangePct<=12)&&
    (!filters.solana||t.chain==='solana')&&(!filters.pace||t.setup.volumeRatio>=1.5);
}

export function setupPage({tokens,entries,filters,limit,more,empty,...tools}){
  const now=Date.now();
  const fresh=tokens.filter(t=>t.setup && isFreshQuote(t,now));
  const live=fresh.filter(t=>matchesSetupFilters(t,filters));
  const items=rankedSetups(live);
  const early=items.filter(t=>t.setup.stage==='Early');
  const building=items.filter(t=>t.setup.stage==='Building');
  const excluded=live.filter(t=>!t.setup.eligible&&t.marketCap>=10000&&t.marketCap<=1000000)
    .sort((a,b)=>b.earlyScore-a.earlyScore);
  const groups={candidates:items,early,building,excluded};
  const list=groups[filters.tab];
  const order={cap:(a,b)=>a.marketCap-b.marketCap,buys:(a,b)=>b.setup.buyPct-a.setup.buyPct,
    pace:(a,b)=>b.setup.volumeRatio-a.setup.volumeRatio,liquidity:(a,b)=>b.liquidity-a.liquidity};
  if(order[filters.order])list.sort(order[filters.order]);
  const tabs=[['candidates','Candidates'],['early','Early'],['building','Building'],['excluded','Filtered out']];
  const options=[['small','Under $100K'],['tight','Tight range'],['pace','1.5× volume'],['solana','Solana']];
  const log=new Map();
  for(const e of entries)if(!log.has(e.id))log.set(e.id,e);
  const controls=`<div class="set-intro">
    <div class="setup-overview">${icon('pulse',21)}<div><strong>${early.length} early · ${building.length} building</strong><p>Rising demand within a narrow price range · $10K–$1M market cap</p></div></div>
    <div class="set-buttons"><button class="btn" data-do="setupHistory">${icon('history',15)} Track record</button>
    <button class="btn" data-do="setupAlerts">${icon('bell',15)} Setup alerts</button></div></div>`;
  const results=`<div class="set-filters">
    <div role="group" aria-label="Setup stage" class="tabs">${tabs.map(([k,v])=>`<button class="tab" data-setup-tab="${k}" aria-pressed="${filters.tab===k}">${v} <span class="counter">${groups[k].length}</span></button>`).join('')}</div>
    <div role="group" aria-label="Setup filters" class="set-toggles">${options.map(([k,v])=>`<button data-setup-flag="${k}" aria-pressed="${!!filters[k]}" ${k==='tight'?'title="Prior range at most 12%"':''}>${filters[k]?icon('check',13):''}${v}</button>`).join('')}
    <select id="setup-order" aria-label="Sort setups">${[['evidence','Evidence'],['pace','Volume pace'],['buys','Buy share'],['cap','Smallest cap'],['liquidity','Liquidity']].map(([k,v])=>`<option value="${k}" ${filters.order===k?'selected':''}>${v}</option>`).join('')}</select>
    </div>
    </div>
    <p class="set-summary">${filters.tab==='excluded'?'These tokens failed one or more early checks.':early.length===0?'No token meets all the Early checks right now. Building means the evidence is incomplete.':'Early requires accelerating volume, buying pressure, growth and at least 60 evidence points.'}
      <button data-do="method">Scoring criteria ${icon('right',13)}</button></p>
    ${list.length?`<div class="setup-list">${list.slice(0,limit).map(t=>card(t,log.get(t.id),tools)).join('')}</div>${more(list.length)}`:
      empty('pulse',!fresh.length?'Waiting for fresh quotes':'No matches right now',fresh.length && fresh.length!==live.length?'Try clearing your filters to see more tokens.':'This list updates with every scan.',
        '<button class="btn" data-do="resetSetups">Show all candidates</button>')}`;
  return {controls,results};
}
