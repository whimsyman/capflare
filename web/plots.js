import {fetchHistory} from './history.js';
import {historicalSol} from './benchmarks.js';
import {archive} from './cloud.js';
import {esc, price, money, percent} from './ui.js';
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
function valid(key,ttl){
  const item=cache.get(key);
  if(!item || Date.now()-item.time>=ttl)return null;
  return item.values;
}
function due(key){
  return !(cache.get(key)?.retryAt>Date.now());
}
async function cached(key,task,ttl){
  if(!pending.has(key))pending.set(key,Promise.resolve().then(task).catch(()=>[]).then(values=>{
    pending.delete(key);
    const now=Date.now();
    if(values.length)cache.set(key,{time:now,values,retryAt:now+ttl});
    else {
      // Retry briefly, without re-dating old candles or exchange rates.
      const previous=cache.get(key);
      cache.set(key,{time:previous?.time??now,values:previous?.values??[],retryAt:now+30_000});
    }
  }));
  return pending.get(key);
}
const changeKey=h=>h<1?'m5':'h'+h;
const rangeLabel=h=>h<1?'5m':h+'h';

// Price and cap have independent baselines. Token-only archives have no
// verified pool or provider, and converted bars use today's exchange rate.
export function periodChange(t,hours,metric,local,remote=[],now=t.observedAt,cloud=[]) {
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
  for(const p of cloud) if(p.source && p.pairAddress && sameFeed(t,p,metric)) consider(p,p.source);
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
    byTime.set(p.time,{time:p.time,value,source,stream,interval,
      verified:!!t.pairAddress && (stream==='quote' || p.pairAddress===t.pairAddress ||
        stream!=='archive' && remote.pairAddress===t.pairAddress),
      idle:stream==='idle',converted:stream==='bars' && !!remote.estimated && source===remote.source});
  };
  const interval=remote.intervalMs || (hours>6?5*minute:minute);
  const source=provider(t,metric)||'Local quotes';
  for(const p of local) if(p.time<quoteTime(t)&&sameFeed(t,p,metric)) add(p,source,'quote',p.source?minute:null);
  if(fresh) add({time:end,price:t.price,cap:t.marketCap},source,'quote',minute);
  // Prefer one continuous sequence of real USD closes in the selected pool.
  // Local observations have priority over a close in their own bucket.
  const bucket=time=>Math.floor(time/interval);
  const covered=new Set([...byTime.keys()].map(bucket));
  if(!cap && sameAsset(t,remote) && !remote.estimated) {
    for(const p of remote) if(!covered.has(bucket(p.time))) {
      add(p,remote.source||'Market candles','bars',interval);
      if(byTime.has(p.time))covered.add(bucket(p.time));
    }
  }
  // A confirmed no-trade minute must not oscillate between a sampled pool
  // quote and the last trade. Keep that bar's own closing price until a trade.
  const quiet=detail && !cap && !!remote.pairAddress && sameAsset(t,remote) && !remote.estimated && remote.idle;
  if(quiet)for(const p of quiet)if(!covered.has(bucket(p.time))){
    add(p,remote.source,'idle',interval);
    if(byTime.has(p.time))covered.add(bucket(p.time));
  }
  // Cloud samples are independent USD observations, taken every 3 minutes.
  // A different pool must not masquerade as market movement.
  for(const p of cloud) {
    if(!p.source || !p.pairAddress || !sameAsset(t,p) ||
       (!sameFeed(t,p,metric) && (cap || p.source!=='GeckoTerminal')))continue;
    if(byTime.has(p.time) || covered.has(bucket(p.time)) && !cap && !remote.estimated)continue;
    add(p,p.source,p.source===source?'quote':'bars',p.cap==null?5*minute:3*minute);
  }
  // Converted history is a fallback only. Never alternate converted prices
  // with measured USD ticks in overlapping intervals.
  if(!cap && remote.estimated && sameAsset(t,remote)) {
    const earliest=Math.min(...byTime.keys());
    for(const p of remote) if(p.time<earliest) add(p,remote.source,'bars',interval);
  }
  // Until old observations age out, keep unverified venues separate.
  const earliest=Math.min(...byTime.keys());
  for(const p of cloud) {
    if(!p.source && !p.pairAddress && p.time<earliest && detail) add(p,'Token archive (pool unknown)','archive',p.cap==null?5*minute:3*minute);
  }
  const points=[...byTime.values()].sort((a,b)=>a.time-b.time);
  const measured=points.filter(p=>!p.idle).length, first=points[0]?.time;
  const canFit=measured>1 && detail && first>start+width*.12;
  if(fit && canFit) start=first;
  const x0=start;
  const min=points.length?Math.min(...points.map(p=>p.value)):null;
  const max=points.length?Math.max(...points.map(p=>p.value)):null;
  const range=max-min;
  const gap=hours<1?105_000:hours>6?750_000:390_000;
  const segments=[];
  for(const point of points) {
    const prev=segments.at(-1)?.at(-1);
    const limit=prev?.interval && point.interval ? Math.max(prev.interval,point.interval)*1.75 : gap;
    const samePool=prev?.verified && point.verified && !prev.converted && !point.converted;
    point.breakBefore=!!prev && ((prev.stream!==point.stream && !samePool) || point.time-prev.time>limit);
    if(!prev||point.breakBefore) segments.push([]);
    point.x=(point.time-x0)/Math.max(end-x0,1);
    point.y=range?(max-point.value)/range:.5;
    segments.at(-1).push(point);
  }
  const basis=periodChange(t,hours,metric,local,remote,now,cloud);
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


// A 1h gain should never sit beside a "flat" graph of the last two ticks.
// Show the currently reported activity until a meaningful window is available.
export function previewReady(series,hours) {
  const {points,segments,end,first,min,max}=series;
  return points.length>=5 && end-first>=hours*HOUR*.6 && max>min &&
    segments.some(segment=>segment.length>=3) &&
    !points.some((p,i)=>i && p.time-points[i-1].time>hours*HOUR*.35);
}
function activity(t){
  const a=t.buys?.h1,b=t.sells?.h1;
  if(!Number.isFinite(a)||!Number.isFinite(b)||a+b===0)
    return `<span class="spark-stats"><small>Price · USD</small><b>${price(t.price)}</b><small>1h ${percent(t.change?.h1)}</small></span>`;
  const share=100*a/(a+b);
  return `<span class="spark-stats"><small>Trades · 1h</small><span class="split-count"><b>${a.toLocaleString()} buys</b><b>${b.toLocaleString()} sells</b></span>
    <span class="split-track"><span style="width:${share}%"></span></span></span>`;
}
function shortSource(name) {
  return name?.split(' (')[0] || 'Market';
}
function readout(t,h,metric,local,remote,now,cloud){
  // Use the same rolling price change that appears in the scanner. A market
  // cap comparison always needs a real reported cap for the same pool.
  const change=t.change?.[changeKey(h)];
  if(metric==='price' && provider(t,'price')===t.source && reliableQuote(t,now) &&
      Number.isFinite(change) && change>=-100 && (!t.createdAt || t.createdAt<=quoteTime(t)-h*HOUR))
    return {time:null,change,source:t.source};
  return periodChange(t,h,metric,local,remote,now,cloud);
}
function nearest(points,at,gap){
  return inspectSeries(points,at,gap) || points.reduce((best,p)=>
    !best||Math.abs(at-p.time)<Math.abs(at-best.time)?p:best,null);
}
function axisLabels(low,high,cap){
  if(!positive(low)||!positive(high))return '';
  const values=high===low?[high]:[high,(low+high)/2,low];
  let labels=values.map(cap?money:price);
  if(new Set(labels).size!==values.length)labels=values.map(v=>'$'+v.toLocaleString('en-US',{maximumSignificantDigits:7}));
  return `<div class="y-labels" aria-hidden="true">${labels.map(v=>`<span>${v}</span>`).join('')}</div>`;
}
function draw(el,t,hours,metric,local,remote,cloud,loading) {
  const detail=el.classList.contains('large'), now=Date.now(), cap=metric==='cap';
  const width=hours*HOUR;
  const data=buildSeries(t,hours,metric,local,remote,cloud,detail,false,now);
  let {start,end,min,max,measured,first,segments,points,canFit,gap,fresh}=data;
  const bars=detail&&!cap?candleSeries(t,hours,remote,now):null;
  const candles=bars?.points.length>=2 && el.dataset.style==='candles';
  if(candles){
    points=bars.points;
    gap=bars.interval*1.75;
    first=points[0].time;
    canFit=first>end-width*.88;
    min=Math.min(...points.map(p=>p.low));
    max=Math.max(...points.map(p=>p.high));
    measured=points.length;
  }
  // A young pool can have much less data than the chosen time range.
  // Display the true time span, never stretch a handful of seconds into hours.
  const fit=detail && canFit && (el.dataset.fit==='yes' ||
    (el.dataset.fit!=='no' && first>start+width*.28 && end-first>=minute && measured>=3));
  if(fit)start=first;
  if(candles||fit)for(const p of points)p.x=(p.time-start)/Math.max(end-start,1);
  const label=ms=>timeLabel(ms,end-start>=23*HOUR,end-start<4*minute);
  const conflict=!fresh&&comparison(t,now)?.conflict;
  const sources=[...new Set(points.map(p=>shortSource(p.source)))].join(' + ');
  const estimated=remote.estimated && (candles||points.some(p=>p.converted));
  const quiet=!candles && points.some(p=>p.idle);
  const count=measured+(candles?' × '+(bars.interval/minute)+'m candles':measured===1?' sample':' samples');
  const name=data.range+' '+(cap?'market cap':'price')+' · '+sources+' · '+count;
  if(!detail && (!fresh || !previewReady(data,hours))){
    el.classList.add('summary');
    el.title=fresh?'Pool activity while price history is sparse':conflict?'Prices disagree':'Quote expired';
    el.innerHTML=fresh?activity(t):'<span class="muted">'+el.title+'</span>';
    return;
  }
  if(!detail)el.classList.remove('summary');
  const id='line'+ ++serial;
  const w=detail?540:210,h=detail?200:95,pad=detail?10:8;
  const x=p=>+(pad+p.x*(w-2*pad)).toFixed(2);
  const lower=candles&&fresh?Math.min(min,t.price):min, upper=candles&&fresh?Math.max(max,t.price):max;
  const y=value=>+(pad+(upper>lower?(upper-value)/(upper-lower):.5)*(h-2*pad)).toFixed(2);
  const xy=p=>x(p)+','+y(p.value);
  const dot=(p,r)=>`<circle cx="${x(p)}" cy="${y(p.value)}" r="${r}" fill="currentColor"/>`;
  const basis=readout(t,hours,metric,local,remote,now,cloud);
  const change=basis?.change??(measured>=2?points.at(-1).value-points[0].value:0);
  const trend=change<0?'fall':change>0?'rise':'steady';
  el.dataset.trend=trend;
  let chart=`<svg class="plot" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" ${detail?'tabindex="0" aria-keyshortcuts="ArrowLeft ArrowRight Home End"':''} aria-label="${esc(name)}">
    <defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="${h}">
    <stop offset="0%" stop-color="currentColor" stop-opacity=".24"/>
    <stop offset="100%" stop-color="currentColor" stop-opacity=".005"/></linearGradient></defs>`;
  let gaps=0;
  if(candles) {
    const bw=Math.min(16,Math.max(1,(w-2*pad)*bars.interval/(end-start)*.7));
    if(fresh) chart+=`<path d="M0 ${y(t.price)} H${w}" stroke="currentColor" stroke-dasharray="3 4" opacity=".54"/>`;
    for(const [i,p] of points.entries()){
      if(i && p.time-points[i-1].time>gap)gaps++;
      const up=p.price>=p.open, top=y(Math.max(p.open,p.price)), bottom=y(Math.min(p.open,p.price));
      const center=x(p), color=up?'var(--up)':'var(--down)';
      chart+=`<g class="candle" fill="${color}"><path stroke="${color}" d="M${center} ${y(p.high)} V${y(p.low)}"/><rect x="${center-bw/2}" y="${top}" width="${bw}" height="${Math.max(1,bottom-top)}"/></g>`;
    }
  }else{
    const sparse=segments.length>Math.max(2,points.length*.17) || segments.some((s,i)=>
      i && s[0].time-segments[i-1].at(-1).time>(end-start)*.2);
    for(const [i,segment] of segments.entries()){
      const previous=segments[i-1]?.at(-1), next=segment[0];
      if(previous) {
        // A guide links samples, never inferred prices. No area fill, no
        // fabricated bars, no join to a different pool or legacy venue.
        const sameStream=next.stream===previous.stream && next.source===previous.source;
        const closeInTime=next.time-previous.time<=Math.max(2*minute,Math.min(width*.55,45*minute));
        const seam=next.time-previous.time<=Math.max(3*minute,previous.interval*1.8);
        const samePool=previous.verified && next.verified;
        if(closeInTime && (sameStream || (samePool||seam) && previous.stream!=='archive' && next.stream!=='archive')){
          chart+=`<path class="guide" d="M${xy(previous)} L${xy(next)}" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 4" opacity=".8" fill="none" vector-effect="non-scaling-stroke"/>`;
          gaps++;
        }
      }
      if(segment.length===1) {
        if(!fresh || next!==points.at(-1))chart+=dot(next,2.4);
        continue;
      }
      const line='M'+segment.map(xy).join(' L');
      if(!sparse && segment.length>=3 && segment.at(-1).x-next.x>.05)
        chart+=`<path class="area" d="${line} L${x(segment.at(-1))},${h} L${x(next)},${h} Z" fill="url(#${id})"/>`;
      chart+=`<path class="trace" d="${line}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" stroke-width="${detail?2:1.85}"/>`;
      if(detail && sparse)chart+=segment.map(p=>dot(p,2.1)).join('');
    }
  }
  if(fresh && points.length && positive(cap?t.marketCap:t.price)){
    const endPoint=candles?{x:1,value:t.price}:points.at(-1);
    chart+=`<g opacity=".18">${dot(endPoint,7)}</g>${dot(endPoint,3.2)}`;
  }
  chart+='</svg>';
  if(!detail) {
    el.title=name+' · '+label(first)+' – '+label(end)+(estimated?' · Approximate USD':'');
    el.innerHTML=chart+`<span class="spark-key">${estimated?'≈ ':''}${data.range} price</span>`;
    return;
  }
  const describe=(base,h)=>!base?'No reliable '+(cap?'cap':'price')+' change for '+rangeLabel(h):
    base.time==null?rangeLabel(h)+' change from '+base.source:
    'Change since '+timeLabel(base.time,h===24,true)+' · '+base.source;
  for(const button of el.closest('.details')?.querySelectorAll('button[data-hours]')||[]){
    const h=+button.dataset.hours, result=h===hours?basis:readout(t,h,metric,local,remote,now,cloud);
    const span=button.querySelector('span');
    if(span)span.outerHTML=percent(result?.change);
    button.title=describe(result,h);
  }
  const stamps=[0,.5,1].map(k=>'<span>'+label(start+k*(end-start))+'</span>').join('');
  const insufficient=points.length<2;
  const sparse=measured>1 && end-first<Math.min(2*minute,width*.2);
  const partial=measured>1 && (first-start>Math.max(width*.1,minute) || end-points.at(-1).time>gap);
  const status=conflict?'Conflicting quote excluded':!fresh?'Current quote unavailable':
    loading?'Loading history…':insufficient?'Waiting for history':fit?'Fitted range':partial?'Partial range':'';
  const note=estimated?remote.source:'';
  const explanation=[note,quiet?'Quiet intervals carry the last traded close. They are excluded from the sample count.':'',points.some(p=>p.stream==='archive')?'Earlier samples have an unknown pool':'',
    candles?'Only completed bars are shown. The dotted line shows the latest quote.':
    gaps?'Dashed lines connect observations across gaps.':'',describe(basis,hours)].filter(Boolean).join(' · ');
  const info=[sources,count,quiet?'No-trade intervals shown flat':'',estimated?(remote.source.includes('Kraken')?'≈ USD · Kraken closes':'≈ USD · current rate'):'',!candles&&gaps?'Dashed gaps':'',status].filter(Boolean).join(' · ');
  const mode=bars?`<div class="plot-mode"><button data-chart="line" aria-pressed="${!candles}">Line</button><button data-chart="candles" aria-pressed="${!!candles}" ${bars.points.length<2?'disabled title="Needs two completed market candles in this window"':''}>Candles</button></div>`:'';
  const old=el.querySelector('.plot'), active=el.ownerDocument.activeElement;
  const inspected=Number(old?.dataset.inspectedTime ?? el.dataset.inspectedTime);
  const focus=old&&active===old?'.plot':el.contains(active)&&active?.matches('.fit-chart')?'.fit-chart':
    el.contains(active)&&active?.matches('[data-chart]')?'[data-chart="'+active.dataset.chart+'"]':null;
  delete el.dataset.inspectedTime;
  const summary=insufficient?(cap?'Market cap':'Price')+' · '+data.range:
    (candles?'Candle range':cap?'Cap range':'Price range')+' · '+data.range;
  const fallback=loading?'Loading '+data.range+' history…':cap?'No earlier market cap in this window':'No earlier quote in this window';
  const noHistory=!candles && (insufficient || sparse && !fit);
  const scale=noHistory?'':axisLabels(lower,upper,cap);
  const activeBar=candles && fresh?`<span class="live-rule">Latest ${price(t.price)}</span>`:'';
  el.innerHTML=`<div class="plot-tools"><div class="bounds">${summary}${activeBar}</div>
    ${canFit?'<button type="button" class="fit-chart">'+(fit?'Full '+data.range:'Fit data')+'</button>':''}${mode}</div>
    <div class="chart-frame"><div class="chart-surface${noHistory?' waiting-data':''}">${chart}
      ${noHistory?`<div class="history-message">${sparse&&!loading?'Only a few recent samples':fallback}</div>`:''}
      <div class="axis">${stamps}</div></div>${scale}</div>
    <div class="source" title="${esc(explanation)}">${esc(info)}</div>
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
    const hit=point||nearest(points,at,gap);
    if(!hit)return;
    const stamp=ms=>timeLabel(ms,hours===24,true);
    index=points.indexOf(hit);
    graph.dataset.inspectedTime=String(hit.time);
    const approx=estimated && (candles||hit.converted)?'≈ ':'';
    tag.textContent=candles?
      stamp(hit.time)+' · '+approx+'O '+price(hit.open)+' · H '+price(hit.high)+' · L '+price(hit.low)+' · C '+price(hit.price)+(hit.volume!=null?' · Vol '+money(hit.volume):''):
      stamp(hit.time)+' · '+approx+(cap?'$'+hit.value.toLocaleString('en-US',{maximumFractionDigits:2}):price(hit.value))+' · '+hit.source+(hit.idle?' · No trades, prior close':'');
    tag.hidden=false;cross.hidden=false;marker.hidden=false;
    const left=x(hit)*rect.width/w;
    const top=rect.top-el.getBoundingClientRect().top;
    cross.style.top=top+'px';
    cross.style.height=rect.height+'px';
    tag.style.left=Math.max(0,Math.min(rect.width-tag.offsetWidth,left-tag.offsetWidth/2))+'px';
    cross.style.left=marker.style.left=left+'px';
    const offset=rect.height*y(hit.value)/h;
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
  // Preview cards share the archive and any recent on-demand history. They
  // never consume the candle quota needed when opening a market.
  let fetchBars=detail && metric==='price' && due(key), fetchCloud=due(cloudKey);
  const paint=()=>{
    if(!active())return;
    const remote=metric==='price' && valid(key,5*minute) || [];
    draw(el,t,hours,metric,local,remote,valid(cloudKey,5*minute)||[],fetchBars||fetchCloud);
  };
  paint();
  const work=[];
  if(fetchBars)work.push(cached(key,async()=>{
    const bars=await fetchHistory(t,{hours});
    return bars.solRate?historicalSol(bars).catch(()=>bars):bars;
  },minute).then(()=>{fetchBars=false;paint();}));
  if(fetchCloud)work.push(cached(cloudKey,()=>archive(t.id),90_000).then(()=>{fetchCloud=false;paint();}));
  await Promise.all(work);
}
