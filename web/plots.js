import {renderChart} from './chart.js';
import {discoverySample} from './discovery.js';
import {fetchHistory} from './history.js';
import {historicalSol} from './benchmarks.js';
import {archive} from './cloud.js';
import {price, percent} from './ui.js';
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
const sameAsset=(t,p)=>(!p.id || p.id===t.id) && (!p.address || p.address===t.address) &&
  (!p.chain || p.chain===t.chain) && (p.pairAddress===undefined || p.pairAddress===t.pairAddress);
const sameFeed=(t,p,metric)=>sameAsset(t,p) && (!provider(p,metric)||provider(p,metric)===provider(t,metric));
const aligned=(p,bars)=>Number.isSafeInteger(p.time) && (!bars.intervalMs || p.time%bars.intervalMs===0);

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
    history.last={time,price:t.price,cap:t.marketCap,pairAddress:t.pairAddress,liquidity:t.liquidity,discoverySample:discoverySample(t),
      volume:{m5:t.volume?.m5},source:t.source,priceSource:t.priceSource,capSource:t.capSource,id:t.id};
    ticks.push(history.last);
    // Keep all observed quotes for the five-minute view. Compact older
    // observations into minute snapshots without inventing OHLC values.
    while(ticks[0]?.time<now-6*minute) {
      const tick=ticks.shift();
      if(Math.floor(past.at(-1)?.time/minute)===Math.floor(tick.time/minute)) past.pop();
      past.push(tick);
    }
    // Discovery compares only the preceding eight minutes of the quote
    // clock. Retain chart data for a day without retaining every audit.
    for(let i=past.length-1;i>=0 && past[i].discoverySample;i--){
      if(past[i].time<time-8*minute)past[i].discoverySample=null;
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
    if(values.length || values.lastTrade)cache.set(key,{time:now,values,retryAt:now+ttl});
    else {
      // Retry briefly, without re-dating old candles or exchange rates.
      const previous=cache.get(key);
      cache.set(key,{time:previous?.time??now,values:previous?.values??[],retryAt:now+30_000,failed:true});
    }
  }));
  return pending.get(key);
}
const changeKey=h=>h<1?'m5':'h'+h;
const rangeLabel=h=>h<1?'5m':h+'h';
const youngDay=(t,h,metric)=>metric==='price' && h===24 && positive(t.createdAt) && t.createdAt>quoteTime(t)-DAY;

// During a pool's first day the provider's "24h" comparison can start at
// the launch transaction. Use the first completed 5m close the chart shows.
// A minute chart, an idle price or a token-wide estimate is not that close.
function poolDay(t,remote,end,cloud=[]) {
  const step=5*minute;
  if(!t.pairAddress || provider(t,'price')!==t.source)return [];
  const verified=sameAsset(t,remote) && remote.pairAddress===t.pairAddress &&
    remote.source==='GeckoTerminal' && !remote.estimated && remote.intervalMs===step;
  const valid=p=>sameAsset(t,p) && (!p.source||p.source==='GeckoTerminal') && positive(p.price) &&
    !p.estimate && !p.estimated && Number.isSafeInteger(p.time) && p.time%step===0 &&
    p.time>t.createdAt && p.time<=end;
  const active=p=>valid(p) && !p.idle && (p.volume==null||positive(p.volume));
  let closes=verified?remote.filter(active):[];
  const archived=!closes.length;
  if(archived){
    // The collector only stores close prices, never OHLC or volumes. Require
    // its exact identity and cadence to distinguish these from scanner ticks.
    closes=cloud.filter(p=>p.id===t.id && p.pairAddress===t.pairAddress &&
      p.source==='GeckoTerminal' && p.cap===null && active(p));
  }
  if(!closes.length)return [];
  closes.sort((a,b)=>a.time-b.time);
  const idle=archived?[]:remote.idle?.filter(p=>valid(p) && p.time>closes[0].time);
  return Object.assign(closes,{archived,idle,source:'GeckoTerminal',pairAddress:t.pairAddress,intervalMs:step});
}

// Price and cap have independent baselines. Token-only archives have no
// verified pool or provider, and converted bars use today's exchange rate.
export function periodChange(t,hours,metric,local,remote=[],now=t.observedAt,cloud=[]) {
  const cap=metric==='cap', value=cap?t.marketCap:t.price, end=quoteTime(t);
  if(!reliableQuote(t,now) || !positive(value)) return null;
  if(youngDay(t,hours,metric)){
    const first=poolDay(t,remote,end,cloud)[0];
    if(!first || first.time>=end || first.time-t.createdAt>5*minute)return null;
    const change=(value/first.price-1)*100;
    return Number.isFinite(change)?{time:first.time,change,source:'GeckoTerminal',sinceFirstClose:true}:null;
  }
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
    for(const p of remote) if(sameAsset(t,p)&&aligned(p,remote)&&!p.idle) consider(p,remote.source||'Market candles');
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
  const young=youngDay(t,hours,metric);
  if(young){
    remote=poolDay(t,remote,end,cloud);
    // A captured launch tick or a second data feed must never precede or
    // overwrite the starting close. If the candle feed is unavailable, show
    // only the selected pool's own observations after its first 5m boundary.
    const after=remote.at(-1)?.time ?? (Math.floor(t.createdAt/(5*minute))+1)*5*minute;
    const fallback=p=>(!remote.length||remote.archived) && t.pairAddress && p.pairAddress===t.pairAddress &&
      p.id===t.id && p.source===t.source && !p.estimated && p.time>after;
    local=local.filter(fallback);
    cloud=cloud.filter(fallback);
  }
  const byTime=new Map();
  const add=(p,source,stream,interval)=>{
    const value=cap?p.cap:p.price;
    if(!positive(value)||!Number.isSafeInteger(p.time)||p.time<start||p.time>end||!sameAsset(t,p)||
       p.estimate || p.estimated || p.time<t.createdAt) return;
    byTime.set(p.time,{time:p.time,value,source,stream,interval,
      verified:!!t.pairAddress && (stream==='quote' || p.pairAddress===t.pairAddress ||
        stream!=='archive' && remote.pairAddress===t.pairAddress),
      idle:stream==='idle',converted:stream==='bars' && !!remote.estimated && source===remote.source});
  };
  const interval=remote.intervalMs || (hours>6?5*minute:minute);
  const source=provider(t,metric)||'Local quotes';
  for(const p of local) if(p.time<quoteTime(t)&&sameFeed(t,p,metric)) add(p,source,'quote',p.source?minute:null);
  if(fresh) add({time:end,price:t.price,cap:t.marketCap},source,'quote',minute);
  // A quote at 12:01:45 cannot stand in for the 12:01:00 candle close.
  // Keep both timestamps. For an exact tie the visible quote wins.
  const bucket=time=>Math.floor(time/interval);
  const covered=new Set([...byTime.keys()].filter(time=>!young||time%interval===0).map(bucket));
  if(!cap && sameAsset(t,remote) && !remote.estimated) {
    for(const p of remote) if(!byTime.has(p.time)&&aligned(p,remote)&&!p.idle) {
      add(p,remote.source||'Market candles','bars',interval);
      if(byTime.has(p.time))covered.add(bucket(p.time));
    }
  }
  // A confirmed no-trade minute must not oscillate between a sampled pool
  // quote and the last trade. Keep that bar's own closing price until a trade.
  const quiet=detail && !cap && !!remote.pairAddress && sameAsset(t,remote) && !remote.estimated && remote.idle;
  if(quiet)for(const p of quiet)if(!byTime.has(p.time)&&aligned(p,remote)){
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
    const limit=prev?.interval && point.interval ? Math.max(15_000,Math.max(prev.interval,point.interval)*1.75) : gap;
    const samePool=prev?.verified && point.verified && !prev.converted && !point.converted;
    point.breakBefore=!!prev && ((prev.stream!==point.stream && !samePool) || point.time-prev.time>limit);
    if(!prev||point.breakBefore) segments.push([]);
    point.x=(point.time-x0)/Math.max(end-x0,1);
    point.y=range?(max-point.value)/range:.5;
    segments.at(-1).push(point);
  }
  const basis=periodChange(t,hours,metric,local,remote,now,cloud);
  return {start,end,min,max,measured,first,segments,points,canFit,gap,range:rangeLabel(hours),fresh,young,
    delta:basis?.change??null,basis,partial:young||measured<2||first-start>Math.min(width*.1,360_000)||
      segments.length>1||points.at(-1)?.time<end-gap};
}

// Only completed OHLC bars can establish highs and lows.
export function candleSeries(t,hours,remote,now=t.observedAt) {
  const end=reliableQuote(t,now)?quoteTime(t):now, start=end-hours*HOUR;
  if(youngDay(t,hours,'price'))remote=poolDay(t,remote,end);
  const interval=remote.intervalMs || (hours>6?5*minute:minute);
  const bars=new Map();
  if(sameAsset(t,remote)) for(const p of remote){
    if(!sameAsset(t,p) || !aligned(p,remote) || p.time<=start || p.time>end || p.time<t.createdAt ||
       p.idle || p.estimate || p.estimated ||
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
function readout(t,h,metric,local,remote,now,cloud){
  // Use the same rolling price change that appears in the scanner. A market
  // cap comparison always needs a real reported cap for the same pool.
  const change=t.change?.[changeKey(h)];
  if(metric==='price' && provider(t,'price')===t.source && reliableQuote(t,now) &&
      Number.isFinite(change) && change>=-100 && (!t.createdAt || t.createdAt<=quoteTime(t)-h*HOUR))
    return {time:null,change,source:t.source};
  return periodChange(t,h,metric,local,remote,now,cloud);
}
// A venue-less archive cannot be used to fill a chart for a specific pool.
// Prefer measured USD samples. If a converted candle series offers better
// history, show it independently and keep the spot quote in the header.
export function displaySeries(t,hours,metric,local,remote,cloud,now) {
  const known=cloud.filter(p=>p.source&&p.pairAddress);
  // Keep live ticks after the latest close and during gaps. For completed
  // intervals use one verified source for line, candle, volume and hover.
  // In particular, avoid weaving stale polling snapshots between swaps.
  if(metric==='price' && t.pairAddress && remote.pairAddress===t.pairAddress &&
     sameAsset(t,remote) && remote.source==='GeckoTerminal' && !remote.estimated && positive(remote.intervalMs)){
    const end=reliableQuote(t,now)?quoteTime(t):now;
    const closed=new Set([...remote,...(remote.idle||[])].filter(p=>sameAsset(t,p) && aligned(p,remote) &&
      positive(p.price) && p.time<=end && p.time>=end-hours*HOUR && !p.estimated && !p.estimate).map(p=>p.time));
    const keep=p=>!closed.has(Math.ceil(p.time/remote.intervalMs)*remote.intervalMs);
    local=local.filter(keep);
  }
  const direct=buildSeries(t,hours,metric,local,remote.estimated?[]:remote,known,true,false,now);
  if(metric==='cap'||youngDay(t,hours,metric)||!remote.estimated||!sameAsset(t,remote))return direct;
  const points=remote.filter(p=>p.time>=direct.start&&p.time<=direct.end&&p.time>= (t.createdAt||0)&&
    sameAsset(t,p)&&positive(p.price)&&aligned(p,remote))
    .map(p=>({time:p.time,value:p.price,source:remote.source,converted:true,interval:remote.intervalMs}));
  if(points.length<2 || direct.end-points.at(-1).time>Math.max(2*remote.intervalMs,120_000))return direct;
  const length=points.at(-1).time-points[0].time;
  const measuredSpan=direct.end-direct.first;
  if(direct.points.length>=points.length && measuredSpan>=length*.85)return direct;
  if(measuredSpan>length*2&&direct.points.length>=6)return direct;
  const min=Math.min(...points.map(p=>p.value)),max=Math.max(...points.map(p=>p.value));
  const segments=[];
  for(const [i,p] of points.entries()){
    p.breakBefore=i>0 && p.time-points[i-1].time>1.75*remote.intervalMs;
    if(!i||p.breakBefore)segments.push([]);
    p.x=(p.time-direct.start)/(direct.end-direct.start);
    p.y=max===min ? .5 : (max-p.value)/(max-min);
    segments.at(-1).push(p);
  }
  const first=points[0].time;
  return {...direct,points,first,min,max,segments,measured:points.length,canFit:first-direct.start>hours*HOUR*.12,
    partial:segments.length>1||first-direct.start>Math.max(1.75*remote.intervalMs,hours*HOUR*.1)};
}

function draw(el,t,hours,metric,local,remote,cloud,loading,cachedHistory){
  const now=Date.now(),cap=metric==='cap';
  const series=displaySeries(t,hours,metric,local,remote,cloud,now);
  if(!el.classList.contains('large')){
    if(!series.fresh||!previewReady(series,hours)){
      el.classList.add('summary');
      el.innerHTML=series.fresh?activity(t):'<span class="muted">Quote unavailable</span>';
    }else{
      el.classList.remove('summary');
      const {points,min,max,start,end}=series;
      el.dataset.trend=points.at(-1).value>=points[0].value?'rise':'fall';
      el.innerHTML='<svg viewBox="0 0 140 44" preserveAspectRatio="none" role="img" aria-label="Price trend"><path class="trace" stroke-width="1.8" stroke="currentColor" fill="none" d="'+
        points.map((p,i)=>(!i||p.breakBefore?'M':'L')+((p.time-start)/(end-start)*140).toFixed(2)+' '+(3+38*(max-p.value)/(max-min)).toFixed(2)).join(' ')+'"/></svg>';
    }
    return;
  }
  const bars=candleSeries(t,hours,cap?[]:remote,now);
  bars.estimated=remote.estimated;
  bars.tokenWide=remote.estimated&&!remote.pairAddress;
  bars.source=remote.source;
  if(remote.lastTrade&&remote.lastTrade.time<=series.end&&remote.pairAddress===t.pairAddress)bars.lastTrade=remote.lastTrade;
  // A volume histogram must always come from the same series as its chart.
  if(remote.estimated&&!series.points[0]?.converted && (el.dataset.style!=='candles'||bars.points.length<2))bars.hideVolume=true;
  for(const button of el.closest('.details')?.querySelectorAll('button[data-hours]')||[]){
    const h=+button.dataset.hours;
    const basis=youngDay(t,h,metric)?(h===hours?series.basis:null):readout(t,h,metric,local,remote,now,cloud);
    const span=button.querySelector('span');
    if(span)span.outerHTML=percent(basis?.change);
    button.title=basis?.sinceFirstClose?'Since first close · '+timeLabel(basis.time,true)+' · '+basis.source:
      basis?rangeLabel(h)+' change · '+basis.source:'No reliable comparison for this period';
  }
  if(youngDay(t,hours,metric)){
    const header=el.closest('.spotlight')?.querySelector('.spot-value');
    const change=header?.querySelector('span'), period=header?.querySelector('small');
    if(change)change.outerHTML=percent(series.basis?.change);
    if(period)period.textContent=series.basis?.sinceFirstClose?'since first close':'24h';
  }
  const redraw=()=>draw(el,t,hours,metric,local,remote,cloud,loading,cachedHistory);
  renderChart(el,{series,bars,metric,hours,id:++serial,loading,cachedHistory,conflict:comparison(t,now)?.conflict,
    tag:series.fresh?'Sampled '+timeLabel(quoteTime(t),false,true):'',redraw});
}

export async function plot(el,t,hours=6,metric='price'){
  const key=t.id+':'+t.pairAddress+':'+t.dex+':'+(hours<1?'seconds':hours>6?'day':'minute');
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
    const cachedBars=valid(key,5*minute);
    const barsKey=hours<1 && !cachedBars?.length && !cachedBars?.lastTrade ? key.replace(/:seconds$/,':minute') : key;
    const remote=metric==='price' && valid(barsKey,5*minute) || [];
    const cloud=valid(cloudKey,5*minute)||[];
    const cachedHistory=remote.length ? cache.get(barsKey)?.failed : cloud.length && cache.get(cloudKey)?.failed;
    draw(el,t,hours,metric,local,remote,cloud,fetchBars||fetchCloud,cachedHistory);
  };
  paint();
  const work=[];
  if(fetchBars)work.push(cached(key,async()=>{
    const bars=await fetchHistory(t,{hours,geckoOnly:youngDay(t,hours,metric)});
    return bars.solRate?historicalSol(bars).catch(()=>bars):bars;
  },hours<1?15_000:minute).then(()=>{fetchBars=false;paint();}));
  if(fetchCloud)work.push(cached(cloudKey,()=>archive(t.id),90_000).then(()=>{fetchCloud=false;paint();}));
  await Promise.all(work);
}
