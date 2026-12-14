import {matches, groups, defaults, DAY, HOUR} from './signals.js';
import {createMonitor} from './monitor.js';
import {fetchWallet} from './wallets.js';

import {renderWallets,inspectWallet} from './wallet-ui.js';
import {labHTML} from './lab.js';
import {renderPhantom,phantomTokenLink} from './phantom.js';
import {stats,priority,labelStage,alertState,eventLog,followSignals,actionable,signalScore,earlyStage} from './outcomes.js';
import {icon,esc,chainName,network,avatar,fmt,money,price,factor,pct,percent,ageText,short,dateTime,copy,scoreBadge} from './ui.js';
import {createLevels} from './levels.js';
import {setupPage,setupDetail} from './setup-ui.js';
import {createPaper} from './paper.js';
import {plot} from './plots.js';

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
const monitor=createMonitor({get,store});
let following=get('following',[]);
let alerts={enabled:false,threshold:55,onlySaved:false,mode:'all',events:[],unread:0,danger:true,...get('alerts',{})};
let fastLoading=false, nextFast=0, detailMetric='price',detailScore='early';
let setupLog=get('setup-log',[]);
const setupFilters={tab:'candidates',order:'evidence'};
let logPage='lab', logOrder='start', logDesc=true;
const logSorters={start:e=>e.start,score:e=>e.score,entry:e=>e.entryCap,peak:e=>e.peak/e.price,low:e=>e.low/e.price,latest:e=>e.current/e.price,final:e=>e.final?e.current/e.price:null};

const closeChart=()=>{detailID='';detailHours=6;detailMetric='price';};
const stageTag=t=>'<span class="stage '+esc(t.stage||'Quiet')+'">'+esc(labelStage(t.stage))+'</span>';
let filters = {...defaults,...get('filters',{})};
let tokens = [], meta = {}, page = 'scanner', group='all', sort='priority', desc=true, limit=30;
let lastScan = 0, nextScan = 0, loading = false, failure = '', modal='', detailID='', detailHours=6;
let currentResults = [], lastStart = 0, lastScores = null, notified = new Map();
const levels=createLevels({show,close:()=>dialog.close(),toast,openToken:id=>details(id),get,store});
const paper=createPaper({show,close:()=>dialog.close(),toast,refresh:()=>{if(page==='paper')render();},openToken:id=>details(id)});
const titles = {paper:'Paper trades',setups:'Early setups',wallets:'Wallet radar',scanner:'Breakout scanner',watchlist:'Watchlist',signals:'Signal log'};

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
  const rapid=$('#rapid');
  if(rapid){
    rapid.hidden=!['scanner','watchlist','paper','setups'].includes(page);
    rapid.textContent=monitor.fastFailed?'Retrying fast scan':'10s priority';
    rapid.title=monitor.lastFast?'Checked '+monitor.fastCount+' priority quotes at '+new Date(monitor.lastFast).toLocaleTimeString()+'. Providers may cache prices.':'Priority tokens are requested every 10 seconds.';
    rapid.classList.toggle('delayed',monitor.fastFailed);
  }
  $('#alerts').classList.toggle('unread',alerts.unread>0);
}
function processAlerts() {
  const now=Date.now();
  const {fresh,active}=alertState(tokens,alerts,filters,saved,lastScores,notified,now);
  lastScores=active;
  if(!fresh.length) return;
  const events=fresh.map(t=>eventLog(t,now));
  alerts.events=[...events,...alerts.events].slice(0,50);
  alerts.unread+=events.length;
  store('alerts',alerts);
  const text=fresh.slice(0,3).map(t=>t.symbol+' · '+labelStage(t.stage)).join(', ')+(fresh.length>3?' + more':'');
  toast(text);
  if('Notification' in window && Notification.permission==='granted') {
    try {
      const n=new Notification('Capflare · Market alert',{body:text,icon:'./icon.svg'});
      n.onclick=()=>{window.focus();details(fresh[0].id);n.close();};
    } catch {}
  }
  if(alerts.discord && window.capflareDiscord) {
    window.capflareDiscord.send(events).then(ok=>{if(!ok)toast('Discord delivery unavailable or rate limited.');})
      .catch(()=>toast('Discord delivery failed.'));
  }
}
function record(rows= tokens){
  const at=Date.now();
  paper.observe(tokens,at);
  levels.observe(tokens,at);
  setupLog=followSignals(setupLog,rows,at,300,'setups');
  store('setup-log',setupLog);
  log=followSignals(log,rows,at);
  store('signals',log);
  processAlerts();
}
function redraw(rapid=false) {
  if(!rapid || ['scanner','watchlist','setups','paper'].includes(page)) render(rapid);
  if(modal==='details') details(detailID,true);
  if(modal==='feed') feedInfo();
  showStatus();
}
function enrichmentDone(time) {
  if(lastScan!==time || failure || loading)return;
  tokens=monitor.rescore(tokens);
  record();
  redraw();
}
async function scan() {
  if(loading || Date.now()-lastStart<10_000)return;
  lastStart=Date.now();
  loading=true;
  showStatus();
  if(!tokens.length) render();
  try {
    const data=await monitor.scan([...paper.watchlist(),...levels.watchlist(),...watches],[...log,...setupLog],byId(detailID),following,enrichmentDone);
    tokens=data.tokens;
    lastScan=data.fetchedAt;
    meta={sources:data.sources,warnings:data.warnings};
    failure='';
    record();
  }catch(err){
    failure='Couldn’t refresh live quotes. '+(tokens.length?'Showing the last scan from '+dateTime(lastScan)+'. ':'')+'Retrying automatically.';
    console.warn('Market refresh failed',err);
  }finally{
    loading=false;
    nextScan=lastStart+60_000;
    nextFast=Math.max(Date.now()+2000,lastStart+10_000);
    redraw();
  }
}
async function fastScan(){
  const version=lastStart;
  nextFast=Date.now()+10_000;
  fastLoading=true;
  try{
    const result=await monitor.fast(tokens,[...paper.watchlist(),...levels.watchlist(),...watches],byId(detailID),filters);
    if(lastStart!==version || loading || !monitor.lastFast)return;
    tokens=result;
    record(tokens.filter(t=>t.observedAt===monitor.lastFast));
    redraw(true);
  }catch{monitor.fastFailed=true;}
  finally{fastLoading=false;}
}
function toggleFollow(address){
  if(following.includes(address))following=following.filter(a=>a!==address);
  else{
    if(following.length>=50) return toast('Remove a wallet before adding another.');
    following.push(address);
  }
  store('following',following);
  render();
  refreshWallets();
}
async function refreshWallets(){
  if(monitor.walletBusy)return;
  await monitor.pullWallets(tokens,following);
  if(!failure)tokens=monitor.rescore(tokens);
  render();
}
function walletPage(){
  renderWallets({report:monitor.wallets,following,toggle:toggleFollow,tokens,
    openToken:id=>details(id),toast,refresh:refreshWallets,lookup:fetchWallet});
  renderPhantom($('#phantom-panel'),{following,follow:toggleFollow,inspect:inspectWallet,isDesktop});
}
function navigate() {
  page = location.hash==='#phantom'?'wallets':Object.hasOwn(titles,location.hash.slice(1))?location.hash.slice(1):'scanner';
  $('#page-title').textContent = titles[page];
  document.title = 'Capflare · '+titles[page];
  for(const link of $$('nav a')) link.dataset.nav===page?link.setAttribute('aria-current','page'):link.removeAttribute('aria-current');
  if(dialog.open) dialog.close();
  limit=30; sort='priority'; desc=true; group='all';showStatus();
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
  const suitable=items.filter(t=>t.stage!=='Danger'&&t.stage!=='Extended');
  const early=suitable.filter(t=>t.eligible && t.change.m5<10 && t.change.m5>=-3)
    .sort((a,b)=>b.earlyScore-a.earlyScore)[0];
  const top=early || suitable.filter(t=>t.eligible).sort((a,b)=>b.earlyScore-a.earlyScore)[0];
  const surges=suitable.filter(t=>t.id!==top?.id && t.acceleration>1 && t.volume.m5>=500)
    .sort((a,b)=>b.acceleration-a.acceleration);
  const burst=surges[0];
  const momentum=suitable.filter(t=>t.id!==top?.id && t.id!==burst?.id && t.change.h1>0 && t.volume.h1>=1_000)
    .sort((a,b)=>b.change.h1-a.change.h1)[0];
  const cards=[
    ['bolt','Early score',top,top?.earlyScore,'/ 100'],
    ['volume','Volume surge',burst,factor(burst?.acceleration),'vs. avg'],
    ['trend','Rising now',momentum,pct(momentum?.change.h1),'1h']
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
  ['all','grid','All tokens'], ['setup','pulse','Building up'], ['early','bolt','Under $100K'], ['volume','volume','Volume'], ['fresh','clock','New pairs']
];
const chainOptions = ()=>[...new Set(['solana','ethereum','base','bsc',...tokens.map(t=>t.chain), filters.chain])].filter(x=>x!=='all');
function controls(count) {
  const chains = chainOptions();
  const changed = Object.keys(defaults).filter(key=>key!=='chain' && defaults[key]!==filters[key]).length+Number(!!filters.stage)+Number(!!filters.safer)+Number(!!filters.earlyMin);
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
  ['priority','Stage',priority],['earlyScore','Early',t=>t.earlyScore],['score','Momentum',t=>t.score],['market','Market cap',t=>t.marketCap],
  ['m5','5m',t=>t.change.m5],['h1','1h',t=>t.change.h1],
  ['volume','Volume 1h',t=>t.volume.h1],['liquidity','Liquidity',t=>t.liquidity],
  ['buys','Buys 5m',t=>t.buyShare]
];
function sorted(items) {
  const field = columns.find(c=>c[0]===sort)?.[2] || (t=>t.age);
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
    <td class="priority" title="${esc(t.reasons.join(' · '))}">${stageTag(t)}</td>
    <td class="earlyScore" title="Early activity score">${scoreBadge(t.earlyScore)}</td>
    <td class="scorecol">${t.score}</td>
    <td class="market">${money(t.marketCap)}</td>
    <td class="m5">${percent(t.change.m5)}</td><td class="h1">${percent(t.change.h1)}</td>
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
    <button data-sort="${key}">${label}${sort===key?icon('down',14):icon('sort',13)}</button>${key==='earlyScore'?'<button class="hint" data-do="method" title="How scoring works" aria-label="How scoring works">'+icon('info',13)+'</button>':''}</th>`).join('')}<th class="open"></th></tr></thead>
    <tbody>${items.slice(0,limit).map(marketRow).join('')}</tbody></table>
    </div>${more(items.length)}`;
}
function selectedLog(){
  if(logPage==='publicSetups')return monitor.report?.setups?.signals||[];
  if(logPage==='setups')return setupLog;
  return logPage==='cloud'?monitor.report?.signals||[]:log;
}
function renderLog(){
  const report=monitor.report;
  $('#controls').innerHTML='<div class="tabs results-tabs">'+[['lab','Performance'],['setups','My setups'],['publicSetups','Cloud setups'],['cloud','Cloud log'],['device','Device log']].map(([k,v])=>`<button data-log="${k}" aria-pressed="${logPage===k}" class="tab">${v}</button>`).join('')+'</div>';
  if(logPage==='lab'){
    $('#results').innerHTML=labHTML(report,log,null);return;
  }
  const cloud=logPage==='cloud'||logPage==='publicSetups';
  const setups=logPage==='setups'||logPage==='publicSetups';
  const entries=[...selectedLog()];
  const by=logSorters[logOrder];
  entries.sort((a,b)=>by(a)==null?by(b)==null?0:1:by(b)==null?-1:(logDesc?-1:1)*(by(a)-by(b)));
  const message=cloud?(report?'Last cloud scan '+dateTime(report.asOf)+(setups?'. Up to 50 recent public setups.':'. Up to 80 recent public signals.'):'Waiting for the public collector.'):'Entries recorded while this device is scanning.';
  const results=setups?(cloud?report?.setups?.stats:stats(entries)):null;
  const summary=results?`<div class="set-intro ledger-review"><div><strong>${results.count} early signals · ${results.settled} with a 24h quote</strong>
     <p>${results.mature?`Of ${results.mature} past the 24h window, ${results.hits[0]} reached 2×, ${results.halved} fell by half and ${results.missed} missed the final quote. Median 24h change · ${percent(results.median==null?null:100*results.median)}.`:'Peak gains, losses and median returns will appear after the first 24-hour window.'}</p></div>
     <a class="btn" href="#setups">Live setups</a></div>`:'';
  const intro=summary+`<div class="ledger-title"><p>${message} Changes use observed prices before trading costs.</p><button class="btn" data-do="export">${icon('download',15)} Save JSON</button></div>`;
  if(!entries.length){
    $('#results').innerHTML=intro+empty('history','Waiting for signals',setups?'The first qualifying Early setup for each token is recorded here. Developing candidates are excluded.':'Eligible accumulation, acceleration and breakout events are recorded from the first observation.');return;
  }
  const heading=(label,key)=>key?`<th><button data-order="${key}">${label}${icon(key===logOrder?'down':'sort',13)}</button></th>`:'<th>'+label+'</th>';
  $('#results').innerHTML=intro+`<div class="tablebox ledger"><table><thead><tr>
  ${[['Token'],['Detected','start'],['First stage'],['Entry cap','entry'],['Peak cap'],['15m'],['1h'],['Peak','peak'],...(setups?[['Low','low']]:[]),['Latest','latest'],['24h','final']].map(([label,key])=>heading(label,key)).join('')}
  </tr></thead><tbody>${entries.slice(0,limit).map(e=>{
    const gain=p=>p==null?'—':percent((p/e.price-1)*100);
    const token=byId(e.id);
    return `<tr data-event="${esc(e.id)}" data-start="${e.start}" tabindex="0">
    <td>${identity(token||e,true)}</td><td>${dateTime(e.start)}</td><td>${stageTag(e)}</td><td>${money(e.entryCap)}</td>
    <td>${money(e.peakCap)}${e.millionAt?'<small class="reached">$1M in '+esc(ageText(e.millionAt-e.start))+'</small>':''}</td>
    <td>${gain(e.checkpoints?.[15])}</td><td>${gain(e.checkpoints?.[60])}</td>
    <td>${gain(e.peak)}</td>${setups?'<td>'+gain(e.low)+'</td>':''}<td>${gain(e.current)}<small>${esc(ageText(Math.max(0,Date.now()-e.last)))} ago</small></td>
    <td>${e.final?gain(e.current):Date.now()-e.start>DAY+300_000?'Missed':'Pending'}</td></tr>`;
  }).join('')}</tbody></table></div>${more(entries.length)}`;
}
function exportLog(){
  const data=selectedLog();
  const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);
  a.download='capflare-'+logPage+'-'+new Date().toISOString().slice(0,10)+'.json';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10_000);
}
function eventRecord(d){
  if(byId(d.event))return details(d.event);
  const source=selectedLog();
  const e=source.find(e=>e.id===d.event&&e.start===+d.start);
  if(!e)return;
  show('history-entry',esc(e.symbol),`<p>${esc(chainName(e.chain))} · ${short(e.address)} ${copy(e)}</p>
    ${stageTag(e)}<p>Recorded ${dateTime(e.start)} at ${price(e.price)}. Last observed ${dateTime(e.last)} at ${price(e.current)}.</p>
    <p>Observed high ${price(e.peak)} · low ${price(e.low)}. No current quote is available.</p>${phantomTokenLink(e)}`);
}
function render(rapid=false) {
  $('#phantom-panel').hidden=page!=='wallets';
  if(page!=='wallets') $('#phantom-panel').replaceChildren();
  $('#early-count').textContent=tokens.filter(t=>t.setup?.stage==='Early'&&Date.now()-t.observedAt<=120_000).length||'';
  $('#saved-count').textContent = watches.length || '';
  const results=$('#results'), leaders=$('#leaders');
  $('#notice').innerHTML = failure ? '<div class="notice">'+icon('warning',16)+esc(failure)+'</div>' : '';
  if(!rapid)$('#controls').innerHTML='';
  leaders.innerHTML='';
  if(page==='paper') {results.innerHTML=paper.html(tokens);return;}
  if(page==='signals') return renderLog();
  if(page==='wallets') return walletPage();
  if(!tokens.length && loading) {
    if(page==='scanner') leaders.innerHTML='<div class="leader shimmer"></div>'.repeat(3);
    results.innerHTML='<div class="shimmer waiting" aria-label="Loading quotes"></div>';
    return;
  }
  if(page==='setups'){
    const view=setupPage({tokens,entries:setupLog,filters:setupFilters,limit,more,empty,identity,star});
    $('#controls').innerHTML=view.controls;
    results.innerHTML=view.results;
    $('#setup-order').onchange=ev=>{setupFilters.order=ev.target.value;limit=30;render();};
    return;
  }
  if(page==='scanner') {
    const matching=tokens.filter(t=>matches(t,filters));
    currentResults=matching.filter(group==='setup'?t=>earlyStage(t):group==='early'?t=>t.marketCap<=100_000:groups[group]);
    if(currentResults.length) highlights(currentResults);
    if(!rapid || !$('#network'))controls(matching.length);
    else if($('.tab .counter')) $('.tab .counter').textContent=matching.length;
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

const intervals=[[1/12,'m5','5m'],[1,'h1','1h'],[6,'h6','6h'],[24,'h24','24h']];
function panelGrid(entries){
  return '<div class="pairgrid">'+entries.map(([label,n])=>'<div><small>'+label+'</small><strong>'+n+'</strong></div>').join('')+'</div>';
}
function elapsed(ms){
  return ms==null?'':ms<60_000?' · '+Math.round(ms/1000)+'s':' · '+fmt(ms/60_000)+'m';
}
function details(id,maintain=false) {
  const t=byId(id);
  if(!t){
    if(maintain)show('missing','Quote unavailable','<p>The token is missing from the latest scan. Check the watchlist or retry after the next refresh.</p>');
    else toast('Quote unavailable for this token.');
    return;
  }
  const expanded=maintain && $('#dialog .setup-explain')?.open;
  const style=maintain && id===detailID && $('#dialog .large')?.dataset.style==='candles'?'candles':'line';
  const fit=maintain && $('#dialog .large')?.dataset.fit==='yes' && $('#dialog .large')?.dataset.range===String(detailHours) && $('#dialog .large')?.dataset.metric===detailMetric;
  if(id!==detailID){
    detailHours=1;detailMetric='price';detailScore=t.stage==='Breakout'?'momentum':'early';
  }
  detailID=id;
  const [,key,period]=intervals.find(([h])=>h===detailHours);
  const cap=detailMetric==='cap';
  const w=t.wallet, j=t.jupiter;
  const pairs=[
    ['Market cap',money(t.marketCap)],['Liquidity',money(t.liquidity)],['Pool age',esc(ageText(t.age))],
    ['Volume · '+period,money(t.volume[key])],['Buys · '+period,t.buys[key]==null?'—':fmt(t.buys[key],0)],
    ['Sells · '+period,t.sells[key]==null?'—':fmt(t.sells[key],0)]
  ];
  const flow=[['5m pace',factor(t.acceleration)],['Active traders · 5m',t.traders==null?'—':fmt(t.traders,0)],
    ['Buy share · 5m',t.buyShare==null?'—':fmt(t.buyShare*100)+'%'],
    ['Liquidity'+elapsed(t.windows.liquidity),percent(t.liquidityChange)],
    ['Holders'+elapsed(t.windows.holders),percent(t.holderChange)],
    ['Trader count'+elapsed(t.windows.traders),percent(t.traderChange)]];
  if(j?.holders!=null)flow.push(['Holders',fmt(j.holders,0)],['Top holders',j.topHoldersPercentage==null?'—':fmt(j.topHoldersPercentage)+'%'],['Organic score',j.organicScore==null?'—':fmt(j.organicScore,0)+'/100']);
  if(w)flow.push(['Winning buyers',w.winnerBuys??'—'],['Winning sellers',w.winnerSells??'—'],['Early winners',w.earlyWinners??'—'],['Bot buyers',w.botBuys??'—'],['Linked timing',w.clusterSize??'—'],['Creator sold',w.devSoldPct==null?'—':fmt(w.devSoldPct)+'%']);
  const early=detailScore==='early';
  const parts=early?t.earlyParts:t.parts, penalty=early?t.earlyPenalty:t.penalty;
  const buttons=intervals.map(([h,k,p])=>`<button data-hours="${h}" aria-pressed="${h===detailHours}">${p} ${percent(cap?null:t.change[k])}</button>`).join('');
  const metric=cap?money(t.marketCap):price(t.price);
  show('details',esc(t.symbol),`
    <div class="detail-top">${identity(t)}${star(t)}</div>
    <div class="sub">${esc(chainName(t.chain))} · ${esc(t.dex)} · <button data-copy="${esc(t.address)}" title="${esc(t.address)}">${short(t.address)} ${icon('copy',14)}</button> ${stageTag(t)}</div>
    <div class="priceline"><strong>${metric}</strong><div class="periods">
      <button data-metric="price" aria-pressed="${!cap}">Price</button><button data-metric="cap" aria-pressed="${cap}">Market cap</button>
    </div></div>
    <div class="changes selectable" aria-label="Select period by ${cap?'market cap':'price'} change">${buttons}</div>
    <div class="large" data-style="${style}" data-range="${detailHours}" data-metric="${detailMetric}" data-fit="${fit?'yes':'no'}" data-plot="${esc(id)}"></div>
    ${panelGrid(pairs)}
    <p class="chart-note">${period} ${cap?'trading totals from '+esc(t.source)+'. Changes use the nearest reported cap at each period start. ':'price changes and trading totals from '+esc(t.source)+'. '}Updated ${new Date(t.observedAt).toLocaleTimeString()}.</p>
    <div class="detail-actions"><button class="btn primary full" data-paper-order="${esc(t.id)}">Paper trade</button>${phantomTokenLink(t)}
      <a class="btn full" target="_blank" rel="noreferrer" href="https://dexscreener.com/${esc(t.chain)}/${esc(t.pairAddress || t.address)}">DEX Screener ${icon('outward',16)}</a>
    </div>
    <button class="price-watch" data-levels="${esc(t.id)}">${icon('bell',14)} Set a price alert</button>
    ${setupDetail(t,setupLog.find(e=>e.id===id))}
    <div class="split"><h3>Signal breakdown <button class="hint" data-do="method" title="How scoring works">${icon('info',15)}</button></h3>${scoreBadge(early?t.earlyScore:t.score)}</div>
    <div class="periods factor-switch"><button data-breakdown="early" aria-pressed="${early}">Early · ${t.earlyScore}</button><button data-breakdown="momentum" aria-pressed="${!early}">Momentum · ${t.score}</button></div>
    <p>${t.reasons.slice(0,3).map(esc).join(' · ')}</p>
    ${parts.map(([label,n,max])=>`<div class="part"><span>${label}</span><span class="bar"><i style="width:${100*n/max}%"></i></span><b>${n} / ${max}</b></div>`).join('')}
    ${penalty?'<div class="part negative">Deductions and score limits <b>−'+penalty+'</b></div>':''}
    <div class="split"><h3>Risk checks</h3><span class="risk-label">Severity ${t.riskScore}/100</span></div>
    <div class="flags">${t.riskFactors.map(([flag,n])=>`<span>${icon('warning',13)}${esc(flag)}${n?' · '+n:''}</span>`).join('')||'No specific warning in the available data.'}</div>
    <p class="fine">${j?'Holder data from Jupiter.':'No Jupiter holder audit available.'} Contract safety and the ability to sell are unverified. Activity may be manipulated.</p>
    <h3>Participation and liquidity</h3>${panelGrid(flow)}
    <p class="fine">Changes compare recent observations or provider windows. ${w?'Wallet data from pumpdata.fun is sampled. “Winning” refers to a historical wallet classification.':'Detailed wallet activity is unavailable for this token.'}</p>
    <h3>24h outlook</h3>
    <p>${t.forecast==null?'No validated forecast for this token. Check Signal log → Performance to see the model’s progress.':'Estimated probability of ending at 2× or more after modeled costs: '+fmt(t.forecast*100,2)+'%. Historical performance can change.'}</p>
    <div id="comparison"></div>`,maintain);
  if(expanded && $('#dialog .setup-explain'))$('#dialog .setup-explain').open=true;
  plot(dialog.querySelector('.large'),t,detailHours,detailMetric);
  const data=monitor.report?.contexts?.[t.address];
  if(t.chain==='solana' && data){
    const target=$('#comparison');
      target.innerHTML=`<h3>Similar pump.fun launches</h3><p>${fmt(data.n,0)} historical observations · ${esc(data.brief)}.</p>
        <div class="changes">${data.rates.map(r=>'<div>'+r.multiple+'× <span>'+fmt(r.rate*100,2)+'%</span></div>').join('')}</div>
        <p>Share reaching each peak market cap in 24h from the five-minute mark, before costs. These historical rates do not use the current price. Source · pumpdata.fun.</p>`;
  }
}
function searchDialog() {
  show('searchbox','Search tokens',`<label class="query">${icon('search')}<input id="query" type="search" placeholder="Token, symbol or address" autocomplete="off" aria-label="Search all scanned tokens"></label><div id="matches"></div>`);
  const q = $('#query');
  function resultList() {
    const address=q.value.trim();
    const term=address.toLowerCase();
    const solana=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
    const evm=/^0x[0-9a-fA-F]{40}$/.test(address);
    const direct=solana||evm;
    const items=tokens.filter(t=>[t.name,t.symbol,t.address,t.chain].some(s=>s.toLowerCase().includes(term)));
    const available=direct && !items.some(t=>solana?t.address===address:t.address.toLowerCase()===term);
    $('#matches').innerHTML=(available?`<div class="lookup">${solana?'':`<select aria-label="Network">${['ethereum','base','bsc','arbitrum','polygon'].map(c=>'<option value="'+c+'">'+esc(chainName(c))+'</option>').join('')}</select>`}<button class="btn primary" id="lookup">Look up ${solana?'Solana ':''}contract</button></div>`:'')+`<p>${term?items.length+' matches':'Top results'} in ${tokens.length} scanned tokens</p>`+
      items.slice(0,30).map(t=>`<button class="match" data-open="${esc(t.id)}">${identity(t,true)}<span>${money(t.marketCap)}</span>${scoreBadge(t.score)}</button>`).join('')+
      (items.length||available?'':'<p>Try a symbol or paste a full Solana or EVM contract address.</p>');
    const find=$('#lookup');
    if(find)find.onclick=async()=>{
      if(find.disabled)return;
      find.disabled=true;find.textContent='Finding pool…';
      try {
        const row=await monitor.lookup(solana?'solana':$('.lookup select').value,address);
        if(!find.isConnected||!dialog.open)return;
        tokens=[row,...tokens.filter(t=>t.id!==row.id)];
        paper.observe(tokens);levels.observe(tokens);
        details(row.id);
      } catch {
        find.disabled=false;find.textContent='Retry lookup';
        toast('No live pool found. Check the address and network.');
      }
    };
  }
  q.oninput=resultList;
  q.onkeydown=ev=>{if(ev.key==='Enter') $('#matches button')?.click();};
  resultList();q.focus();
}
function filterDialog() {
  show('filter','Scanner filters',`<form id="filters">
    <div class="fieldgrid">
    ${[['min','Minimum cap ($)'],['max','Maximum cap ($)'],['liquidity','Min. liquidity ($)'],['score','Min. momentum'],['earlyMin','Min. early score']].map(([key,label])=>
       `<label>${label}<input type="number" name="${key}" required min="0" max="${['earlyMin','score'].includes(key)?100:1e12}" value="${filters[key]||0}"></label>`).join('')}
    </div>
    <label>Signal stage<select name="stage"><option value="">All stages</option>${['Watch','Accelerating','Breakout','Extended','Danger','Quiet'].map(stage=>`<option value="${stage}" ${filters.stage===stage?'selected':''}>${labelStage(stage)}</option>`).join('')}</select></label>
    <label>Maximum pool age<select name="age">${[[0,'Any age'],[1,'1 hour'],[6,'6 hours'],[24,'24 hours'],[72,'3 days'],[168,'7 days'],[720,'30 days']].map(([value,label])=>`<option value="${value}" ${filters.age===value?'selected':''}>${label}</option>`).join('')}</select></label>
    <label class="check"><input type="checkbox" name="positive" ${filters.positive?'checked':''}>Positive 5m change only</label>
    <label class="check"><input type="checkbox" name="safer" ${filters.safer?'checked':''}>Require trading activity and risk checks</label>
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
    for (const key of ['min','max','liquidity','score','age','earlyMin']) filters[key]=+data.get(key);
    filters.stage=data.get('stage');filters.safer=data.has('safer');
    filters.positive=data.has('positive');dialog.close();applyFilters();
  };
}
function alertDialog() {
  alerts.unread=0;store('alerts',alerts);showStatus();
  show('alerts','Market alerts',`<button class="btn full" data-levels="all">Manage price alerts ${icon('bell',15)}</button><form id="alerts-form">
    <label class="check"><input type="checkbox" name="enabled" ${alerts.enabled?'checked':''}>Enable alerts on this device</label>
    <div class="fieldgrid"><label>Minimum score<input name="threshold" type="number" min="1" max="100" value="${alerts.threshold}" required></label>
    <label>Track<select name="scope"><option value="all">Scanner filters</option><option value="watch" ${alerts.onlySaved?'selected':''}>Watchlist only</option></select></label></div>
    <label>Signal type<select name="mode">${[['all','Early signals and breakouts'],['setups','Early setups only'],['early','Accumulating or accelerating'],['break','Breakouts only']].map(([key,label])=>`<option value="${key}" ${alerts.mode===key?'selected':''}>${label}</option>`).join('')}</select></label>
    <label class="check"><input name="danger" type="checkbox" ${alerts.danger?'checked':''}>Warn on danger for any saved token</label>
    <p>Early setups use their own evidence score. Accumulation uses the early score. Breakouts use momentum. After the first scan, new matches can alert once per stage per hour. Keep Capflare running.</p>
    ${isDesktop&&window.capflareDiscord?`<fieldset class="discord"><legend>Discord</legend>
    <label class="check"><input type="checkbox" name="discord" ${alerts.discord?'checked':''}>Forward alerts to a channel</label>
    <input type="password" name="webhook" placeholder="https://discord.com/api/webhooks/…" aria-label="Discord webhook URL" autocomplete="off">
    <p id="discord-note">Checking saved webhook…</p><button type="button" id="remove-hook" hidden>Forget webhook</button>
    <p>Enabling forwarding shares matching token details with that channel. Windows encrypts the webhook on this PC.</p></fieldset>`:'<p>Discord forwarding is available in the Windows app.</p>'}
    <button class="btn primary full" type="submit">Save alerts</button>
    </form><h3>Recent alerts</h3>
    ${alerts.events.slice(0,15).map(e=>`<button class="match" data-open="${esc(e.id)}" ${byId(e.id)?'':'disabled'}><b>${esc(e.symbol)}</b><span>${esc(labelStage(e.stage))} · ${dateTime(e.time)}</span>${scoreBadge(e.score)}</button>`).join('')||'<p>No alerts recorded yet.</p>'}`);
  const form=$('#alerts-form'), discord=window.capflareDiscord, note=$('#discord-note'), remove=$('#remove-hook');
  if(discord && note){
    const info=ok=>{
      note.textContent=ok?'Webhook saved. Leave the field blank to keep it.':'Paste the webhook for your Discord channel.';
      remove.hidden=!ok;
    };
    discord.configured().then(info).catch(()=>info(false));
    remove.onclick=async()=>{
      if(await discord.save('')){
        alerts.discord=false;form.elements.discord.checked=false;
        store('alerts',alerts);info(false);
      }
    };
  }
  form.onsubmit=async ev=>{
    ev.preventDefault();
    const data = new FormData(ev.target);
    if(discord&&note){
      const url=String(data.get('webhook')||'').trim();
      try{
        if(url && !await discord.save(url)){note.textContent='Invalid webhook or Windows encryption unavailable.';return;}
        if(data.has('discord')&&!await discord.configured()){note.textContent='Enter a valid Discord webhook first.';return;}
      }catch{note.textContent='Webhook could not be saved.';return;}
    }
    Object.assign(alerts,{mode:data.get('mode'),danger:data.has('danger'),discord:data.has('discord')});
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
  <h3>Early score</h3>
  <p>Volume pickup earns 25 points, buy demand 20, broader participation 15, liquidity and holder growth 15, organic and tracked wallet activity 15, and early timing 10. It can flag buying pressure while the price is flat or down slightly.</p>
  <h3>Early setups</h3><p>The Setups page independently screens $10K–$1M caps with at least $5K liquidity, two-sided trades, limited prior gains and risk below 45. Building candidates have some evidence of demand. Early requires at least 60 points, volume pace of at least 1.25×, consistent buying and growth in liquidity, traders or holders.</p>
  <p>Demand earns 25 points, pace 20, participation 20, liquidity 15 and price compression 20. Risk lowers the total. At least five prior minutes with varying quotes establish a range. Early needs price inside a range no wider than 18%, or stronger buyer and price checks when the range is unavailable. The setup log tracks 24h outcomes separately.</p>
  <h3>Momentum</h3><p>Price gains supply 30 points, volume acceleration 25, buy pressure 15, trading activity 15 and liquidity 15. The five-minute volume ratio compares with the previous 55 minutes or available pool history, with at least ten minutes and $100 of baseline volume.</p>
  <h3>Stages and risks</h3><p>Building up includes accumulation and acceleration. Breakouts require strong recent price and momentum data. Large prior moves are flagged as overextended. Danger takes priority at 60 risk points. Quiet means no stage was detected. Rankings prioritize active signals and push overextended and dangerous pairs down.</p>
  <p>Quality checks include $5K of liquidity, a 2% depth-to-cap ratio, $500 of five-minute trading, at least ten trades including two each way, and risk below 55. Scores deduct 35% of risk points, with further limits when quality checks fail. Organic and wallet data cover only selected assets. Wallet counts do not establish distinct owners.</p>
  <h3>Signal log</h3><p>The first eligible accumulation, acceleration or breakout per token starts a 24h watch. The log tracks observed peaks, drops, milestones and checkpoint changes before costs. Missing quotes stay missing. The public collector runs every three minutes. Device history stays local for up to 14 days or 600 entries.</p>
  <p>The separate learned model evaluates 24h outcomes after assumed costs of 1% on each side. See Signal log → Performance for validation checks.</p>
  <h3>Limits</h3>
  <p>Discovery uses selected trending, new and promoted assets. Coverage is incomplete. Small pools can be manipulated, and a liquidity figure cannot guarantee a sale. Inspect contracts independently. You can lose your entire stake.</p>
  <button class="btn full" data-do="feed">View data sources ${icon('arrow',16)}</button>`);
}
function feedInfo() {
  show('feed','Market data',`<div class="split"><b>${tokens.length} quotes</b><span>${lastScan?dateTime(lastScan):'Waiting for data'}</span></div>
    <p>${esc(failure || (loading?'Scanning for live markets…':'Live quotes refresh about once a minute. Providers may cache data.'))}</p>
    <p>The 10s scan checks up to 24 priority tokens, prioritizing the open token, paper positions, price alerts, saved tokens and emerging setups. ${monitor.fastCount} quotes returned on the last check. A cached quote can be unchanged.</p>
    <h3>Cloud collector</h3><p>${monitor.report?'Last scan '+dateTime(monitor.report.asOf)+' · '+fmt(monitor.report.observations,0)+' observations.':'Waiting for the collector.'} ${monitor.cloudError?'Latest request failed.':''}</p>
    <h3>Sources this scan</h3><p>${esc(meta.sources?.join(' · ')||'None yet')}</p>
    <p class="warn">${esc(meta.warnings?.join(' '))}</p>
    <p>DEX Screener provides pool quotes. Jupiter and GeckoTerminal also supply trending tokens and backup quotes. pumpdata.fun adds Solana launches. Quotes may vary between pools. We use reported market cap, without substituting fully diluted value.</p>
    <p>Charts combine one- or five-minute GeckoTerminal closes, cloud observations and local quotes. Some charts use pumpdata.fun or Meteora with a current conversion rate. Dashed sections in a detail line mark gaps. Candles require real market bars. Estimated highlights may use reported price changes.</p>
    <p>Watchlists, alert settings and followed addresses stay on this device. Providers receive the addresses you look up or follow. The cloud collector independently tracks public markets. Phantom connects only when requested.</p>`);
}
const actions = {
  setupAlerts:()=>{alertDialog();$('#alerts-form select[name="mode"]').value='setups';},
  setupHistory:()=>{logPage='setups';location.hash='#signals';},
  resetSetups:()=>{Object.assign(setupFilters,{tab:'candidates',order:'evidence',small:false,solana:false,tight:false,pace:false});limit=30;render();},
  export:exportLog,close:()=>dialog.close(), method, feed:feedInfo, filter:filterDialog,
  more:()=>{limit+=30; if(page==='signals') renderLog();else if(page==='setups')render();else renderTable();},
  top:()=>window.scrollTo({top:0,behavior:'smooth'}),
  clear:()=>{filters={...defaults};group='all';if(dialog.open)dialog.close();applyFilters();}
};
document.addEventListener('click',async ev=>{
  const target = ev.target.closest('button,[data-open],[data-event]');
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
  else if(d.do && Object.hasOwn(actions,d.do)) actions[d.do]();
  else if(d.hours) {detailHours=+d.hours;details(detailID,true);}
  else if(d.metric){detailMetric=d.metric;details(detailID,true);}
  else if(d.setupTab){setupFilters.tab=d.setupTab;limit=30;render();}
  else if(d.setupFlag){setupFilters[d.setupFlag]=!setupFilters[d.setupFlag];limit=30;render();}
  else if(d.breakdown){detailScore=d.breakdown;details(detailID,true);}
  else if(d.log){logPage=d.log;limit=30;renderLog();}
  else if(d.order){logDesc=logOrder===d.order?!logDesc:true;logOrder=d.order;renderLog();}
  else if(d.event){eventRecord(d);}
  else if(d.group) {
    group=d.group;limit=30;
    sort=group==='fresh'?'age':group==='setup'?'earlyScore':group==='volume'?'volume':'priority';desc=group!=='fresh';render();
  } else if(d.sort) {
    desc=d.sort===sort?!desc:!['age','token'].includes(d.sort);
    sort=d.sort;renderTable();
  }
});
dialog.addEventListener('close',()=>{modal='';closeChart();dialog.replaceChildren();});
dialog.addEventListener('click',ev=>{
  if (ev.target!==dialog) return;
  const b=dialog.getBoundingClientRect();
  if (ev.clientX<b.left||ev.clientX>b.right||ev.clientY<b.top||ev.clientY>b.bottom) dialog.close();
});
document.addEventListener('keydown',e=>{
  if (!dialog.open && e.key==='/' && !e.ctrlKey && !e.metaKey) {e.preventDefault();searchDialog();}
  if (e.key==='Enter' && e.target.matches('tr[data-event]')) eventRecord(e.target.dataset);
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
  if(loading|| (document.hidden&&!isDesktop))return;
  if(Date.now()>=nextScan)scan();
  else if(!failure && !fastLoading && tokens.length && Date.now()>=nextFast && nextScan-Date.now()>2500)fastScan();
}
navigate();
scan();
setInterval(tick,1000);
document.addEventListener('visibilitychange',tick);
