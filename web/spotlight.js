import {esc,icon,avatar,price,percent,factor,money,chainName} from './ui.js';
import {plot} from './plots.js';

const periods=[[1/12,'m5','5m'],[1,'h1','1h'],[6,'h6','6h'],[24,'h24','24h']];
const fmtVolume=v=>money(v?.volume?.h1);
export function leaders(items,watch=false){
  const picks=[];
  const take=(label,symbol,metric,format,filter=()=>true)=>{
    let best=null;
    for(const t of items){
      if(!filter(t)||picks.some(p=>p.token.id===t.id)||!Number.isFinite(metric(t)))continue;
      if(!best||metric(t)>metric(best))best=t;
    }
    if(best)picks.push({token:best,label,symbol,display:format(best)});
  };
  const normal=t=>!['Danger','Extended'].includes(t.stage);
  if(!watch){
    take('Rising · 1h','trend',t=>t.change.h1,t=>percent(t.change.h1),t=>normal(t)&&t.volume.h1>=1000&&t.change.h1>0);
    take('Early score','bolt',t=>t.earlyScore,t=>t.earlyScore+'<small> / 100</small>',t=>normal(t)&&t.eligible);
    take('Volume surge','volume',t=>t.acceleration,t=>factor(t.acceleration),t=>normal(t)&&t.acceleration>1&&t.volume.m5>=500&&t.buys.m5>0&&t.sells.m5>0);
    take('Top volume · 1h','flame',t=>t.volume.h1,fmtVolume,t=>normal(t)&&t.volume.h1>0);
  }
  const fillers=[...items].sort((a,b)=>b.volume.h1-a.volume.h1);
  for(const token of fillers){
    if(picks.length===4)break;
    if(!picks.some(p=>p.token.id===token.id))picks.push({token,label:'Price · 1h',symbol:'chart',display:percent(token.change.h1)});
  }
  return picks;
}

// Preserve the selected market and viewport when rankings refresh. Timed
// scans must not replace the user's chart with a different top mover.
export function createSpotlight(root,star){
  let selected='',hours=1,collapsed=false;
  const keep=()=>root.querySelector('.large');
  function render(items,watch=false){
    if(!items.length){root.replaceChildren();return;}
    const picks=leaders(items,watch);
    const t=items.find(row=>row.id===selected)||picks[0].token;
    const previous=keep();
    const focused=previous?.ownerDocument.activeElement;
    const match=previous?.dataset.plot===t.id && previous.dataset.range===String(hours);
    selected=t.id;
    const id=esc(t.id);
    const [,change,period]=periods.find(([h])=>h===hours);
    root.innerHTML=`<section class="spotlight">
      <div class="spot-head">
        <button data-open="${id}" class="spot-asset" title="Open ${esc(t.symbol)} details">
          ${avatar(t)}<span><b dir="auto">${esc(t.symbol)}</b><small>${esc(chainName(t.chain))} · ${esc(t.dex)}</small></span>
        </button>
        ${star(t)}
        <div class="spot-value"><b>${price(t.price)}</b>${percent(t.change[change])}<small>${period}</small></div>
        <button class="square" data-open="${id}" aria-label="Expand ${esc(t.symbol)} chart" title="Token details">${icon('fit',16)}</button>
        <button class="square fold" data-do="fold" aria-label="${collapsed?'Show':'Hide'} chart" aria-expanded="${!collapsed}">${icon('drop',15)}</button>
      </div>
      ${collapsed?'':`<div class="spot-controls"><div class="periods" role="group" aria-label="Chart period">${periods.map(([h,,p])=>'<button data-period="'+h+'" aria-pressed="'+(h===hours)+'">'+p+'</button>').join('')}</div></div>
      <div class="large" data-plot="${id}" data-range="${hours}"></div>`}
    </section>
    ${collapsed?'':`<section class="highlights"><h2>${icon(watch?'star':'pulse',17)} ${watch?'Watching':'Market highlights'}</h2>
      <div class="picks">${picks.map(({token,label,symbol,display})=>`<button data-highlight="${esc(token.id)}" aria-pressed="${token.id===t.id}">
        ${avatar(token)}<span class="pick-id"><b dir="auto">${esc(token.symbol)}</b><small>${icon(symbol,13)}${label}</small></span>
        <span class="pick-value">${display}</span>${icon('right',14)}
      </button>`).join('')}</div>
    </section>`}`;
    const chart=keep();
    if(!chart)return;
    if(match)copyViewport(previous,chart,focused);
    else if(previous?.dataset.style)chart.dataset.style=previous.dataset.style;
    plot(chart,t,hours);
  }
  return {render,reset(){selected='';hours=1;},pick(id){selected=id;collapsed=false;},
    range(h){hours=h;},toggle(){collapsed=!collapsed;},get id(){return selected;},
    get hours(){return hours;}};
}

export function copyViewport(old,chart,focused=old.ownerDocument.activeElement){
  for(const k of ['style','zoom','offset']){
    if(old.dataset[k])chart.dataset[k]=old.dataset[k];
  }
  const previous=old.querySelector('.plot');
  const time=previous?.dataset.inspectedTime;
  if(time && previous===focused)chart.dataset.inspectedTime=time;
}
