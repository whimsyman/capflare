// Market chart. Keep drawing coordinates independent of CSS pixels. Dates,
// labels, last price and the cursor all use the same visible time domain.
import {esc,price,money,pct,icon} from './ui.js';

const W=960,H=320,edge=12;
const numeric=(value,places)=>value.toLocaleString('en-US',{maximumSignificantDigits:places});
const times=new Map();
function stamp(ms,seconds=false,day=false){
  const key=seconds+':'+day;
  if(!times.has(key)) times.set(key,new Intl.DateTimeFormat([],{
    day:day?'numeric':undefined,month:day?'short':undefined,hour:'2-digit',minute:'2-digit',
    second:seconds?'2-digit':undefined,hourCycle:'h23'
  }));
  return times.get(key).format(ms);
}
const valid=n=>Number.isFinite(n)&&n>0;
const clamp=(n,a,b)=>Math.max(a,Math.min(n,b));
const pt=n=>+n.toFixed(2);
const short=s=>s?.split(' (')[0]||'Pool';
const formatter=(cap,value,digits=6)=>{
  if(value===0)return '$0';
  if(!valid(value))return '—';
  if(cap && digits<=6)return money(value);
  return '$'+(value<1e-7?value.toExponential(4):numeric(value,digits));
};

// Seed with nine complete consecutive pool closes. Reset after a missing
// interval. Compute before zooming so the same close always has the same EMA.
export function closeAverage(bars) {
  const result=[];
  let count=0,previous=0,mean=0;
  for(const bar of bars.points){
    if(bar.time-previous!==bars.interval){count=0;mean=0;}
    previous=bar.time;
    const value=bar.price;
    if(!valid(value)||bar.idle){count=0;mean=0;continue;}
    count++;
    mean+=(value-mean)*(count<=9?1/count:.2);
    if(count>=9)result.push({time:bar.time,value:mean,breakBefore:count===9});
  }
  return result;
}

// The fallback token/SOL feed and the spot quote are different series. Never
// attach the spot price to an approximate history, even for the same mint.
export function chartWindow(series,bars,style,zoom=1,offset=0,anchor=0,showAverage=false) {
  const candles=style==='candles' && bars.points.length>=2;
  let points=candles?bars.points:series.points;
  const first=points[0]?.time??series.start, last=points.at(-1)?.time??series.end;
  const step=bars.interval;
  const domain=Math.max(1,last-first);
  const maxZoom=clamp(points.length/4,1,16);
  const scale=clamp(Number(zoom)||1,1,maxZoom);
  // Panning into history pins the right edge across quote refreshes. When
  // the live edge is selected it advances with each new observation.
  const drift=valid(Number(anchor))?last-Number(anchor):Number(offset)||0;
  const right=last-clamp(drift,0,domain-domain/scale);
  const left=right-domain/scale;
  const filtered=points.filter(p=>p.time>=left&&p.time<=right);
  const fitted=filtered.length>=2 && scale>1;
  if(fitted)points=filtered;
  const start=fitted?left:first, end=fitted?right:last;
  const useBars=bars.points.filter(b=>b.time>=start&&b.time<=end);
  const hasVolume=!bars.hideVolume&&useBars.some(b=>valid(b.volume));
  const averages=bars.hideVolume?[]:closeAverage(bars).filter(p=>p.time>=start&&p.time<=end);
  const canAverage=averages.some((p,i)=>i&&!p.breakBefore);
  const overlay=canAverage&&showAverage?averages:[];
  // When candles are sparse, leave the intervals with no measured volume empty.
  const plotBottom=hasVolume?244:304, top=16;
  const low=points.length?Math.min(...points.map(p=>candles?p.low:p.value)):0;
  const high=points.length?Math.max(...points.map(p=>candles?p.high:p.value)):1;
  // A minimum vertical range keeps a sub-basis-point move from filling the pane.
  const floor=Math.min(low,...overlay.map(p=>p.value)),ceiling=Math.max(high,...overlay.map(p=>p.value));
  const range=Math.max(ceiling-floor,ceiling*.002);
  const half=range*.57;
  const lower=Math.max(0,(ceiling+floor)/2-half), upper=(ceiling+floor)/2+half;
  const spacing=Math.min(32,(W-2*edge)*step/Math.max(1,end-start));
  const pad=hasVolume||candles?Math.max(edge,spacing/2+2):edge;
  const x=time=>pt(pad+(W-2*pad)*(time-start)/Math.max(1,end-start));
  const y=value=>pt(top+(plotBottom-top)*(upper-value)/(upper-lower));
  const width=clamp(spacing*.74,1,24);
  const result={points,candles,hasVolume,low,high,x,y,width,pad,start,end,step,domain,overlay,canAverage,
    maxZoom,zoom:fitted?scale:1,offset:fitted?last-end:0,volumes:useBars,top,plotBottom,lower,upper};
  return result;
}

export function priceDrawing(view,id) {
  const {x,y,width,points,candles,hasVolume,volumes,step,plotBottom,upper,lower}=view;
  if(points.length<2)return {drawing:'',gaps:0,ticks:[]};
  const last=points.at(-1);
  const ticks=Array.from({length:5},(_,i)=>upper-(upper-lower)*i/4);
  let drawing='<g fill="none" stroke="#8597bc" stroke-opacity=".16" stroke-width="1" vector-effect="non-scaling-stroke">'+
    ticks.map(v=>'<path d="M0 '+y(v)+' H'+W+'"/>').join('')+
    [1,2,3].map(n=>'<path stroke-opacity=".09" d="M'+x(view.start+(view.end-view.start)*n/4)+' 0 V'+H+'"/>').join('')+'</g>';
  const trend=b=>b.price>=b.open?'#38dbb0':'#ff718a';
  if(hasVolume){
    const peak=Math.max(...volumes.map(b=>b.volume||0));
    drawing+='<g class="volumes" opacity=".5">'+volumes.filter(b=>valid(b.volume)).map(b=>{
      const h=Math.max(1,pt(b.volume/peak*51));
      return '<rect x="'+pt(x(b.time)-width/2)+'" y="'+(H-h)+'" width="'+width+'" height="'+h+'" rx=".8" fill="'+trend(b)+'"/>';
    }).join('')+'</g>';
  }
  let gaps=0;
  if(candles){
    for(const [i,p] of points.entries()){
      const center=x(p.time),a=y(p.open),b=y(p.price),color=trend(p);
      if(i&&p.time-points[i-1].time>step*1.5)gaps++;
      drawing+='<g class="candle" stroke="'+color+'" fill="'+color+'"><path vector-effect="non-scaling-stroke" d="M'+center+' '+y(p.high)+' V'+y(p.low)+'"/>'+
        '<rect stroke="none" x="'+pt(center-width/2)+'" y="'+Math.min(a,b)+'" width="'+width+'" height="'+Math.max(1.5,pt(Math.abs(a-b)))+'" rx=".6"/></g>';
    }
  }else{
    const xy=p=>x(p.time)+' '+y(p.value);
    let line='M'+xy(points[0]), guides='';
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i];
      if(b.breakBefore){
        gaps++;
        guides+='M'+xy(a)+' L'+xy(b)+' ';
        line+=' M'+xy(b);
      }else line+=' L'+xy(b);
    }
    if(!gaps && points.length>=6 && view.high>view.low){
      drawing+='<defs><linearGradient id="'+id+'" x1="0" x2="0" y1="0" y2="1">'+
        '<stop stop-color="currentColor" stop-opacity=".25"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>'+
        '<path class="area" fill="url(#'+id+')" d="'+line+' L'+x(last.time)+' '+plotBottom+' H'+x(points[0].time)+' Z"/>';
    }
    const path=(cls,d,extra)=>'<path class="'+cls+'" d="'+d+'" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" '+extra+'/>';
    drawing+=path('trace',line,'stroke-width="2"');
    if(gaps)drawing+=path('guide',guides,'stroke-width="1.5" stroke-dasharray="4 4" opacity=".75"');
  }
  if(view.overlay.length){
    const path=view.overlay.map((p,i)=>(i&&!p.breakBefore?'L':'M')+x(p.time)+' '+y(p.value)).join(' ');
    drawing+='<path class="ema-line" d="'+path+'" stroke-width="1.6" stroke-linejoin="round" fill="none" vector-effect="non-scaling-stroke"/>';
  }
  drawing+='<path stroke="currentColor" stroke-opacity=".6" vector-effect="non-scaling-stroke" stroke-dasharray="4 5" d="M0 '+y(last.value)+' H'+W+'"/>';
  return {drawing,gaps,ticks};
}

export function renderChart(el,{series,bars,metric,hours,id,loading,cachedHistory,conflict,redraw,tag}) {
  const cap=metric==='cap';
  const view=chartWindow(series,bars,el.dataset.style,el.dataset.zoom,el.dataset.offset,el.dataset.anchor,el.dataset.ema==='on');
  const {points,candles,x,y,start,end,hasVolume,step,zoom,offset,domain}=view;
  const empty=points.length<2, last=points.at(-1);
  const estimated=candles?bars.estimated:points.some(p=>p.converted);
  // The rolling provider percentage may cover a different window. Use the
  // exact visible endpoints for this label and for the direction color.
  const opening=candles?points[0]?.open:points[0]?.value;
  const direction=empty?0:last.value-opening;
  const move=valid(opening)?direction/opening*100:null;
  const visibleChange=empty||!Number.isFinite(move)?'':
    '<span title="'+(candles?'First visible open to last completed close':'First to last visible observation')+'">Plotted <b class="visible-change">'+(estimated?'≈ ':'')+pct(move)+'</b></span>';
  el.dataset.trend=direction>0?'rise':direction<0?'fall':'steady';
  const sources=[...new Set(points.map(p=>short(p.source)))].join(' + ');
  const {drawing,gaps,ticks}=priceDrawing(view,'sweep'+id);
  const age=series.end-(last?.time??end);
  const delayed=!empty && age>step*2 && zoom===1;
  const clipped=!empty && (series.young || start-series.start>Math.max(step*1.2,hours*360000) || delayed);
  const observations=points.filter(p=>!p.idle).length;
  const precision=ticks.length && new Set(ticks.map(v=>formatter(cap,v))).size<ticks.length?8:6;
  const format=value=>formatter(cap,value,precision);
  // Reserve a fixed, compact axis width on narrow screens. Inspection and
  // range labels retain the decimal form even when an axis tick needs powers.
  const axisValue=value=>format(value).length>11?'$'+value.toExponential(4):format(value);
  const title=cap?'Market cap':'Price';
  const showDate=new Date(start).toDateString()!==new Date(end).toDateString();
  const windowLabel=empty?'':stamp(start,hours<1,showDate)+' – '+stamp(end,hours<1,showDate);
  const prior=!cap && bars.lastTrade;
  const quiet=prior && prior.time<series.start;
  const interval=step<60_000?step/1000+'s':step/60_000+'m';
  const count=observations===1?'1 observation':observations+' observations';
  const since=series.basis?.sinceFirstClose && !empty && zoom===1 && !candles && !estimated;
  const summary=[since?pct(series.basis.change)+' since first close':'',sources,estimated&&bars.tokenWide?'Token-wide trades':'',
    estimated?'≈ USD':'',candles?interval+' candles':observations<=8?count:'',
    view.overlay.length?'EMA 9 · '+interval:'',
    quiet?'Last trade '+stamp(prior.time,true,true):'',
    zoom>1?'Zoom '+numeric(zoom,2)+'×':clipped?'Partial range':'',gaps?candles?'Missing candles':'Dashed gaps':'',
    cachedHistory?'Cached history':'',
    conflict?'Quote excluded':!series.fresh?'Quote expired':''].filter(Boolean).join(' · ');
  const asOf=empty?'':zoom>1?'Viewing '+windowLabel:candles||estimated?'Last close '+stamp(last.time,true,showDate):
    !series.fresh?'Last point '+stamp(last.time,true,showDate):tag||'';
  const localZone=new Intl.DateTimeFormat([],{timeZoneName:'short'}).formatToParts(last?.time??end)
    .find(p=>p.type==='timeZoneName')?.value||'local';
  const explanation=[since?'Latest quote compared with the first available 5m pool close at '+stamp(series.basis.time,false,true)+'.':'',
    estimated?bars.source:'',gaps?'Only recorded observations can be inspected.':'',
    points.some(p=>p.idle)?'Flat intervals include confirmed minutes without trades.':'',
    cachedHistory?'Refresh failed. Showing the last available history.':'',
    'Times use your local clock. Use arrow keys to inspect prices.'].filter(Boolean).join(' ');
  const description=empty?'No '+title.toLowerCase()+' history':title+' · '+windowLabel+' · '+summary+
    (candles||observations>8?' · '+observations+' observations':'');
  const mode=cap?'':`<div class="plot-mode" role="group" aria-label="Chart style">
    <button data-chart="line" aria-pressed="${!candles}">${icon('trend',14)}Line</button>
    <button data-chart="candles" aria-pressed="${candles}" ${bars.points.length<2?'disabled title="Needs two completed candles in this period"':''}>${icon('candles',14)}Candles</button></div>`;
  const old=el.querySelector('.plot'),active=el.ownerDocument.activeElement;
  const inspected=Number(old?.dataset.inspectedTime??el.dataset.inspectedTime);
  const focus=old && active===old?'.plot':el.contains(active)&&active?.dataset?.chart?'[data-chart="'+active.dataset.chart+'"]':
    el.contains(active)&&active?.dataset?.indicator?'[data-indicator="ema"]':
    el.contains(active)&&active?.dataset?.zoomBy?'[data-zoom-by="'+active.dataset.zoomBy+'"]':null;
  delete el.dataset.inspectedTime;
  const control=(name,label,content,disabled=false)=>'<button data-zoom-by="'+name+'" aria-label="'+label+'" title="'+label+'" '+(disabled?'disabled':'')+'>'+content+'</button>';
  const indicator=!cap && view.canAverage?'<button data-indicator="ema" aria-pressed="'+!!view.overlay.length+'" title="Exponential moving average of nine consecutive '+interval+' candle closes">EMA 9</button>':'';
  const tools=empty?'':'<div class="zoom">'+indicator+(zoom>1?control('back','Earlier prices','‹',offset>=domain-domain/zoom)+control('next','Later prices','›',!offset):'')+
    control('out','Zoom out','−',zoom<=1)+control('in','Zoom in','+',zoom>=view.maxZoom)+control('fit','Reset zoom',icon('fit',15),zoom<=1)+'</div>';
  const label=ms=>stamp(ms,end-start<5*60_000);
  const stamps=empty?'':[0,.25,.5,.75,1].map(n=>'<span style="left:'+x(start+(end-start)*n)*100/W+'%">'+label(start+(end-start)*n)+'</span>').join('');
  const yPercent=v=>y(v)*100/H;
  const level=v=>'style="top:'+yPercent(v)+'%"';
  const scale=empty?'':ticks.filter(v=>Math.abs(yPercent(v)-yPercent(last.value))>12).map(v=>'<span '+level(v)+'>'+axisValue(v)+'</span>').join('')+
    '<b '+level(last.value)+' title="'+format(last.value)+'">'+axisValue(last.value)+'</b>'+(hasVolume?'<small>Vol · USD</small>':'');
  const marks=empty||candles?'':points.filter((p,i)=>points.length<=12||p===last||p.breakBefore||points[i+1]?.breakBefore)
    .map(p=>'<i class="point'+(p===last?' latest':'')+'" style="left:'+x(p.time)*100/W+'%;top:'+yPercent(p.value)+'%"></i>').join('');
  const fallback=loading?'Loading '+series.range+' history…':conflict?'Quotes disagree':!series.fresh?'Quote expired':cap?'No earlier market cap':'No earlier price';
  const advice=prior?'Last pool trade '+price(prior.price)+' · '+stamp(prior.time,true,true):'The chart needs two recorded '+(cap?'market caps':'prices')+' in this period.';
  const longer=hours<1?1:hours<6?6:hours<24?24:0;
  const action=longer&&!loading&&!conflict?'<button class="btn" data-'+(el.closest?.('.details')?'hours':'period')+'="'+longer+'">View '+longer+'h history</button>':'';
  const unchanged=view.low===view.high?'<span class="flat-note">No change in recorded '+(cap?'market cap':'price')+'</span>':'';
  const bounds=empty?'':'<div class="plot-range" aria-label="Visible range">'+
    visibleChange+'<span>Low <b>'+format(view.low)+'</b></span><span>High <b>'+format(view.high)+'</b></span></div>';
  const message=empty?`<div class="history-message" role="status">${icon(loading?'refresh':'clock',19)}
    <strong>${fallback}</strong>${loading?'':'<span>'+esc(advice)+'</span>'}${action}</div>`:unchanged;
  el.innerHTML=`<div class="plot-tools">${mode}${bounds}${tools}</div>
    <div class="chart-frame${empty?' waiting-data':''}"><div class="chart-surface">
    <svg class="plot" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" tabindex="${empty?-1:0}" aria-keyshortcuts="ArrowLeft ArrowRight Home End Escape" aria-label="${esc(description)}">${drawing}</svg>
    ${marks}${message}
    <div class="axis">${stamps}</div>
    <span hidden class="cross"></span><span hidden class="cursor-dot"></span><output hidden></output>
    </div><div class="y-labels" aria-hidden="true">${scale}</div></div>
    <div class="source" title="${esc(explanation)}"><span>${esc(empty?'':summary)}</span><span${delayed||cachedHistory?' class="history-delay"':''}>${esc((delayed?'Delayed · ':'')+asOf+(asOf?' '+localZone:''))}</span></div>`;
  const graph=el.querySelector('.plot'),tooltip=el.querySelector('output'),cross=el.querySelector('.cross'),marker=el.querySelector('.cursor-dot');
  for(const button of el.querySelectorAll('[data-chart]'))button.onclick=()=>{
    el.dataset.style=button.dataset.chart;
    delete el.dataset.zoom;
    delete el.dataset.offset;
    delete el.dataset.anchor;
    redraw();
  };
  for(const button of el.querySelectorAll('[data-indicator="ema"]'))button.onclick=()=>{
    el.dataset.ema=el.dataset.ema==='on'?'off':'on';
    redraw();
  };
  for(const button of el.querySelectorAll('[data-zoom-by]'))button.onclick=()=>{
    const action=button.dataset.zoomBy;
    const z=clamp(action==='fit'?1:action==='in'?zoom*2:action==='out'?zoom/2:zoom,1,view.maxZoom);
    const shift=action==='back'?1:action==='next'?-1:0;
    const nextOffset=clamp(offset+shift*domain/zoom*.7,0,domain-domain/z);
    el.dataset.zoom=String(z);
    el.dataset.offset=String(nextOffset);
    if(nextOffset>0)el.dataset.anchor=String(end+offset-nextOffset);
    else delete el.dataset.anchor;
    redraw();
  };
  let index=points.length-1, keyboard=false, touched=false;
  const nearest=time=>{
    let a=0,b=points.length-1;
    while(a<b){const i=(a+b)>>1;if(points[i].time<time)a=i+1;else b=i;}
    return a>0 && time-points[a-1].time<points[a].time-time?a-1:a;
  };
  function showAt(i){
    if(empty)return;
    index=i;
    const p=points[index],rect=graph.getBoundingClientRect();
    graph.dataset.inspectedTime=String(p.time);
    const label=stamp(p.time,true,showDate)+' · '+short(p.source);
    const detail=candles?'O '+format(p.open)+'  H '+format(p.high)+'\nL '+format(p.low)+'  C '+format(p.value):
      format(p.value)+(p.idle?' · No trades':'');
    const vol=hasVolume && (candles?p.volume:view.volumes.find(b=>b.time===p.time)?.volume);
    const mean=view.overlay.find(b=>b.time===p.time);
    tooltip.textContent=label+'\n'+(estimated?'≈ ':'')+detail+(valid(vol)?' · Vol '+money(vol):'')+
      (mean?'\nEMA 9  '+format(mean.value):'');
    tooltip.hidden=cross.hidden=marker.hidden=false;
    const left=x(p.time)*rect.width/W,top=rect.height*y(p.value)/H;
    cross.style.left=marker.style.left=left+'px';
    marker.style.top=top+'px';
    tooltip.style.left=clamp(left-tooltip.offsetWidth/2,0,Math.max(0,rect.width-tooltip.offsetWidth))+'px';
    tooltip.style.top=(top<rect.height*.5?Math.max(0,rect.height-tooltip.offsetHeight-4):3)+'px';
  }
  graph.onpointermove=graph.onpointerdown=e=>{
    const rect=graph.getBoundingClientRect();
    if(empty||!rect.width)return;
    keyboard=false;
    touched=e.pointerType==='touch';
    const ratio=((e.clientX-rect.left)*W/rect.width-view.pad)/(W-2*view.pad);
    showAt(nearest(start+(end-start)*ratio));
  };
  graph.onkeydown=e=>{
    if(e.key==='Escape' && !tooltip.hidden){e.preventDefault();e.stopPropagation?.();hide();return;}
    if(empty||!['Home','End','ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();
    keyboard=true;
    showAt(e.key==='Home'?0:e.key==='End'?points.length-1:clamp(index+(e.key==='ArrowLeft'?-1:1),0,points.length-1));
  };
  const hide=()=>{
    tooltip.hidden=cross.hidden=marker.hidden=true;
    delete graph.dataset.inspectedTime;
    keyboard=touched=false;
  };
  graph.onpointerleave=()=>{if(!keyboard&&!touched)hide();};
  graph.onpointercancel=hide;
  graph.onpointerup=e=>{if(e.pointerType==='touch'&&!empty)graph.focus?.({preventScroll:true});};
  graph.onblur=hide;
  if(focus){
    const node=el.querySelector(focus);
    (node&&!node.disabled?node:graph).focus({preventScroll:true});
  }
  if(!empty && inspected>=start && inspected<=end){
    keyboard=focus==='.plot'||!old;
    showAt(nearest(inspected));
  }
}
