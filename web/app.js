import {fetchMarkets} from './feed.js';
import {measure, matches, groups, defaults, trackSignals, DAY, HOUR, logThreshold} from './signals.js';
import {icon,esc,chainName,network,avatar,fmt,money,price,factor,pct,percent,ageText,short,dateTime,copy,scoreBadge} from './ui.js';
import {observe,plot} from './plots.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const byId = id => tokens.find(t=>t.id===id);
const saved = id => watches.some(t=>t.id===id);
const dialog = $('#dialog');
const isDesktop = location.protocol === 'capflare:';
const get = (key, fallback) => {
  try {return JSON.parse(localStorage.getItem('capflare.'+key)) ?? fallback;} catch {return fallback;}
};
function store(key, data) {
  try {localStorage.setItem('capflare.'+key,JSON.stringify(data));}
  catch { toast('Storage unavailable. Changes will last for this session.'); }
}
let toastTimeout;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(()=>el.classList.remove('show'),3100);
}

let watches = get('watches',[]), log = get('signals',[]);
let alerts = get('alerts',{enabled:false,threshold:75,onlySaved:false,events:[],unread:0});
let filters = {...defaults,...get('filters',{})};
let tokens = [], meta = {}, page = 'scanner', group='all', sort='score', desc=true, limit=30;
let lastScan = 0, nextScan = 0, loading = false, failure = '', modal='', detailID='', detailHours=6;
let currentResults = [], lastStart = 0, lastScores = null, notified = new Map();
const titles = {scanner:'Breakout scanner',watchlist:'Watchlist',signals:'Signal log'};

for (const i of $$('[data-icon]')) i.outerHTML = icon(i.dataset.icon);
if (isDesktop) $('#desktop').remove();
document.addEventListener('error',e=>{if(e.target.tagName==='IMG') e.target.remove();},true);

function showStatus() {
  const offline = failure || (lastScan && Date.now()-lastScan>120_000);
  const status = $('#status');
  status.className = 'status '+(offline?'stale':lastScan?'live':'');
  status.textContent = offline ? (lastScan?'Stale':'Offline') : lastScan?'Live':'Scanning';
  status.title = lastScan ? tokens.length+' quotes · '+(meta.sources || []).join(', ')+' · '+dateTime(lastScan)+' · '+(meta.warnings?.join(' ')||'View feed details'):'View feed details';
  status.classList.toggle('partial',!!meta.warnings?.length && !offline);
  $('#countdown').innerHTML = loading ? 'Scanning…' : 'Next scan in <b>'+Math.max(0,Math.ceil((nextScan-Date.now())/1000))+'s</b>';
  $('#refresh').classList.toggle('busy',loading);
  $('#refresh').disabled = loading || Date.now()-lastStart<10_000;
  $('#alerts').classList.toggle('unread',alerts.unread>0);
}
function processAlerts() {
  const hit = t=>t.score >= alerts.threshold && t.change.m5>0 && (alerts.onlySaved?saved(t):matches(t,filters));
  const eligible = tokens.filter(hit);
  const fresh = eligible.filter(t=>!lastScores?.has(t.id) && Date.now()-(notified.get(t.id)||0)>HOUR);
  if (lastScores && alerts.enabled && fresh.length) {
    const events = fresh.map(t=>({id:t.id,symbol:t.symbol,time:lastScan,score:t.score,cap:t.marketCap}));
    for(const t of fresh) notified.set(t.id,lastScan);
    alerts.events = [...events,...alerts.events].slice(0,50);
    alerts.unread += events.length;
    store('alerts',alerts);
    const text = fresh.map(t=>t.symbol+' ('+t.score+')').slice(0,3).join(', ')+(fresh.length>3?' + more':'');
    toast('Momentum alert · '+text);
    if ('Notification' in window && Notification.permission==='granted') {
      try {
        const n = new Notification('Capflare · Momentum alert',{body:text, icon:'./icon.svg'});
        n.onclick = ()=>{window.focus(); details(fresh[0].id); n.close();};
      } catch { /* Some mobile browsers only support in-app alerts. */ }
    }
  }
  lastScores = new Set(eligible.map(t=>t.id));
}
async function scan() {
  if (loading || Date.now()-lastStart<10_000) return;
  lastStart = Date.now();
  loading = true;
  showStatus();
  if(!tokens.length) render();
  try {
    const active = log.filter(e=>!e.final && Date.now()-e.start<=DAY+300_000);
    const keep = byId(detailID);
    const data = await fetchMarkets({watchlist:[...watches,...active,...(keep?[keep]:[])]});
    tokens = data.tokens.map(t=>measure(t,data.fetchedAt)).sort((a,b)=>b.score-a.score || b.volume.m5-a.volume.m5);
    lastScan = data.fetchedAt;
    meta = {sources:data.sources,warnings:data.warnings};
    failure = '';
    observe(tokens,lastScan);
    log = trackSignals(log,tokens,lastScan).log;
    store('signals',log);
    processAlerts();
  } catch(err) {
    failure = 'Couldn’t refresh live quotes. '+(tokens.length?'Showing the last scan from '+dateTime(lastScan)+'. ':'')+'Retrying automatically.';
    console.warn('Market refresh failed',err);
  } finally {
    loading = false;
    nextScan = lastStart+60_000;
    showStatus();
    render();
    if (modal==='details') details(detailID,true);
    if (modal==='feed') feedInfo();
  }
}

function navigate() {
  page = Object.hasOwn(titles,location.hash.slice(1))?location.hash.slice(1):'scanner';
  $('#page-title').textContent = titles[page];
  document.title = 'Capflare · '+titles[page];
  for(const link of $$('nav a')) link.dataset.nav===page?link.setAttribute('aria-current','page'):link.removeAttribute('aria-current');
  if(dialog.open) dialog.close();
  limit=30; sort='score'; desc=true; group='all';
  render();
}
function star(t) {
  return `<button data-save="${esc(t.id)}" aria-pressed="${saved(t.id)}" title="${saved(t.id)?'Remove from':'Add to'} watchlist" aria-label="Watch ${esc(t.symbol)}" class="favorite">${icon('star',17)}</button>`;
}
function identity(t,mini=false) {
  return `<div class="identity">${avatar(t)}<div class="id-text">
    <div><b dir="auto" title="${esc(t.symbol)}">${esc(t.symbol)}</b>${mini?'':copy(t)}</div>
    <small dir="auto" title="${esc(t.name || t.address)}">${esc(t.name || short(t.address))}</small>
    </div></div>`;
}
function watch(id) {
  const t = byId(id);
  if (saved(id)) {
    watches = watches.filter(w=>w.id!==id);
    toast('Removed from watchlist');
  } else if(t) {
    const {chain,address,symbol,image}=t;
    watches.push({id,chain,address,symbol,image});
    toast(symbol+' added to watchlist');
  }
  store('watches',watches);
  render();
  if (modal==='details') details(id,true);
}

function highlights(items) {
  const top = items[0];
  const gain = items.filter(t=>t.change.h1>0 && t.volume.h1>=1_000)
    .sort((a,b)=>b.change.h1-a.change.h1)[0];
  const surges = items.filter(t=>t.acceleration>1 && t.volume.m5>=500 && t.change.m5>0)
    .sort((a,b)=>b.acceleration-a.acceleration);
  const burst = surges.find(t=>t.id!==top?.id && t.id!==gain?.id) || surges[0];
  const cards = [
    ['bolt','Top signal',top,top?.score,'/ 100'],
    ['volume','Volume surge',burst,factor(burst?.acceleration),'vs. avg'],
    ['trend','Top gainer',gain,pct(gain?.change.h1),'1h']
  ];
  const container = $('#leaders');
  container.innerHTML = cards.map(([symbol,label,t,value,unit])=>{
    const head = `<span class="cardtitle">${icon(symbol,17)}${label}</span>`;
    if (!t) return `<div class="leader blank">${head}<span>No matching signal</span></div>`;
    return `<button class="leader" data-open="${esc(t.id)}">
      ${head}<span class="corner">${icon('outward',16)}</span>
      <span class="featured">${avatar(t)}<span><b dir="auto">${esc(t.symbol)}</b><small>${money(t.marketCap)} cap</small></span></span>
      <span class="metric ${String(value).length>=7?'long':''}">${value} <small>${unit}</small></span>
      <span class="spark" data-plot="${esc(t.id)}"></span>
    </button>`;
  }).join('');
  for(const el of $$('#leaders [data-plot]')) plot(el,byId(el.dataset.plot));
}

const options = [
  ['all','grid','All tokens'], ['early','bolt','Early movers'], ['volume','volume','Volume surges'], ['fresh','clock','New pairs']
];
const chainOptions = ()=>[...new Set(['solana','ethereum','base','bsc',...tokens.map(t=>t.chain), filters.chain])].filter(x=>x!=='all');
function controls(count) {
  const chains = chainOptions();
  const changed = Object.keys(defaults).filter(key=>key!=='chain' && defaults[key]!==filters[key]).length;
  $('#controls').innerHTML = `<div class="tabs">${options.map(([key,symbol,label])=>
    `<button class="tab" data-group="${key}" aria-pressed="${group===key}">${icon(symbol,16)}${label}${key==='all'?`<span class="counter">${count}</span>`:''}</button>`).join('')}</div>
    <div class="filters">
      <label class="btn chains">${filters.chain==='all'?'<span class="stack">'+['solana','ethereum','base'].map(network).join('')+'</span>All chains':network(filters.chain)+esc(chainName(filters.chain))}
        ${icon('drop',15)}
        <select id="network" aria-label="Filter by chain"><option value="all">All chains</option>${chains.map(c=>`<option value="${esc(c)}" ${c===filters.chain?'selected':''}>${esc(chainName(c))}</option>`).join('')}</select>
      </label>
      <button class="btn" data-do="filter">${icon('sliders',16)}Filters ${changed?'<span class="counter">'+changed+'</span>':''}</button>
    </div>`;
  $('#network').onchange = ev=>{filters.chain=ev.target.value;applyFilters();};
}
function applyFilters() {
  limit=30; store('filters',filters); lastScores=null; render();
  if(tokens.length) processAlerts();
}

const columns = [
  ['token','Token',t=>t.symbol.toLowerCase()],
  ['score','Score',t=>t.score],['age','Age',t=>t.age],['market','Market cap',t=>t.marketCap],
  ['m5','5m',t=>t.change.m5],['h1','1h',t=>t.change.h1],['h24','24h',t=>t.change.h24],
  ['volume','Volume 1h',t=>t.volume.h1],['liquidity','Liquidity',t=>t.liquidity],
  ['buys','Buys 5m',t=>t.buyShare]
];
function sorted(items) {
  const field = columns.find(c=>c[0]===sort)[2];
  return [...items].sort((a,b)=>{
    const v=field(a), w=field(b);
    if(v==null || w==null) return (v==null)-(w==null);
    return (desc?-1:1)*(v<w?-1:v>w?1:0);
  });
}
function marketRow(t) {
  const ratio = t.buyShare===null?'—':Math.round(t.buyShare*100)+'%';
  return `<tr tabindex="0" data-open="${esc(t.id)}">
    <td class="token"><div>${star(t)}${identity(t)}${t.jupiter?.isSus || (t.trades>=10 && !t.sells.m5) ? '<span class="warn" title="'+esc(t.flags.join(' · '))+'">'+icon('warning',14)+'</span>':''}</div></td>
    <td class="scorecol">${scoreBadge(t.score)}</td>
    <td class="age muted">${esc(ageText(t.age))}</td>
    <td class="market">${money(t.marketCap)}</td>
    <td class="m5">${percent(t.change.m5)}</td><td class="h1">${percent(t.change.h1)}</td><td class="h24">${percent(t.change.h24)}</td>
    <td class="volume">${money(t.volume.h1)}</td><td class="liquidity">${money(t.liquidity)}</td>
    <td class="buys" title="${t.buys.m5??'—'} buys · ${t.sells.m5??'—'} sells"><div class="buysplit">${ratio}
    ${t.buyShare===null?'':`<span><span style="width:${ratio}"></span></span>`}</div></td>
    <td class="open">${icon('right',15)}</td></tr>`;
}
function more(count) {
  return `<div class="more"><span>Showing ${Math.min(limit,count)} of ${count}</span>${count>limit?`<button data-do="more">Show more ${icon('drop',15)}</button>`:''}<button data-do="top">Back to top ↑</button></div>`;
}
function empty(symbol,title,desc,button='') {
  return `<div class="empty">${icon(symbol,32)}<h2>${title}</h2><p>${desc}</p>${button}</div>`;
}
function renderTable() {
  const items = sorted(currentResults);
  const result = $('#results');
  if (!items.length) {
    result.innerHTML = page==='watchlist' ? empty('star', watches.length?'Quotes unavailable':'Your watchlist is empty','Star any token in the scanner to follow it here, even after it leaves the rankings.','<a class="btn primary" href="#scanner">Open scanner</a>') :
      empty('sliders','No matches','Try another group or widen the market cap and liquidity range.','<button class="btn primary" data-do="clear">Reset filters</button>');
    return;
  }
  result.innerHTML = `<div class="tablebox"><table><thead><tr>${columns.map(([key,label])=>
    `<th class="${key==='score'?'scorecol':key}" aria-sort="${sort===key?desc?'descending':'ascending':'none'}">
    <button data-sort="${key}">${label}${sort===key?icon('down',14):icon('sort',13)}</button>${key==='score'?'<button class="hint" data-do="method" title="How scoring works" aria-label="How scoring works">'+icon('info',13)+'</button>':''}</th>`).join('')}<th class="open"></th></tr></thead>
    <tbody>${items.slice(0,limit).map(marketRow).join('')}</tbody></table>
    </div>${more(items.length)}`;
}
function renderLog() {
  $('#controls').innerHTML = '<p>First qualifying scores of '+logThreshold+'+ and price changes observed on this device over the next 24 hours. <button data-do="method">How it works</button></p>';
  $('#results').innerHTML = !log.length ? empty('history','Waiting for signals','Qualifying signals will appear here after a live scan. Keep Capflare open to measure what happens next.') :
    `<div class="tablebox ledger"><table><thead><tr><th>Token</th><th>Detected</th><th>Score</th><th>Entry cap</th><th>Last cap</th><th>Peak cap</th><th>Peak gain</th><th>Last return</th><th>24h return</th></tr></thead>
      <tbody>${log.slice(0,limit).map(e=>{
        const gain = (e.current/e.price-1)*100;
        const live = byId(e.id);
        return `<tr ${live?'data-open="'+esc(e.id)+'" tabindex="0"':''}>
          <td>${identity(e,true)}</td><td>${dateTime(e.start)}</td><td>${e.score}</td><td>${money(e.entryCap)}</td><td>${money(e.cap)}</td>
          <td>${money(e.peakCap)}${e.millionAt?'<small class="reached">$1M in '+esc(ageText(e.millionAt-e.start))+'</small>':''}</td>
          <td>${percent((e.peak/e.price-1)*100)}</td><td>${percent(gain)}<small>${esc(ageText(Date.now()-e.last))} ago</small></td>
          <td>${e.final?percent(gain):Date.now()-e.start>DAY+300_000?'Missed':'Pending'}</td></tr>`;
      }).join('')}</tbody></table></div>${more(log.length)}`;
}
function render() {
  $('#saved-count').textContent = watches.length || '';
  const results=$('#results'), leaders=$('#leaders');
  $('#notice').innerHTML = failure ? '<div class="notice">'+icon('warning',16)+esc(failure)+'</div>' : '';
  $('#controls').innerHTML='';
  leaders.innerHTML='';
  if(page==='signals') return renderLog();
  if(!tokens.length && loading) {
    if(page==='scanner') leaders.innerHTML='<div class="leader shimmer"></div>'.repeat(3);
    results.innerHTML='<div class="shimmer waiting" aria-label="Loading quotes"></div>';
    return;
  }
  if(page==='scanner') {
    const matching = tokens.filter(t=>matches(t,filters));
    if(matching.length) highlights(matching);
    controls(matching.length);
    currentResults = matching.filter(groups[group]);
  } else {
    currentResults=tokens.filter(t=>saved(t.id));
  }
  if(!tokens.length && failure) results.innerHTML=empty('radar','Waiting for live markets','Check your connection. The scanner will retry every minute.');
  else renderTable();
  if(page==='watchlist'){
    const lost=watches.filter(w=>!byId(w.id));
    if(lost.length) results.insertAdjacentHTML('beforeend','<h3>Quotes unavailable</h3>'+lost.map(w=>'<div class="lost">'+star(w)+identity(w)+'</div>').join(''));
  }
}

function show(kind, title, html, maintain=false) {
  const old = maintain ? dialog.scrollTop : 0;
  modal = kind;
  if (kind!=='details') detailID='';
  dialog.className=kind;
  dialog.innerHTML = `<div class="modalhead"><h2 id="dialog-title">${title}</h2><button data-do="close" class="square" aria-label="Close">${icon('close',20)}</button></div>${html}`;
  if(!dialog.open) dialog.showModal();
  dialog.scrollTop = old;
}

function details(id, maintain=false) {
  const t=byId(id);
  if(!t) {
    if (maintain) show('missing','Quote unavailable','<p>This token is missing from the latest scan. Check its watchlist entry or retry on the next refresh.</p>');
    else toast('Quote unavailable for this token.');
    return;
  }
  if(id!==detailID) detailHours=6;
  detailID=id;
  const pairs = [
    ['Market cap',money(t.marketCap)],['Liquidity',money(t.liquidity)],['Pool age',esc(ageText(t.age))],
    ['Volume 5m',money(t.volume.m5)],['vs. 5m average',factor(t.acceleration)],
    ['Buys / sells 5m',(t.buys.m5??'—')+' / '+(t.sells.m5??'—')]
  ];
  if(t.jupiter?.holders!=null) pairs.push(['Holders',fmt(t.jupiter.holders,0)],['Top holders', t.jupiter.topHoldersPercentage==null?'—':fmt(t.jupiter.topHoldersPercentage)+'%'],['Organic score', t.jupiter.organicScore==null?'—':fmt(t.jupiter.organicScore,0)+'/100']);
  const chart = `<div class="large" data-plot="${esc(id)}"></div>`;
  show('details',esc(t.symbol),`
    <div class="detail-top">${identity(t)}${star(t)}</div>
    <div class="sub">${esc(chainName(t.chain))} · ${esc(t.dex)} · <button data-copy="${esc(t.address)}" title="${esc(t.address)}">${short(t.address)} ${icon('copy',14)}</button></div>
    <div class="priceline"><strong>${price(t.price)}</strong><div class="periods">${[1,6].map(h=>`<button data-hours="${h}" aria-pressed="${detailHours===h}">${h}h</button>`).join('')}</div></div>
    ${chart}
    <div class="changes">${['m5','h1','h6','h24'].map((key,i)=>'<div>'+['5m','1h','6h','24h'][i]+' '+percent(t.change[key])+'</div>').join('')}</div>
    <div class="pairgrid">${pairs.map(([key,value])=>`<div><small>${key}</small><strong>${value}</strong></div>`).join('')}</div>
    <div class="split"><h3>Signal breakdown <button class="hint" data-do="method" title="How scoring works">${icon('info',15)}</button></h3>${scoreBadge(t.score)}</div>
    ${t.parts.map(([label,n,max])=>`<div class="part"><span>${label}</span><span class="bar"><i style="width:${100*n/max}%"></i></span><b>${n} / ${max}</b></div>`).join('')}
    ${t.penalty?'<div class="part negative">Risk deductions <b>−'+t.penalty+'</b></div>':''}
    <h3>Risk checks</h3>
    <div class="flags">${t.flags.map(flag=>`<span>${icon('warning',13)}${esc(flag)}</span>`).join('') || 'No flags from these limited checks.'}</div>
    <p class="fine">Quotes from ${esc(t.source)}${t.jupiter?' with holder data from Jupiter':''} · ${dateTime(lastScan)}. Trading can be manipulated. Contract safety and sellability are unverified.</p>
    <a class="btn full" target="_blank" rel="noreferrer" href="https://dexscreener.com/${esc(t.chain)}/${esc(t.pairAddress || t.address)}">View on DEX Screener ${icon('outward',16)}</a>`, maintain);
  plot(dialog.querySelector('.large'),t,detailHours);
}
function searchDialog() {
  show('searchbox','Search tokens',`<label class="query">${icon('search')}<input id="query" type="search" placeholder="Token, symbol or address" autocomplete="off" aria-label="Search all scanned tokens"></label><div id="matches"></div>`);
  const q = $('#query');
  function resultList() {
    const term=q.value.toLowerCase().trim();
    const items=tokens.filter(t=>[t.name,t.symbol,t.address,t.chain].some(s=>s.toLowerCase().includes(term)));
    $('#matches').innerHTML=`<p>${term?items.length+' matches':'Top results'} in ${tokens.length} scanned tokens</p>`+
      items.slice(0,30).map(t=>`<button class="match" data-open="${esc(t.id)}">${identity(t,true)}<span>${money(t.marketCap)}</span>${scoreBadge(t.score)}</button>`).join('')+
      (items.length?'':'<p>Try a different symbol or a shorter part of the contract address.</p>');
  }
  q.oninput=resultList;
  q.onkeydown=ev=>{if(ev.key==='Enter') $('#matches button')?.click();};
  resultList();q.focus();
}
function filterDialog() {
  show('filter','Scanner filters',`<form id="filters">
    <div class="fieldgrid">
    ${[['min','Minimum cap ($)'],['max','Maximum cap ($)'],['liquidity','Min. liquidity ($)'],['score','Min. score']].map(([key,label])=>
       `<label>${label}<input type="number" name="${key}" required min="0" max="${key==='score'?100:1e12}" value="${filters[key]}"></label>`).join('')}
    </div>
    <label>Maximum pool age<select name="age">${[[0,'Any age'],[1,'1 hour'],[6,'6 hours'],[24,'24 hours'],[72,'3 days'],[168,'7 days'],[720,'30 days']].map(([value,label])=>`<option value="${value}" ${filters.age===value?'selected':''}>${label}</option>`).join('')}</select></label>
    <label class="check"><input type="checkbox" name="positive" ${filters.positive?'checked':''}>Positive 5m change only</label>
    <p>Only tokens with a reported market cap qualify. Filters stay on this device.</p>
    <div class="actions"><button type="button" data-do="clear">Reset defaults</button><button type="submit" class="btn primary">Apply filters</button></div></form>`);
  const form=$('#filters');
  form.oninput=()=>form.elements.max.setCustomValidity('');
  form.onsubmit=ev=>{
    ev.preventDefault();
    const data=new FormData(form);
    if (+data.get('min')>+data.get('max')){
      form.elements.max.setCustomValidity('Choose a maximum at least as high as the minimum.');
      return form.reportValidity();
    }
    for (const key of ['min','max','liquidity','score','age']) filters[key]=+data.get(key);
    filters.positive=data.has('positive');dialog.close();applyFilters();
  };
}
function alertDialog() {
  alerts.unread=0;store('alerts',alerts);showStatus();
  show('alerts','Momentum alerts',`<form id="alerts-form">
    <label class="check"><input type="checkbox" name="enabled" ${alerts.enabled?'checked':''}>Enable alerts on this device</label>
    <div class="fieldgrid"><label>Minimum score<input name="threshold" type="number" min="1" max="100" value="${alerts.threshold}" required></label>
    <label>Track<select name="scope"><option value="all">Scanner filters</option><option value="watch" ${alerts.onlySaved?'selected':''}>Watchlist only</option></select></label></div>
    <p>Get alerted when a token newly qualifies with positive 5m momentum. Each token can alert once per hour while Capflare is running. System notifications require permission.</p>
    <button class="btn primary full" type="submit">Save alerts</button>
    </form><h3>Recent alerts</h3>
    ${alerts.events.slice(0,15).map(e=>`<button class="match" data-open="${esc(e.id)}" ${byId(e.id)?'':'disabled'}><b>${esc(e.symbol)}</b><span>${dateTime(e.time)}</span>${scoreBadge(e.score)}</button>`).join('')||'<p>No alerts recorded yet.</p>'}`);
  $('#alerts-form').onsubmit=async ev=>{
    ev.preventDefault();
    const data = new FormData(ev.target);
    alerts.enabled=data.has('enabled');
    alerts.threshold=+data.get('threshold');
    alerts.onlySaved=data.get('scope')==='watch';
    store('alerts',alerts);lastScores=null;if(tokens.length) processAlerts();
    dialog.close();
    if (alerts.enabled && 'Notification' in window && Notification.permission==='default') {
      try {await Notification.requestPermission();} catch {}
    }
    toast(!alerts.enabled?'Alerts disabled':('Notification' in window && Notification.permission==='granted')?'Alerts enabled':'In-app alerts enabled');
  };
}
function method() {
  show('method','How scoring works',`<p>Capflare ranks recent momentum on a 0–100 scale. A score of 80 does not mean an 80% chance of a gain. The weights are rules of thumb and have no validated prediction rate.</p>
  <h3>What earns points</h3>
  <ul><li><b>Price momentum · 30</b> — 22 points for 5m gains up to 15%, plus 8 for 1h gains up to 55%.</li>
  <li><b>Volume acceleration · 25</b> — 5m volume compared with the preceding 55 minutes in five-minute units, adjusted for young pools. At least ten prior minutes and $100 in baseline volume are required.</li>
  <li><b>Buy pressure · 15</b> — the buy share of recent trades, discounted for small samples.</li>
  <li><b>Trading activity · 15</b> — counts and dollar volume together, capped at 32 trades and $3,000 in five minutes.</li>
  <li><b>Liquidity · 15</b> — pool depth in dollars and relative to market cap.</li></ul>
  <p>Deductions apply for a drop greater than 5% in five minutes (15), liquidity below $5K or unavailable (10), or 10+ trades without a sell (25).</p>
  <h3>Scanner groups</h3>
  <p>Early movers have a cap of $100K or less with a positive 5m move. Volume surges need at least 2× baseline and $500 in 5m volume. New pairs are under a day old. Highlight cards use your filters across all groups. The volume card spotlights rising tokens with above-average volume and at least $500 traded in 5m. The top gainer requires $1K in hourly volume. Charts show up to six hours of prices.</p>
  <h3>Signal log</h3>
  <p>Capflare records the first score of 70+ with gains, buys and sells in the last five minutes, a $10K–$3M cap and $3K+ liquidity. Records show observed price changes, excluding fees and slippage. The 24h result requires a quote within five minutes after that mark. A late observation can exceed the peak recorded during the first 24h.</p>
  <p>Keep the app running to collect quotes. Your last 400 signals stay here for up to seven days. Active signals get follow-up requests even outside discovery lists. Missing quotes leave gaps.</p>
  <h3>Limits</h3>
  <p>Discovery uses selected trending, new and promoted assets. Coverage is incomplete. Small pools can be manipulated, and a liquidity figure cannot guarantee a sale. Inspect contracts independently. You can lose your entire stake.</p>
  <button class="btn full" data-do="feed">View data sources ${icon('arrow',16)}</button>`);
}
function feedInfo() {
  show('feed','Market data',`<div class="split"><b>${tokens.length} quotes</b><span>${lastScan?dateTime(lastScan):'Waiting for data'}</span></div>
    <p>${esc(failure || (loading?'Scanning for live markets…':'Live quotes refresh about once a minute. Providers may cache data.'))}</p>
    <h3>Sources this scan</h3><p>${esc(meta.sources?.join(' · ')||'None yet')}</p>
    <p class="warn">${esc(meta.warnings?.join(' '))}</p>
    <p>DEX Screener provides pool quotes. Jupiter and GeckoTerminal also supply trending tokens and backup quotes. pumpdata.fun adds Solana launches. Quotes may vary between pools. We use reported market cap, without substituting fully diluted value.</p>
    <p>Charts show up to six hours of GeckoTerminal candles plus the latest price. Some Solana charts use pumpdata.fun at the current SOL/USD rate. Where history is missing, prices come from local observations or estimates using reported changes.</p>
    <p>Watchlists, alerts and signal history live only on this device. Market requests include the token addresses being tracked.</p>`);
}
const actions = {
  close:()=>dialog.close(), method, feed:feedInfo, filter:filterDialog,
  more:()=>{limit+=30; if(page==='signals') renderLog();else renderTable();},
  top:()=>window.scrollTo({top:0,behavior:'smooth'}),
  clear:()=>{filters={...defaults};group='all';if(dialog.open)dialog.close();applyFilters();}
};
document.addEventListener('click',async ev=>{
  const target = ev.target.closest('button,[data-open]');
  if(!target) return;
  const d = target.dataset;
  if(d.copy) {
    try {
      await navigator.clipboard.writeText(d.copy);
      const before=target.innerHTML;target.innerHTML=icon('check',14);
      setTimeout(()=>target.innerHTML=before,1200);
      toast('Token address copied');
    } catch {window.prompt('Copy token address',d.copy);}
  } else if(d.save) watch(d.save);
  else if(d.open) details(d.open);
  else if(d.do) actions[d.do]();
  else if(d.hours) {detailHours=+d.hours;details(detailID,true);}
  else if(d.group) {
    group=d.group;limit=30;
    sort=group==='fresh'?'age':'score';desc=group!=='fresh';render();
  } else if(d.sort) {
    desc=d.sort===sort?!desc:!['age','token'].includes(d.sort);
    sort=d.sort;renderTable();
  }
});
dialog.addEventListener('close',()=>{modal='';detailID='';dialog.replaceChildren();});
dialog.addEventListener('click',ev=>{
  if (ev.target!==dialog) return;
  const b=dialog.getBoundingClientRect();
  if (ev.clientX<b.left||ev.clientX>b.right||ev.clientY<b.top||ev.clientY>b.bottom) dialog.close();
});
document.addEventListener('keydown',e=>{
  if (!dialog.open && e.key==='/' && !e.ctrlKey && !e.metaKey) {e.preventDefault();searchDialog();}
  if (e.key==='Enter' && e.target.matches('tr[data-open]')) details(e.target.dataset.open);
});
$('#status').onclick=feedInfo;
$('#refresh').onclick=scan;
$('#method').onclick=method;
$('#alerts').onclick=alertDialog;
$('#search').onclick=searchDialog;
window.addEventListener('hashchange',navigate);
function tick() {
  showStatus();
  if(!loading && Date.now()>=nextScan && (!document.hidden || isDesktop)) scan();
}
navigate();
scan();
setInterval(tick,1000);
document.addEventListener('visibilitychange',tick);
