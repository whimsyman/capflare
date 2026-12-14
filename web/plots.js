import {fetchHistory} from './history.js';
import {esc, price} from './ui.js';
import {HOUR} from './signals.js';

const samples = new Map();
const series = new Map();
const pending = new Map();
let serial = 0;

export function observe(tokens, now) {
  for (const t of tokens) {
    const points = samples.get(t.id) || [];
    if (!points.length || now - points.at(-1).time >= 45_000) points.push({time:now, price:t.price});
    else points[points.length-1] = {time:now, price:t.price};
    samples.set(t.id, points.slice(-360));
  }
  for (const [id, points] of samples) if (points.at(-1).time < now - 6*HOUR) samples.delete(id);
  for (const [id, entry] of series) if (entry.time < now - 6*HOUR) series.delete(id);
}

function plotData(t, hours) {
  const local = samples.get(t.id) || [];
  const end = local.at(-1)?.time || Date.now();
  const begin = end - hours * HOUR;
  const historical = series.get(t.id)?.points;
  const candles = historical?.filter(p=>p.time>=begin && p.time<end-10_000) || [];
  let points = local.filter(p=>p.time >= begin && p.time > (candles.at(-1)?.time || 0));
  let source = 'Local quotes';
  if (candles.length >= 2) {
    source = historical.source + ' + latest quotes';
    points = candles.concat(points);
  } else if (points.length < 4) {
    // Explicitly identify approximate anchors instead of inventing candles.
    const anchors = [];
    for (const [key,m] of [['h6',360],['h1',60],['m5',5]]) {
      const time = end - m * 60_000;
      const pct = t.change[key];
      if (time >= begin && time < points[0]?.time && (!t.createdAt || t.createdAt <= time) && pct!=null && pct > -100)
        anchors.push({time, price:t.price/(1+pct/100)});
    }
    if (anchors.length) source = 'Estimated from reported price changes';
    points = anchors.concat(points);
  }
  return {points, source};
}

function svgChart(points, detail, estimated) {
  const key = 'fill' + ++serial;
  const w = detail ? 500 : 212, h = detail ? 154 : 95, pad = 8;
  let lo = Math.min(...points.map(p=>p.price)), hi = Math.max(...points.map(p=>p.price));
  const start = points[0].time, end = points.at(-1).time;
  const xy = points.map(p=>[
    Math.round(pad+(w-2*pad)*(p.time-start)/(end-start || 1)*10)/10,
    Math.round((pad+(h-2*pad)*(hi===lo?.5:(hi-p.price)/(hi-lo)))*10)/10
  ]);
  // Preserve both high and low values in each horizontal pixel bucket.
  const stride = detail ? 1 : Math.max(1,Math.ceil(xy.length/80));
  const nodes = [];
  for(let i=0; i<xy.length; i+=stride){
    const batch = xy.slice(i,i+stride), yy=batch.map(p=>p[1]);
    const chosen = new Set([yy.indexOf(Math.min(...yy)), yy.indexOf(Math.max(...yy))]);
    if (!i) chosen.add(0);
    if (i+stride>=xy.length) chosen.add(batch.length-1);
    nodes.push(...batch.filter((_,j)=>chosen.has(j)));
  }
  const path = 'M'+nodes.map(p=>p.join(',')).join(' L');
  const [cx,cy] = xy.at(-1);
  return `<svg class="plot" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="${key}" x1="0%" x2="0%" y1="0%" y2="100%">
      <stop offset="0%" stop-color="currentColor" stop-opacity=".27"/><stop offset="100%" stop-color="currentColor" stop-opacity=".005"/>
    </linearGradient></defs>
    <path d="${path} L${cx},${h} L${pad},${h}Z" fill="url(#${key})"/>
    <path d="${path}" fill="none" stroke="currentColor" stroke-width="${detail?1.7:2}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" ${estimated?'stroke-dasharray="5 4"':''}/>
    ${estimated ? nodes.map(([x,y])=>`<circle cx="${x}" cy="${y}" fill="currentColor" r="3"/>`).join('') : ''}
    <circle cx="${cx}" cy="${cy}" r="7.5" fill="currentColor" opacity=".15"/><circle cx="${cx}" cy="${cy}" r="3.4" fill="currentColor"/>
  </svg>`;
}

function draw(el, t, hours, loading=false) {
  const detail = el.classList.contains('large');
  const {points,source} = plotData(t,hours);
  const time = p=> new Date(p.time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
  const caption = source+' · '+points.length+' price points';
  el.title = points.length > 1 ? 'Price · '+time(points[0])+' – '+time(points.at(-1))+' · '+ caption : '';
  if (points.length<2) {
    el.innerHTML = '<span class="muted">'+(loading?'Loading chart…':'Collecting prices')+'</span>';
    return;
  }
  const estimated = source.startsWith('Estimated');
  const note = estimated ? 'Est. · '+points.length+' pts' : source.startsWith('pump') ? '≈ USD' : '';
  el.innerHTML = svgChart(points,detail,estimated) + (detail ?
    `<div class="axis"><span>${time(points[0])}</span><span>${time(points.at(-1))}</span></div>
      <div class="source">${esc(caption)}</div><output hidden></output>` :
      note ? '<span class="estimate">'+note+'</span>':'');
  if (detail) {
    const chart = el.querySelector('.plot'), tag = el.querySelector('output');
    chart.onpointermove = ev => {
      const box = chart.getBoundingClientRect(), x = (ev.clientX-box.left)/box.width;
      const stamp = points[0].time + x*(points.at(-1).time-points[0].time);
      const closest = points.reduce((a,b)=>Math.abs(a.time-stamp) < Math.abs(b.time-stamp)?a:b);
      tag.textContent = time(closest)+'   '+price(closest.price);
      tag.hidden = false;
      tag.style.left = Math.max(0,Math.min(box.width-tag.offsetWidth,x*box.width-tag.offsetWidth/2))+'px';
    };
    chart.onpointerleave = ()=>tag.hidden = true;
  }
}

export async function plot(el,t,hours=6) {
  const id = t.id;
  const previous = series.get(id);
  if (previous?.pair===t.pairAddress && Date.now()-previous.time<150_000) return draw(el,t,hours);
  draw(el,t,hours,true);
  if (!pending.has(id)) pending.set(id,fetchHistory(t).catch(()=>[]));
  const points = await pending.get(id);
  pending.delete(id);
  series.set(id, {pair:t.pairAddress,points:points.length?points:previous?.points, time:Date.now()});
  if (el.isConnected && el.dataset.plot===id) draw(el,t,hours);
}
