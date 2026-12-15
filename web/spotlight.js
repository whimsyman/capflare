import {esc,icon,avatar,price,percent,factor,money,chainName} from './ui.js';
import {plot} from './plots.js';
import {ageLabel} from './health.js';

const periods=[[1/12,'m5','5m'],[1,'h1','1h'],[6,'h6','6h'],[24,'h24','24h']];
const fmtVolume=v=>money(v?.volume?.h1);
// A provider may return the move since launch under every rolling window.
// Compare against the quote time, even if a refresh arrived much later.
function changeFor(t,hours,key){
  const value=t.change?.[key];
  const at=t.priceAt??t.observedAt;
  const age=t.createdAt&&Number.isFinite(at)?at-t.createdAt:t.age;
  return Number.isFinite(value)&&value>=-100&&(!Number.isFinite(age)||age>=hours*3600_000)?value:null;
}
const hourChange=t=>changeFor(t,1,'h1');

// Keep more than the common "pump" suffix visible for Solana addresses.
function contract(t){
  const [network,mint]=t.id.split(':');
  const address=t.address||mint||t.id;
  const chain=chainName(t.chain||network);
  const fragment=address.length>13?address.slice(0,6)+'…'+address.slice(-6):address;
  return {fragment:esc(fragment),short:esc(chain+' · '+fragment),full:esc(chain+' · '+address)};
}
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
    take('Repeated demand','compass',t=>t.discovery?.score,t=>t.discovery.score+'<small> / 100</small>',t=>t.discovery?.eligible);
    take('Rising · 1h','trend',hourChange,t=>percent(hourChange(t)),t=>normal(t)&&t.volume.h1>=1000&&hourChange(t)>0);
    take('Early score','bolt',t=>t.earlyScore,t=>t.earlyScore+'<small> / 100</small>',t=>normal(t)&&t.eligible);
    take('Volume surge','volume',t=>t.acceleration,t=>factor(t.acceleration),t=>normal(t)&&t.acceleration>1&&t.volume.m5>=500&&t.buys.m5>0&&t.sells.m5>0);
    if(picks.length<4)take('Top volume · 1h','flame',t=>t.volume.h1,fmtVolume,t=>normal(t)&&t.volume.h1>0);
  }
  const fillers=[...items].sort((a,b)=>b.volume.h1-a.volume.h1);
  for(const token of fillers){
    if(picks.length===4)break;
    if(picks.some(p=>p.token.id===token.id))continue;
    const change=hourChange(token);
    picks.push({token,label:change==null?'Price · USD':'Price · 1h',symbol:'chart',
      display:change==null?price(token.price):percent(change)});
  }
  return picks;
}

const sameSymbol=(a,b)=>!!a?.symbol&&a.symbol.toUpperCase()===b?.symbol?.toUpperCase();
function highlights(picks,watch,selected,identity){
  if(!picks.length)return '';
  return `<section class="highlights"><h2>${icon(watch?'star':'pulse',17)} ${watch?'Watching':'Market highlights'}</h2>
    <div class="picks">${picks.map(({token,label,symbol,display})=>{
      const mint=contract(token);
      const duplicate=(token.id!==selected&&sameSymbol(token,identity))||picks.some(p=>p.token.id!==token.id&&sameSymbol(token,p.token));
      return `<button data-highlight="${esc(token.id)}" aria-pressed="${token.id===selected}" title="${mint.full}">
        ${avatar(token)}<span class="pick-id"><b dir="auto">${esc(token.symbol)}</b><small>${icon(symbol,13)}${label}</small>${duplicate?'<small class="pick-contract">'+mint.fragment+'</small>':''}</span>
        <span class="pick-value">${display}</span>${icon('right',14)}
      </button>`;
    }).join('')}</div>
  </section>`;
}

// Preserve the selected market and viewport when rankings refresh. Timed
// scans must not replace the user's chart with a different top mover.
export function createSpotlight(root,star){
  let selected='',hours=1,collapsed=false,pinned=false,identity=null;
  const keep=()=>root.querySelector('.large');
  function pick(id){
    if(selected!==id)identity=null;
    selected=id;
    pinned=!!id;
    collapsed=false;
  }
  function render(items,watch=false,preferredId=''){
    if(!selected&&preferredId)pick(preferredId);
    const picks=leaders(items,watch);
    const current=items.find(row=>row.id===selected);
    if(!current&&selected&&sameSymbol(identity,picks[0]?.token))pinned=true;
    if(pinned&&!current){
      // Keep the contract identity only. An old price or a namesake would
      // silently attribute someone else's data to the selected market.
      const name=identity?.symbol?esc(identity.symbol)+' · ':'';
      const mint=contract(identity||{id:selected});
      root.innerHTML=`<section class="spotlight"><div class="spot-unavailable" role="status">
        <strong title="${mint.full}">${name}${mint.short}</strong>
        <p>This contract is outside the current results. ${picks.length?'Choose another market or wait for it to return.':'Adjust your filters or wait for another scan.'}</p>
      </div></section>${highlights(picks,watch,selected,identity)}`;
      return;
    }
    if(!items.length){root.replaceChildren();return;}
    const t=current||picks[0].token;
    const previous=keep();
    const focused=previous?.ownerDocument.activeElement;
    const venue=t.pairAddress||t.source||'';
    const match=previous?.dataset.plot===t.id && previous.dataset.range===String(hours) && previous.dataset.venue===venue;
    selected=t.id;
    identity={id:t.id,chain:t.chain,address:t.address,symbol:t.symbol};
    const mint=contract(t);
    const id=esc(t.id);
    const [,change,period]=periods.find(([h])=>h===hours);
    root.innerHTML=`<section class="spotlight">
      <div class="spot-head">
        <button data-open="${id}" class="spot-asset" title="${mint.full} · ${esc(t.source||t.dex)}">
          ${avatar(t)}<span><b dir="auto">${esc(t.symbol)}</b><small class="spot-contract">${mint.short}<span class="spot-venue"> · ${esc(t.dex)}</span><span class="spot-age" data-age="${t.priceAt??t.observedAt}">${ageLabel(Date.now()-(t.priceAt??t.observedAt))}</span></small></span>
        </button>
        ${star(t)}
        <div class="spot-value"><b>${price(t.price)}</b>${percent(changeFor(t,hours,change))}<small>${period}</small></div>
        <button class="square" data-open="${id}" aria-label="Expand ${esc(t.symbol)} chart" title="Token details">${icon('fit',16)}</button>
        <button class="square fold" data-do="fold" aria-label="${collapsed?'Show':'Hide'} chart" aria-expanded="${!collapsed}">${icon('drop',15)}</button>
      </div>
      ${collapsed?'':`<div class="spot-controls"><div class="periods" role="group" aria-label="Chart period">${periods.map(([h,,p])=>'<button data-period="'+h+'" aria-pressed="'+(h===hours)+'">'+p+'</button>').join('')}</div></div>
      <div class="large" data-plot="${id}" data-venue="${esc(venue)}" data-range="${hours}"></div>`}
    </section>
    ${collapsed?'':highlights(picks,watch,selected,identity)}`;
    const chart=keep();
    if(!chart)return;
    if(match)copyViewport(previous,chart,focused);
    else if(previous?.dataset.style)chart.dataset.style=previous.dataset.style;
    plot(chart,t,hours);
  }
  return {render,reset(){selected='';hours=1;pinned=false;identity=null;},pick,
    range(h){if(periods.some(([period])=>period===h)){hours=h;if(selected)pinned=true;}},
    toggle(){collapsed=!collapsed;},get id(){return selected;},
    get hours(){return hours;}};
}

export function copyViewport(old,chart,focused=old.ownerDocument.activeElement){
  for(const k of ['style','zoom','offset','anchor','ema']){
    if(old.dataset[k])chart.dataset[k]=old.dataset[k];
  }
  const previous=old.querySelector('.plot');
  const time=previous?.dataset.inspectedTime;
  if(time && previous===focused)chart.dataset.inspectedTime=time;
}
