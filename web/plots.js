import {fetchHistory} from './history.js';
import {archive} from './cloud.js';
import {esc, price, money, percent, ageText} from './ui.js';
import {HOUR, DAY} from './signals.js';
import {comparison,reliableQuote} from './freshness.js';

const samples=new Map(), cache=new Map(), pending=new Map();
const minute=60_000;
let serial=0;
const clocks=new Map();
function timeLabel(ms,day=false,seconds=false){
  const key=Number(day)*2+Number(seconds);
  if(!clocks.has(key)) clocks.set(key,new Intl.DateTimeFormat([],{
    weekday:day?'short':undefined,hour:'numeric',minute:'2-digit',second:seconds?'2-digit':undefined
  }));
  return clocks.get(key).format(ms);
}
const quoteTime=t=>t.priceAt ?? t.observedAt;
const provider=(t,metric)=> (metric==='cap'?t.capSource:t.priceSource) || t.source;
const positive=v=>Number.isFinite(v)&&v>0;
const sameAsset=(t,p)=>(!p.id || p.id===t.id) && (p.pairAddress===undefined || p.pairAddress===t.pairAddress);
const sameFeed=(t,p,metric)=>sameAsset(t,p) && (!provider(p,metric)||provider(p,metric)===provider(t,metric));

export function observe(tokens, now) {
  for(const t of tokens){
    if(!reliableQuote(t,now)) continue;
    const time=quoteTime(t);
    let history=samples.get(t.id);
    if(history?.last.time>=time) continue;
    // Start a new trace on a pool or provider switch. A price from a second
    // venue is never a change in the first venue's price.
    if(!history || history.last.pairAddress!==t.pairAddress || history.last.source!==t.source ||
        !sameFeed(t,history.last,'price') || !sameFeed(t,history.last,'cap')){
      history={past:[],ticks:[]};
      samples.set(t.id,history);
    }
    const {past,ticks}=history;
    history.last={time,price:t.price,cap:t.marketCap,pairAddress:t.pairAddress,liquidity:t.liquidity,
      volume:{m5:t.volume?.m5},source:t.source,priceSource:t.priceSource,capSource:t.capSource,id:t.id};
    ticks.push(history.last);
    // Keep all observed quotes for the five-minute view. Compact older
    // observations into minute snapshots without inventing OHLC values.
    while(ticks[0]?.time<now-6*minute) {
      const tick=ticks.shift();
      if(Math.floor(past.at(-1)?.time/minute)===Math.floor(tick.time/minute)) past.pop();
      past.push(tick);
    }
    while(past[0]?.time<now-DAY) past.shift();
  }
  for(const [id,history] of samples) if(history.last.time<now-DAY) samples.delete(id);
  for(const [id,data] of cache) if(data.time<now-DAY) cache.delete(id);
}
function localQuotes(t,recent=false) {
  const history=samples.get(t.id);
  if(!history || history.last.pairAddress!==t.pairAddress || history.last.source!==t.source ||
     !sameFeed(t,history.last,'price') || !sameFeed(t,history.last,'cap')) return [];
  // At most one archived sample per minute. Rescoring needs only the last
  // half hour, even if a scanner has been running all day.
  const past=recent?history.past.slice(-31):history.past;
  return past.concat(history.ticks);
}
export function recentQuotes(t){
  return localQuotes(t,true).filter(p=>p.time>=t.observedAt-30*minute && p.time<quoteTime(t));
}
async function cached(key,task,ttl){
  const stored=cache.get(key);
  if(stored && Date.now()-stored.time<ttl) return stored.values;
  if(!pending.has(key)) pending.set(key,Promise.resolve().then(task).catch(()=>[]).then(values=>{
    pending.delete(key);
    // An outage must not continually re-date expired data or exchange rates.
    cache.set(key,{time:Date.now(),values});
    return values;
  }));
  return pending.get(key);
}
const changeKey=h=>h<1?'m5':'h'+h;
const rangeLabel=h=>h<1?'5m':h+'h';

// Price and cap have independent baselines. Token-only archives have no
// verified pool or provider, and converted bars use today's exchange rate.
export function periodChange(t,hours,metric,local,remote=[],now=t.observedAt) {
  const cap=metric==='cap', value=cap?t.marketCap:t.price, end=quoteTime(t);
  if(!reliableQuote(t,now) || !positive(value)) return null;
  const target=end-hours*HOUR, tolerance=hours<1?65_000:120_000;
  let best=null;
  function consider(p,source) {
    const previous=cap?p.cap:p.price;
    if(!positive(previous) || !Number.isFinite(p.time) || p.time>=end || p.time<t.createdAt ||
       Math.abs(p.time-target)>tolerance || p.estimated || p.estimate) return;
    if(best&&Math.abs(p.time-target)>=Math.abs(best.time-target)) return;
    const change=(value/previous-1)*100;
    if(Number.isFinite(change)) best={time:p.time,change,source};
  }
  for(const p of local) if(sameFeed(t,p,metric)) consider(p,provider(t,metric));
  if(!cap && !remote.estimated && t.pairAddress && sameAsset(t,remote) &&
     provider(t,'price')===t.source) {
    for(const p of remote) if(sameAsset(t,p)) consider(p,remote.source||'Market candles');
  }
  if(best) return best;
  const change=t.change?.[changeKey(hours)];
  return !cap && provider(t,'price')===t.source && Number.isFinite(change) && change>=-100 &&
    (!t.createdAt || t.createdAt<=target) ? {time:null,change,source:t.source} : null;
}
export function capBaseline(t,hours,observations) {
  const basis=periodChange(t,hours,'cap',observations);
  return basis?{time:basis.time,change:basis.change}:null;
}

export function buildSeries(t,hours,metric,local,remote,cloud,detail=true,fit=false,now=t.observedAt) {
  const fresh=reliableQuote(t,now);
  const end=fresh?quoteTime(t):now;
  const width=hours*HOUR;
  let start=end-width;
  const cap=metric==='cap';
  const byTime=new Map();
  const add=(p,source,stream,interval)=>{
    const value=cap?p.cap:p.price;
    if(!positive(value)||!Number.isFinite(p.time)||p.time<start||p.time>end||!sameAsset(t,p)||
       p.estimate || p.time<t.createdAt) return;
    byTime.set(p.time,{time:p.time,value,source,stream,interval});
  };
  const interval=remote.intervalMs || (hours>6?5*minute:minute);
  const source=provider(t,metric)||'Local quotes';
  for(const p of local) if(p.time<quoteTime(t)&&sameFeed(t,p,metric)) add(p,source,'quote',p.source?minute:null);
  if(fresh) add({time:end,price:t.price,cap:t.marketCap},source,'quote',minute);
  if(!cap && sameAsset(t,remote)) {
    // Prefer recorded quotes wherever the device has coverage. In particular,
    // alternating converted closes with USD ticks would draw spurious spikes.
    const covered=new Set([...byTime.keys()].map(time=>Math.floor(time/interval)));
    for(const p of remote) if(!covered.has(Math.floor(p.time/interval)))
      add(p,remote.source||'Market candles','bars',interval);
  }
  // Legacy archive records only identify the token. Keep them separate,
  // earlier than verified observations and out of pool-specific changes.
  const earliest=Math.min(...byTime.keys());
  if(detail) for(const p of cloud) {
    if(p.time<earliest) add(p,'Token archive (pool unknown)','archive',p.cap==null?5*minute:3*minute);
  }
  const points=[...byTime.values()].sort((a,b)=>a.time-b.time);
  const measured=points.length, first=points[0]?.time;
  const canFit=measured>1 && detail && first>start+width*.12;
  if(fit && canFit) start=first;
  const x0=detail?start:first??start;
  const min=measured?Math.min(...points.map(p=>p.value)):null;
  const max=measured?Math.max(...points.map(p=>p.value)):null;
  const range=max-min;
  const gap=hours<1?105_000:hours>6?750_000:390_000;
  const segments=[];
  for(const point of points) {
    const prev=segments.at(-1)?.at(-1);
    const limit=prev?.interval && point.interval ? Math.max(prev.interval,point.interval)*1.75 : gap;
    point.breakBefore=!!prev && (prev.stream!==point.stream || point.time-prev.time>limit);
    if(!prev||point.breakBefore) segments.push([]);
    point.x=(point.time-x0)/Math.max(end-x0,1);
    point.y=range?(max-point.value)/range:.5;
    segments.at(-1).push(point);
  }
  const basis=periodChange(t,hours,metric,local,remote,now);
  return {start,end,min,max,measured,first,segments,points,canFit,gap,range:rangeLabel(hours),fresh,
    delta:basis?.change??null,basis,partial:measured<2||first-start>Math.min(width*.1,360_000)||
      segments.length>1||points.at(-1)?.time<end-gap};
}

// Only completed OHLC bars can establish highs and lows.
export function candleSeries(t,hours,remote,now=t.observedAt) {
  const end=reliableQuote(t,now)?quoteTime(t):now, start=end-hours*HOUR;
  const interval=remote.intervalMs || (hours>6?5*minute:minute);
  const bars=new Map();
  if(sameAsset(t,remote)) for(const p of remote){
    if(!sameAsset(t,p) || !Number.isFinite(p.time) || p.time<=start || p.time>end || p.time<t.createdAt ||
       ![p.open,p.low,p.high,p.price].every(positive) || p.high<Math.max(p.open,p.price) ||
       p.low>Math.min(p.open,p.price) || (p.volume!=null&&!positive(p.volume))) continue;
    bars.set(p.time,{...p,value:p.price,source:remote.source||'Market candles'});
  }
  return {interval,points:[...bars.values()].sort((a,b)=>a.time-b.time)};
}

export function inspectSeries(points,time,gap) {
  if(!points.length||!Number.isFinite(time)) return null;
  let lo=0,hi=points.length-1;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(points[mid].time<time) lo=mid+1;
    else hi=mid;
  }
  const a=points[lo-1],b=points[lo];
  const point=a && time-a.time<=b.time-time?a:b;
  const between=a && (b.breakBefore||b.time-a.time>gap) && time<b.time;
  const outside=time<points[0].time||time>points.at(-1).time;
  if((between||outside)&&Math.abs(time-point.time)>Math.min(gap*.22,point.interval*.35||90_000,90_000))return null;
  return point;
}

function draw(el,t,hours,metric,local,remote,cloud,loading) {
  const detail=el.classList.contains('large'), fit=el.dataset.fit==='yes', now=Date.now();
  const data=buildSeries(t,hours,metric,local,remote,cloud,detail,fit,now);
  let {start,end,min,max,measured,first,segments,points,partial,canFit,gap,fresh}=data;
  const cap=metric==='cap', format=cap?money:price, width=hours*HOUR;
  const bars=detail&&!cap?candleSeries(t,hours,remote,now):null;
  const candles=bars?.points.length>=2 && el.dataset.style==='candles';
  if(candles){
    points=bars.points;
    gap=bars.interval*1.6;
    first=points[0].time;
    canFit=first>end-width*.88;
    start=fit&&canFit?first:end-width;
    min=Math.min(...points.map(p=>p.low));
    max=Math.max(...points.map(p=>p.high));
    measured=points.length;
    partial=first-start>gap || end-points.at(-1).time>gap || points.some((p,i)=>i && p.time-points[i-1].time>gap);
    for(const p of points) p.x=(p.time-start)/Math.max(end-start,1);
  }
  const sources=[...new Set(points.map(p=>p.source))].join(' + ');
  const label=ms=>timeLabel(ms,end-start>6*HOUR,end-start<3*minute);
  const id='line'+ ++serial;
  const conflict=!fresh&&comparison(t,now)?.conflict;
  const w=detail?500:210,h=detail?184:95,pad=detail?10:8;
  const x=p=>+(pad+p.x*(w-2*pad)).toFixed(2);
  // Include the quote in the vertical scale without counting it as a bar.
  const lower=candles&&fresh?Math.min(min,t.price):min, upper=candles&&fresh?Math.max(max,t.price):max;
  const y=value=>+(pad+(upper>lower?(upper-value)/(upper-lower):.5)*(h-2*pad)).toFixed(2);
  const xy=p=>x(p)+','+y(p.value);
  const dot=(p,r)=>`<circle cx="${x(p)}" cy="${y(p.value)}" r="${r}" fill="currentColor"/>`;
  const count=measured+(candles?' × '+(bars.interval/minute)+'m candles':measured===1?' observation':' observations');
  const caption=[sources,count].filter(Boolean).join(' · ');
  const estimated=remote.estimated && (candles||points.some(p=>p.stream==='bars'));
  const name=data.range+' '+(cap?'market cap':'price')+' · '+caption;
  let chart=`<svg class="plot" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" ${detail?'tabindex="0" aria-keyshortcuts="ArrowLeft ArrowRight Home End"':''} aria-label="${esc(name)}">
    <defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="${h}">
    <stop offset="0%" stop-color="currentColor" stop-opacity=".24"/>
    <stop offset="100%" stop-color="currentColor" stop-opacity=".005"/></linearGradient></defs>`;
  if(detail && partial && first>start+(end-start)*.15){
    const missing=Math.max(0,x(points[0])-pad);
    chart+=`<rect x="0" y="0" width="${missing}" height="${h}" fill="#080a0e" opacity=".4"/>`;
    if(missing>w*.34) chart+=`<text x="${missing/2}" y="${h/2}" fill="#8e98a5" text-anchor="middle" font-size="12">${t.createdAt>start?'Pool history starts later':'No earlier quotes'}</text>`;
  }
  if(candles) {
    const bw=Math.min(16,Math.max(1,(w-2*pad)*bars.interval/(end-start)*.7));
    if(fresh) chart+=`<path d="M0 ${y(t.price)} H${w}" stroke="currentColor" stroke-dasharray="3 4" opacity=".54"/>`;
    for(const p of points){
      const up=p.price>=p.open, top=y(Math.max(p.open,p.price)), bottom=y(Math.min(p.open,p.price));
      const center=x(p), color=up?'var(--up)':'var(--down)';
      chart+=`<g class="candle" fill="${color}"><path stroke="${color}" d="M${center} ${y(p.high)} V${y(p.low)}"/><rect x="${center-bw/2}" y="${top}" width="${bw}" height="${Math.max(1,bottom-top)}"/></g>`;
    }
  }else{
    // Both fill and stroke stop at a gap or source boundary.
    for(const segment of segments) {
      if(segment.length===1) {
        chart+=dot(segment[0],2);
        continue;
      }
      let vertices=segment;
      if(!detail&&segment.length>65){
        vertices=[];
        const stride=Math.ceil(segment.length/65);
        for(let i=0;i<segment.length;i+=stride){
          const run=segment.slice(i,i+stride);
          const vals=run.map(p=>p.value);
          const lo=vals.indexOf(Math.min(...vals)),hi=vals.indexOf(Math.max(...vals));
          vertices.push(...run.filter((p,j)=>p===segment[0]||p===segment.at(-1)||j===lo||j===hi));
        }
      }
      const line='M'+vertices.map(xy).join(' L');
      chart+=`<path class="area" d="${line} L${x(segment.at(-1))},${h} L${x(segment[0])},${h} Z" fill="url(#${id})"/>
        <path class="trace" d="${line}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" stroke-width="${detail?1.85:2}"/>`;
    }
  }
  if(fresh && points.length && positive(cap?t.marketCap:t.price)){
    const endPoint=candles?{x:1,value:t.price}:points.at(-1);
    chart+=`<g opacity=".2">${dot(endPoint,7)}</g>${dot(endPoint,3.2)}`;
  }
  chart+='</svg>';
  if(!detail) {
    el.title=name+' · '+label(first||end)+' – '+label(end);
    const badge=estimated?'≈ USD':first>start+width*.1?'Partial':'';
    el.innerHTML=fresh&&points.length>1?chart+(badge?'<span class="estimate">'+badge+'</span>':''):
      '<span class="muted">'+(conflict?'Price conflict':!fresh?'Stale quote':loading?'Loading…':'Collecting prices')+'</span>';
    return;
  }
  const describe=(basis,h)=>!basis?'No reliable '+(cap?'cap':'price')+' change for '+rangeLabel(h):
    basis.time==null?rangeLabel(h)+' change from '+basis.source:
    'Change since '+timeLabel(basis.time,h===24,true)+' · '+basis.source;
  for(const button of el.closest('.details')?.querySelectorAll('button[data-hours]')||[]){
    const h=+button.dataset.hours, basis=h===hours?data.basis:periodChange(t,h,metric,local,remote,now);
    const span=button.querySelector('span');
    if(span) span.outerHTML=percent(basis?.change);
    button.title=describe(basis,h);
  }
  const coverage=loading?'Loading history…':measured<2?'Waiting for more observations':fit&&canFit?'Fitted to available history':
    partial && first-start>Math.min(width*.1,360_000)?'Partial history from '+label(first):partial?'Partial history':'';
  const ticks=[0,.5,1].map(k=>'<span>'+label(start+k*(end-start))+'</span>').join('');
  const quoteAge=now-quoteTime(t);
  const age=quoteAge<minute?Math.floor(quoteAge/1000)+'s':ageText(quoteAge);
  const quote=fresh && positive(cap?t.marketCap:t.price)?
    (candles?'Dotted line · ':'')+(provider(t,metric)||'Quote')+' · '+age+' ago':
    conflict?'Sources disagree · current quote excluded':fresh?'Current cap unavailable':'Current quote unavailable';
  const key=[quote,data.basis?describe(data.basis,hours):'',!candles&&segments.length>1?'Breaks mark gaps or source changes':''].filter(Boolean).join(' · ');
  const mode=bars?`<div class="plot-mode"><button data-chart="line" aria-pressed="${!candles}">Line</button><button data-chart="candles" aria-pressed="${!!candles}" ${bars.points.length<2?'disabled title="Needs two completed market candles in this window"':''}>Candles</button></div>`:'';
  const old=el.querySelector('.plot'), active=el.ownerDocument.activeElement;
  const inspected=Number(old?.dataset.inspectedTime ?? el.dataset.inspectedTime);
  const focus=old&&active===old?'.plot':el.contains(active)&&active?.matches('.fit-chart')?'.fit-chart':
    el.contains(active)&&active?.matches('[data-chart]')?'[data-chart="'+active.dataset.chart+'"]':null;
  delete el.dataset.inspectedTime;
  el.innerHTML=`${chart}<div class="axis">${ticks}</div>
    <div class="source">${esc(caption)}${coverage?' · '+esc(coverage):''}<span class="plot-key">${esc(key)}</span></div>
    <div class="plot-tools"><div class="bounds">${points.length?'Low '+format(min)+' &nbsp; · &nbsp; High '+format(max):cap?'No reported market cap':'No recent prices'}</div>
    ${canFit?'<button type="button" class="fit-chart">'+(fit?'Full '+data.range:'Fit data')+'</button>':''}${mode}</div>
    <span hidden class="cross"></span><span hidden class="cursor-dot"></span><output hidden></output>`;
  const redraw=()=>draw(el,t,hours,metric,local,remote,cloud,loading);
  const zoom=el.querySelector('.fit-chart');
  if(zoom)zoom.onclick=()=>{
    el.dataset.fit=fit?'no':'yes';
    redraw();
  };
  for(const b of el.querySelectorAll('[data-chart]')) b.onclick=()=>{
    el.dataset.style=b.dataset.chart;
    redraw();
  };
  const graph=el.querySelector('.plot'), tag=el.querySelector('output'),cross=el.querySelector('.cross'), marker=el.querySelector('.cursor-dot');
  let index=points.length-1, keyboard=false;
  function showAt(at,point){
    const rect=graph.getBoundingClientRect();
    const hit=point||inspectSeries(points,at,gap);
    const stamp=ms=>timeLabel(ms,hours===24,true);
    if(hit)index=points.indexOf(hit);
    graph.dataset.inspectedTime=String(hit?.time??at);
    const approx=estimated && (candles||hit?.stream==='bars')?'≈ ':'';
    tag.textContent=!hit?stamp(at)+' · No quote':candles?
      stamp(hit.time)+' · '+approx+'O '+price(hit.open)+' · H '+price(hit.high)+' · L '+price(hit.low)+' · C '+price(hit.price)+(hit.volume!=null?' · Vol '+money(hit.volume):''):
      stamp(hit.time)+' · '+approx+(cap?'$'+hit.value.toLocaleString('en-US',{maximumFractionDigits:2}):price(hit.value))+' · '+hit.source;
    tag.hidden=false;cross.hidden=false;marker.hidden=!hit;
    const left=(hit?x(hit):pad+(w-2*pad)*(at-start)/(end-start))*rect.width/w;
    const top=rect.top-el.getBoundingClientRect().top;
    tag.style.left=Math.max(0,Math.min(rect.width-tag.offsetWidth,left-tag.offsetWidth/2))+'px';
    cross.style.left=marker.style.left=left+'px';
    const offset=hit?rect.height*y(hit.value)/h:rect.height;
    marker.style.top=top+offset+'px';
    tag.style.top=(top+(offset<rect.height/2?rect.height-tag.offsetHeight-4:3))+'px';
  }
  function move(ev){
    if(!points.length)return;
    const rect=graph.getBoundingClientRect();
    if(!rect.width)return;
    keyboard=false;
    const ratio=Math.max(0,Math.min(1,((ev.clientX-rect.left)/rect.width*w-pad)/(w-2*pad)));
    showAt(start+(end-start)*ratio);
  }
  function hide(){
    tag.hidden=true;cross.hidden=true;marker.hidden=true;
    delete graph.dataset.inspectedTime;
    keyboard=false;
  }
  graph.onpointerdown=graph.onpointermove=move;
  graph.onkeydown=e=>{
    if(!points.length||!['Home','End','ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();
    keyboard=true;
    index=e.key==='Home'?0:e.key==='End'?points.length-1:Math.min(points.length-1,Math.max(0,index+(e.key==='ArrowLeft'?-1:1)));
    showAt(points[index].time,points[index]);
  };
  graph.onpointerleave=()=>{if(!keyboard)hide();};
  graph.onblur=hide;
  if(focus){
    const target=el.querySelector(focus);
    (target&&!target.disabled?target:graph).focus({preventScroll:true});
  }
  if(inspected>=start && inspected<=end && points.length) {
    keyboard=focus==='.plot'||!old;
    showAt(inspected);
  }
}

export async function plot(el,t,hours=6,metric='price'){
  const key=t.id+':'+t.pairAddress+':'+t.dex+':'+(hours>6?'day':'minute');
  const chartId=String(++serial);
  el.dataset.request=chartId;
  const local=localQuotes(t);
  const active=()=>el.isConnected&&el.dataset.request===chartId&&el.dataset.plot===t.id;
  const detail=el.classList.contains('large');
  const cloudKey='archive:'+t.id;
  const ttl=detail?minute:150_000;
  const valid=(key,ttl)=>{
    const item=cache.get(key);
    return item && Date.now()-item.time<ttl?item.values:null;
  };
  let remote=metric==='price'?valid(key,ttl):[], cloud=detail?valid(cloudKey,165_000):[];
  const paint=()=>{
    if(active()) draw(el,t,hours,metric,local,remote||[],cloud||[],!remote||!cloud);
  };
  paint();
  // Paint the faster source as soon as it resolves, and ignore a response
  // if the user has already selected a different chart.
  const work=[];
  if(!remote) work.push(cached(key,()=>fetchHistory(t,{hours}),ttl).then(values=>{remote=values;paint();}));
  if(!cloud) work.push(cached(cloudKey,()=>archive(t.id),165_000).then(values=>{cloud=values;paint();}));
  await Promise.all(work);
}
