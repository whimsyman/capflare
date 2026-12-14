import {fetchHistory} from './history.js';
import {archive} from './cloud.js';
import {esc, price, money,percent} from './ui.js';
import {HOUR,DAY} from './signals.js';

const samples=new Map(), cache=new Map(), pending=new Map();
let serial=0;
const timeLabel=(ms,day=false)=>new Date(ms).toLocaleString([],day?
  {weekday:'short',hour:'numeric',minute:'2-digit'}:{hour:'numeric',minute:'2-digit'});

export function observe(tokens, now) {
  for(const t of tokens){
    const list=samples.get(t.id)||[];
    // Minute-level samples plus the most recent fast quote.
    const p={time:now,price:t.price,cap:t.marketCap,pairAddress:t.pairAddress,liquidity:t.liquidity,volume:{m5:t.volume?.m5},source:t.source,id:t.id};
    if(list.at(-1)?.time>=now)continue;
    if(list.length>1 && now-list.at(-2).time<60_000) list[list.length-1]=p;
    else list.push(p);
    while(list[0].time<now-DAY) list.shift();
    samples.set(t.id,list);
  }
  for(const [id,list] of samples) if(list.at(-1).time<now-DAY) samples.delete(id);
  for(const [id,data] of cache) if(data.time<now-DAY) cache.delete(id);
}
export function recentQuotes(t){
  return (samples.get(t.id)||[]).filter(p=>p.time>=t.observedAt-30*60_000 && p.pairAddress===t.pairAddress);
}
async function cached(key,task,ttl){
  const stored=cache.get(key);
  if(stored && Date.now()-stored.time<ttl) return stored.values;
  if(!pending.has(key)) pending.set(key,Promise.resolve().then(task).catch(()=>[]).then(values=>{
    pending.delete(key);
    const result=values.length?values:stored?.values||[];
    cache.set(key,{time:Date.now(),values:result});
    return result;
  }));
  return pending.get(key);
}
const changeKey=h=>h<1?'m5':'h'+h;
const rangeLabel=h=>h<1?'5m':h+'h';
export function buildSeries(t,hours,metric,local,remote,cloud,detail=true,fit=false) {
  const end=t.observedAt;
  let start=end-hours*HOUR;
  const cap=metric==='cap';
  const byTime=new Map();
  const add=(p,source)=>{
    const v=cap?p.cap:p.price;
    if(Number.isFinite(v)&&v>0&&p.time>=start&&p.time<=end)
      byTime.set(Math.floor(p.time/10_000),{time:p.time,value:v,source});
  };
  if(!cap) for(const p of remote) add(p,remote.source||'Market candles');
  // Prefer pool candles over overlapping archive quotes; use the collector
  // for missing minutes and market cap, which is never inferred from price.
  const candleWidth=remote.intervalMs || (hours>6?300_000:60_000);
  const known=new Set([...byTime.values()].map(p=>Math.floor(p.time/candleWidth)));
  for(const p of cloud) if(!known.has(Math.floor(p.time/candleWidth))) add(p,p.cap==null?'GeckoTerminal archive':'Capflare archive');
  for(const p of local) if(p.time>end-60_000 || !known.has(Math.floor(p.time/candleWidth))) add(p,'Local quotes');
  add({time:end,price:t.price,cap:t.marketCap},'Latest quote');
  const points=[...byTime.values()].sort((a,b)=>a.time-b.time);
  const measured=points.length;
  const width=hours*HOUR;
  // Anchor estimates stay separate from observations. Never imply a straight
  // price path across missing time on a token detail chart.
  if(!cap && points.length<4 && !detail) {
    for(const [key,m] of [['h24',1440],['h6',360],['h1',60],['m5',5]]) {
      const stamp=end-m*60_000;
      const pct=t.change[key];
      if(stamp>=start && stamp<points[0]?.time-15_000 && (!t.createdAt||t.createdAt<=stamp) &&
         Number.isFinite(pct) && pct> -100) points.push({time:stamp,value:t.price/(1+pct/100),estimate:true,source:'Estimated anchors'});
    }
    points.sort((a,b)=>a.time-b.time);
  }
  const canFit=measured>1 && detail && points[0]?.time>start+width*.12;
  if(fit && canFit) start=points[0].time;
  const x0=detail?start:points[0]?.time??start;
  const min=Math.min(...points.map(p=>p.value)),max=Math.max(...points.map(p=>p.value));
  const range=max-min;
  const gap=hours<1?105_000:hours>6?750_000:390_000;
  const segments=[];
  for(const point of points) {
    const prev=segments.at(-1)?.at(-1);
    if(!prev || (detail&&(point.estimate||prev.estimate||point.time-prev.time>gap))) segments.push([]);
    point.x=(point.time-x0)/Math.max(end-x0,1);
    point.y=range?(max-point.value)/range:.5;
    segments.at(-1).push(point);
  }
  const first=points.find(p=>!p.estimate)?.time;
  return {start,end,min,max,measured,first,segments,points,canFit,gap,range:rangeLabel(hours),
    delta:t.change[changeKey(hours)],partial:measured<2||first-start>Math.min(width*.1,360_000)||segments.length>1};
}

// A bar always represents a completed market candle. Local ticks and collector
// snapshots are valid for lines, but cannot establish the high/low of a bar.
export function candleSeries(t,hours,remote) {
  const end=t.observedAt, start=end-hours*HOUR;
  const interval=remote.intervalMs || (hours>6?300_000:60_000);
  const points=remote.filter(p=>p.time>start&&p.time<=end &&
    [p.open,p.low,p.high,p.price].every(v=>Number.isFinite(v)&&v>0) &&
    p.high>=Math.max(p.open,p.price)&&p.low<=Math.min(p.open,p.price))
    .map(p=>({...p,value:p.price,source:remote.source||'Market candles'}))
    .sort((a,b)=>a.time-b.time);
  return {interval,points};
}

export function inspectSeries(points,time,gap) {
  if(!points.length) return null;
  let lo=0,hi=points.length-1;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(points[mid].time<time) lo=mid+1;
    else hi=mid;
  }
  const a=points[lo-1],b=points[lo];
  const point=a && time-a.time<=b.time-time?a:b;
  const between=a && b.time-a.time>gap && time<b.time;
  const outside=time<points[0].time||time>points.at(-1).time;
  if((between||outside)&&Math.abs(time-point.time)>Math.min(gap*.22,90_000))return null;
  return point;
}

// A price change is not interchangeable with a market-cap change. Choose
// the closest reported cap to the start of each period, within a narrow
// sampling tolerance. A missing baseline stays blank.
export function capBaseline(t,hours,observations) {
  if(!(t.marketCap>0))return null;
  const target=t.observedAt-hours*HOUR;
  const tolerance=hours<1?65_000:120_000;
  let best=null;
  for(const p of observations) {
    if(!Number.isFinite(p.cap)||p.cap<=0||!Number.isFinite(p.time)||p.time>=t.observedAt||
      Math.abs(p.time-target)>tolerance)continue;
    if(!best||Math.abs(p.time-target)<Math.abs(best.time-target))best=p;
  }
  return best?{time:best.time,change:(t.marketCap/best.cap-1)*100}:null;
}

function draw(el,t,hours,metric,local,remote,cloud,loading) {
  const detail=el.classList.contains('large');
  const fit=el.dataset.fit==='yes';
  const data=buildSeries(t,hours,metric,local,remote,cloud,detail,fit);
  let {start,end,min,max,measured,first,segments,points,partial,canFit,gap}=data;
  const format=metric==='cap'?money:price;
  const bars=detail && metric==='price'?candleSeries(t,hours,remote):null;
  const candles=bars?.points.length>=2 && el.dataset.style==='candles';
  const width=hours*HOUR;
  if(candles){
    points=bars.points;
    gap=bars.interval*1.6;
    first=points[0].time;
    canFit=first>end-width*.88;
    start=fit&&canFit?first:end-width;
    min=Math.min(...points.map(p=>p.low),t.price);
    max=Math.max(...points.map(p=>p.high),t.price);
    measured=points.length;
    partial=first-start>gap || end-points.at(-1).time>gap || points.some((p,i)=>i && p.time-points[i-1].time>gap);
    for(const p of points) p.x=(p.time-start)/Math.max(end-start,1);
  }
  const sources=[...new Set(points.map(p=>p.source).filter(s=>s!=='Latest quote'))].join(' + ') || 'Latest quote';
  const label=p=>timeLabel(p,hours===24);
  const id='line'+ ++serial;
  const w=detail?500:210,h=detail?184:95,pad=detail?10:8;
  const x=p=>+(pad+p.x*(w-2*pad)).toFixed(2);
  const y=value=>+(pad+(max>min?(max-value)/(max-min):.5)*(h-2*pad)).toFixed(2);
  const xy=p=>x(p)+','+y(p.value);
  const dot=(p,r)=>`<circle cx="${x(p)}" cy="${y(p.value)}" r="${r}" fill="currentColor"/>`;
  const caption=sources+' · '+measured+(candles?' × '+(bars.interval/60000)+'m candles':' observations');
  const estimated=points.some(p=>p.estimate);
  let chart=`<svg class="plot" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" ${detail?'tabindex="0"':''} aria-label="${esc(data.range+' '+(metric==='cap'?'market cap':'price')+' · '+caption)}">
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
    const reference=y(t.price);
    chart+=`<path d="M0 ${reference} H${w}" stroke="currentColor" stroke-dasharray="3 4" opacity=".54"/>`;
    for(const p of points){
      const up=p.price>=p.open, top=y(Math.max(p.open,p.price)), bottom=y(Math.min(p.open,p.price));
      const center=x(p), color=up?'var(--up)':'var(--down)';
      chart+=`<g class="candle" fill="${color}"><path stroke="${color}" d="M${center} ${y(p.high)} V${y(p.low)}"/><rect x="${center-bw/2}" y="${top}" width="${bw}" height="${Math.max(1,bottom-top)}"/></g>`;
    }
  }else if(points.length>1){
    // One area across the whole trace avoids a vertical edge after every pause.
    // Solid strokes only join nearby observations. Gaps have their own legend,
    // dashed stroke and an empty crosshair, never a synthetic quote.
    let vertices=points;
    if(!detail&&points.length>65){
      vertices=[];
      const stride=Math.ceil(points.length/65);
      for(let i=0;i<points.length;i+=stride){
        const run=points.slice(i,i+stride);
        const vals=run.map(p=>p.value);
        const lo=vals.indexOf(Math.min(...vals)),hi=vals.indexOf(Math.max(...vals));
        vertices.push(...run.filter((p,j)=>p===points[0]||p===points.at(-1)||j===lo||j===hi));
      }
    }
    const line='M'+vertices.map(xy).join(' L');
    chart+=`<path class="area" d="${line} L${x(points.at(-1))},${h} L${x(points[0])},${h} Z" fill="url(#${id})"/>`;
    const stroke='fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"';
    if(detail && segments.length>1){
      const joins=segments.slice(1).map((s,i)=>'M'+xy(segments[i].at(-1))+' L'+xy(s[0])).join(' ');
      chart+=`<path class="gaps" d="${joins}" ${stroke} opacity=".72" stroke-width="1.5" stroke-dasharray="3 3"/>`;
      for(const seg of segments) if(seg.length===1)chart+=dot(seg[0],2);
    }
    const trace=detail?segments.filter(s=>s.length>1).map(s=>'M'+s.map(xy).join(' L')).join(' '):line;
    if(trace) chart+=`<path class="trace" d="${trace}" ${stroke} stroke-width="${detail?1.85:2}" ${estimated&&!detail?'stroke-dasharray="5 4"':''}/>`;
  }
  if(points.length){
    const endPoint=candles?{x:1,value:t.price}:points.at(-1);
    chart+=`<g opacity=".2">${dot(endPoint,7)}</g>${dot(endPoint,3.2)}`;
  }
  chart+='</svg>';
  el.title=detail?'':caption+' · '+label(first||end)+' – '+label(end);
  if(!detail) {
    const badge=estimated?'Estimated':remote.estimated?'≈ USD':'';
    el.innerHTML=points.length>1?chart+(badge?'<span class="estimate">'+badge+'</span>':''):'<span class="muted">'+(loading?'Loading…':'Collecting prices')+'</span>';
    return;
  }
  if(metric==='cap'){
    const samples=cloud.concat(local);
    for(const button of el.closest('.details')?.querySelectorAll('button[data-hours]')||[]){
      const basis=capBaseline(t,+button.dataset.hours,samples);
      const span=button.querySelector('span');
      if(span)span.outerHTML=percent(basis?.change);
      button.title=basis?'Cap change since '+label(basis.time):'No reported cap near the start of this period';
    }
  }
  const coverage=loading?'Loading history…':measured<2?'Waiting for more observations':fit&&canFit?'Fitted to available history':partial && first-start>Math.min(width*.1,360_000)?'Partial history from '+label(first):partial&&candles?'Partial history':'';
  const ticks=[0,.5,1].map(k=>'<span>'+label(start+k*(end-start))+'</span>').join('');
  const key=candles?'Dotted line · latest quote':segments.length>1?'Dashed sections · gaps in quotes':'';
  const mode=bars?`<div class="plot-mode"><button data-chart="line" aria-pressed="${!candles}">Line</button><button data-chart="candles" aria-pressed="${!!candles}" ${bars.points.length<2?'disabled title="Needs two completed market candles in this window"':''}>Candles</button></div>`:'';
  el.innerHTML=`${chart}<div class="axis">${ticks}</div>
    <div class="source">${esc(caption)}${coverage?' · '+esc(coverage):''}${key?' <span class="plot-key">'+key+'</span>':''}</div>
    <div class="plot-tools"><div class="bounds">${points.length?'Low '+format(min)+' &nbsp; · &nbsp; High '+format(max):'No reported market cap'}</div>
    ${canFit?'<button type="button" class="fit-chart">'+(fit?'Full '+data.range:'Fit data')+'</button>':''}${mode}</div>
    <span hidden class="cross"></span><span hidden class="cursor-dot"></span><output hidden></output>`;
  const zoom=el.querySelector('.fit-chart');
  if(zoom)zoom.onclick=()=>{
    el.dataset.fit=fit?'no':'yes';
    draw(el,t,hours,metric,local,remote,cloud,loading);
  };
  for(const b of el.querySelectorAll('[data-chart]')) b.onclick=()=>{
    el.dataset.style=b.dataset.chart;
    draw(el,t,hours,metric,local,remote,cloud,loading);
  };
  const graph=el.querySelector('.plot'), tag=el.querySelector('output'),cross=el.querySelector('.cross'), marker=el.querySelector('.cursor-dot');
  function showAt(at,point){
    const rect=graph.getBoundingClientRect();
    const hit=point||inspectSeries(points,at,gap);
    const stamp=ms=>new Date(ms).toLocaleTimeString([],{hour:'numeric',minute:'2-digit',second:'2-digit'});
    tag.textContent=!hit?stamp(at)+' · No quote':candles?
      stamp(hit.time)+' · O '+price(hit.open)+' · H '+price(hit.high)+' · L '+price(hit.low)+' · C '+price(hit.price)+(hit.volume!=null?' · Vol '+money(hit.volume):''):
      stamp(hit.time)+' · '+format(hit.value)+' · '+hit.source;
    tag.hidden=false;cross.hidden=false;marker.hidden=!hit;
    const left=(hit?x(hit):pad+(w-2*pad)*(at-start)/(end-start))*rect.width/w;
    tag.style.left=Math.max(0,Math.min(rect.width-tag.offsetWidth,left-tag.offsetWidth/2))+'px';
    cross.style.left=marker.style.left=left+'px';
    if(hit) {
      const offset=rect.height*y(hit.value)/h;
      marker.style.top=graph.offsetTop+offset+'px';
      tag.style.top=(graph.offsetTop+(offset<rect.height/2?rect.height-tag.offsetHeight-4:3))+'px';
    }
  }
  function move(ev){
    if(!points.length)return;
    const rect=graph.getBoundingClientRect();
    const ratio=Math.max(0,Math.min(1,((ev.clientX-rect.left)/rect.width*w-pad)/(w-2*pad)));
    showAt(start+(end-start)*ratio);
  }
  let index=points.length-1;
  graph.onpointerdown=graph.onpointermove=move;
  graph.onkeydown=e=>{
    if(!points.length||!['Home','End','ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();
    index=e.key==='Home'?0:e.key==='End'?points.length-1:Math.min(points.length-1,Math.max(0,index+(e.key==='ArrowLeft'?-1:1)));
    showAt(points[index].time,points[index]);
  };
  graph.onpointerleave=graph.onblur=()=>{tag.hidden=true;cross.hidden=true;marker.hidden=true;};
}

export async function plot(el,t,hours=6,metric='price'){
  const key=t.id+':'+t.pairAddress+':'+(hours>6?'day':'minute');
  const chartId=String(++serial);
  el.dataset.request=chartId;
  const local=(samples.get(t.id)||[]).filter(p=>p.pairAddress===t.pairAddress);
  const active=()=>el.isConnected&&el.dataset.request===chartId&&el.dataset.plot===t.id;
  const detail=el.classList.contains('large');
  const cloudKey='archive:'+t.id;
  let remote=metric==='price'?cache.get(key)?.values||[]:[];
  let cloud=cache.get(cloudKey)?.values||[];
  const paint=loading=>{if(active())draw(el,t,hours,metric,local,remote,cloud,loading);};
  const needs=metric==='price';
  const work=[];
  if(needs) work.push(cached(key,()=>fetchHistory(t,{hours}),detail?60_000:150_000).then(values=>{remote=values;}));
  if(detail || !remote.length) work.push(cached(cloudKey,()=>archive(t.id),165_000).then(values=>{cloud=values;}));
  paint(!remote.length&&!cloud.length);
  await Promise.allSettled(work);
  paint(false);
}
