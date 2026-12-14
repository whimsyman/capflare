import {fetchHistory} from './history.js';
import {archive} from './cloud.js';
import {esc, price, money} from './ui.js';
import {HOUR,DAY} from './signals.js';

const samples=new Map(), cache=new Map(), pending=new Map();
let serial=0;
const timeLabel=(ms,day=false)=>new Date(ms).toLocaleString([],day?
  {weekday:'short',hour:'numeric',minute:'2-digit'}:{hour:'numeric',minute:'2-digit'});

export function observe(tokens, now) {
  for(const t of tokens){
    const list=samples.get(t.id)||[];
    // Minute-level samples plus the most recent fast quote.
    const p={time:now,price:t.price,cap:t.marketCap};
    if(list.length>1 && now-list.at(-2).time<60_000) list[list.length-1]=p;
    else list.push(p);
    while(list[0].time<now-DAY) list.shift();
    samples.set(t.id,list);
  }
  for(const [id,list] of samples) if(list.at(-1).time<now-DAY) samples.delete(id);
  for(const [id,data] of cache) if(data.time<now-DAY) cache.delete(id);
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
  const candleWidth=hours>6?300_000:60_000;
  const known=new Set([...byTime.values()].map(p=>Math.floor(p.time/candleWidth)));
  for(const p of cloud) if(!known.has(Math.floor(p.time/candleWidth))) add(p,p.cap==null?'GeckoTerminal archive':'Capflare archive');
  for(const p of local) if(!known.has(Math.floor(p.time/candleWidth))) add(p,'Local quotes');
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
  const gap=Math.max(hours>6?750_000:390_000,width*.022);
  const segments=[];
  for(const point of points) {
    const prev=segments.at(-1)?.at(-1);
    if(!prev || (detail&&(point.estimate||prev.estimate||point.time-prev.time>gap))) segments.push([]);
    point.x=(point.time-x0)/Math.max(end-x0,1);
    point.y=range?(max-point.value)/range:.5;
    segments.at(-1).push(point);
  }
  const first=points.find(p=>!p.estimate)?.time;
  return {start,end,min,max,measured,first,segments,points,canFit,range:rangeLabel(hours),
    delta:t.change[changeKey(hours)],partial:measured<2||first-start>Math.min(width*.1,360_000)||segments.length>1};
}

function draw(el,t,hours,metric,local,remote,cloud,loading) {
  const detail=el.classList.contains('large');
  const fit=el.dataset.fit==='yes';
  const data=buildSeries(t,hours,metric,local,remote,cloud,detail,fit);
  const {start,end,min,max,measured,first,segments,points,partial}=data;
  const format=metric==='cap'?money:price;
  const sources=[...new Set(points.map(p=>p.source).filter(s=>s!=='Latest quote'))].join(' + ') || 'Latest quote';
  const label=p=>timeLabel(p,hours===24);
  const id='line'+ ++serial;
  const w=detail?500:210, h=detail?168:95, pad=8;
  const x=p=>+(pad+p.x*(w-2*pad)).toFixed(2);
  const y=p=>+(pad+p.y*(h-2*pad)).toFixed(2);
  const dot=(p,r)=>`<circle cx="${x(p)}" cy="${y(p)}" r="${r}" fill="currentColor"/>`;
  let chart=`<svg class="plot" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(data.range+' '+(metric==='cap'?'market cap':'price')+' · '+measured+' observations')}">
    <defs><linearGradient id="${id}" x1="0%" x2="0%" y1="0%" y2="100%">
    <stop offset="0%" stop-color="currentColor" stop-opacity=".27"/>
    <stop offset="100%" stop-color="currentColor" stop-opacity=".005"/></linearGradient></defs>`;
  const estimated=points.some(p=>p.estimate);
  if(detail && partial && first>start+(end-start)*.15){
    const missing=Math.max(0,x(points.find(p=>!p.estimate))-pad);
    chart+=`<rect x="0" y="0" width="${missing}" height="${h}" fill="#080a0e" opacity=".4"/>`;
    if(missing>w*.34) chart+=`<text x="${missing/2}" y="${h/2}" fill="#8e98a5" text-anchor="middle" font-size="12">${t.createdAt>start?'Pool history starts later':'No earlier quotes'}</text>`;
  }
  for(const seg of segments){
    if(seg.length===1){chart+=dot(seg[0],seg[0].estimate?2.8:2);continue;}
    const stride=detail?1:Math.ceil(seg.length/65);
    const verts=[];
    for(let i=0;i<seg.length;i+=stride){
      const run=seg.slice(i,i+stride);
      const vals=run.map(p=>p.value);
      const lo=Math.min(...vals),hi=Math.max(...vals);
      verts.push(...run.filter((p,j)=>p===seg[0]||p===seg.at(-1)||j===vals.indexOf(lo)||j===vals.indexOf(hi)));
    }
    const line='M'+verts.map(p=>x(p)+','+y(p)).join(' L');
    chart+=`<path d="${line} L${x(seg.at(-1))},${h} L${x(seg[0])},${h} Z" fill="url(#${id})"/>
      <path d="${line}" fill="none" stroke="currentColor" stroke-width="${detail?1.65:2}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" ${estimated&&!detail?'stroke-dasharray="5 4"':''}/>`;
  }
  if(points.length)chart+=`<g opacity=".2">${dot(points.at(-1),7)}</g>${dot(points.at(-1),3.2)}`;
  chart+='</svg>';
  const caption=sources+' · '+measured+' observations';
  el.title=detail?'':caption+' · '+label(first||end)+' – '+label(end);
  if(!detail) {
    const badge=estimated?'Estimated':remote.estimated?'≈ USD':'';
    el.innerHTML=points.length>1?chart+(badge?'<span class="estimate">'+badge+'</span>':''):'<span class="muted">'+(loading?'Loading…':'Collecting prices')+'</span>';
    return;
  }
  const coverage=loading?'Loading history…':measured<2?'Waiting for more observations':fit&&data.canFit?'Zoomed to available data':partial?'Partial history from '+label(first):'';
  const ticks=[0,.5,1].map(k=>'<span>'+label(start+k*(end-start))+'</span>').join('');
  el.innerHTML=`${chart}<div class="axis">${ticks}</div>
    <div class="source">${esc(caption)}${coverage?' · '+esc(coverage):''}</div>
    <div class="bounds">${points.length?'Low '+format(min)+' &nbsp; · &nbsp; High '+format(max):'No reported market cap'}</div>
    ${data.canFit?'<button type="button" class="fit-chart">'+(fit?'Full '+data.range:'Fit data')+'</button>':''}
    <span hidden class="cross"></span><output hidden></output>`;
  const zoom=el.querySelector('.fit-chart');
  if(zoom)zoom.onclick=()=>{
    el.dataset.fit=fit?'no':'yes';
    draw(el,t,hours,metric,local,remote,cloud,loading);
  };
  const graph=el.querySelector('.plot'), tag=el.querySelector('output'),cross=el.querySelector('.cross');
  function move(ev){
    if(!points.length)return;
    const rect=graph.getBoundingClientRect();
    const ratio=Math.max(0,Math.min(1,((ev.clientX-rect.left)/rect.width*w-pad)/(w-2*pad)));
    const at=start+(end-start)*ratio;
    const nearest=points.reduce((a,b)=>Math.abs(a.time-at)<Math.abs(b.time-at)?a:b);
    const missing=Math.abs(nearest.time-at)>Math.max(hours>6?330_000:190_000,(end-start)*.014);
    tag.textContent=missing?label(at)+' · No quote':label(nearest.time)+' · '+format(nearest.value)+(nearest.estimate?' (est.)':'');
    tag.hidden=false;cross.hidden=false;
    const left=missing?ev.clientX-rect.left:x(nearest)*rect.width/w;
    tag.style.left=Math.max(0,Math.min(rect.width-tag.offsetWidth,left-tag.offsetWidth/2))+'px';
    cross.style.left=left+'px';
  }
  graph.onpointerdown=graph.onpointermove=move;
  graph.onpointerleave=()=>{tag.hidden=true;cross.hidden=true;};
}

export async function plot(el,t,hours=6,metric='price'){
  const key=t.id+':'+t.pairAddress+':'+(hours>6?'day':'minute');
  const chartId=String(++serial);
  el.dataset.request=chartId;
  const local=samples.get(t.id)||[];
  const active=()=>el.isConnected&&el.dataset.request===chartId&&el.dataset.plot===t.id;
  const detail=el.classList.contains('large');
  const cloudKey='archive:'+t.id;
  let remote=metric==='price'?cache.get(key)?.values||[]:[];
  let cloud=cache.get(cloudKey)?.values||[];
  const paint=loading=>{if(active())draw(el,t,hours,metric,local,remote,cloud,loading);};
  const needs=metric==='price' && (hours>=1 || local.length<4);
  const work=[];
  if(needs) work.push(cached(key,()=>fetchHistory(t,{hours}),detail?60_000:150_000).then(values=>{remote=values;}));
  if(detail || !remote.length) work.push(cached(cloudKey,()=>archive(t.id),165_000).then(values=>{cloud=values;}));
  paint(!remote.length&&!cloud.length);
  await Promise.allSettled(work);
  paint(false);
}
