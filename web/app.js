import {isFreshQuote,reliableQuote,comparison} from './freshness.js';
import {scanScope,findTokens,quoteInfo,tokenRoute} from './markets.js';
import {excludedInUS} from './us-exclusions.js';
import {nameKey,matchesChoice} from './contracts.js';
import {matches, groups, scannerDefaults, SIGNAL_GRACE} from './signals.js';
import {createMonitor} from './monitor.js';
import {fetchWallet} from './wallets.js';
import {parseTokenId,solanaAddress} from './listings.js';
import {tokenTape} from './token-trades.js';
import {fetchFollowedTrades} from './followed-trades.js';
import {createMoveTracker,createTradePoll,notificationText,deliverNotification,inboxHTML} from './notifications.js';

import {renderWallets,inspectWallet} from './wallet-ui.js';
import {detectBuild,downloadOptions} from './downloads.js';
import {labHTML,checkpointView} from './lab.js';
import {renderPhantom,phantomTokenLink} from './phantom.js';
import {stats,priority,labelStage,alertState,eventLog,followSignals,actionable,signalScore,earlyStage} from './outcomes.js';
import {icon,esc,chainName,network,avatar,fmt,money,price,factor,pct,percent,ageText,short,dateTime,copy,scoreBadge} from './ui.js';
import {createLevels} from './levels.js';
import {setupPage,setupDetail,matchesSetupFilters} from './setup-ui.js';
import {plot} from './plots.js';
import {discoverPage,discoveryDetail,discoveryList} from './discover-ui.js';
import {feedHealth,ageLabel} from './health.js';
import {createSpotlight,copyViewport} from './spotlight.js';
import {rememberFocus,refreshView,revealTab} from './view.js';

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
  let el = $('#toast');
  if(dialog.open){
    el=dialog.querySelector('.dialog-toast');
    if(!el){
      el=document.createElement('div');
      el.className='dialog-toast';
      el.setAttribute('role','status');
      dialog.append(el);
    }
  }
  for(const old of $$('#toast.show,.dialog-toast.show'))old.classList.remove('show');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(()=>el.classList.remove('show'),3100);
}

let watches = get('watches',[]), log = get('signals',[]);
const monitor=createMonitor({get,store});
const spotlight=createSpotlight($('#leaders'),star);
const recents=[];
let following=get('following',[]);
const originalAlerts=get('alerts',{});
let alerts={enabled:false,threshold:55,onlySaved:false,mode:'break',events:[],unread:0,danger:true,
  trades:false,minSol:0,tradeSide:'both',moves:false,movePct:5,moveSide:'both',
  native:!!originalAlerts.enabled && globalThis.Notification?.permission==='granted',...originalAlerts};
let moves=createMoveTracker();
const tradePoll=createTradePoll(fetchFollowedTrades,events=>publish(events));
let pendingWallet='', tape={side:'all',expanded:false},lookupRequest=0;
let fastLoading=false, nextFast=0, nextChart=0, detailMetric='price',detailScore='early';
let setupLog=get('setup-log',[]);
const setupFilters={tab:'candidates',order:'evidence'};
let discoverTab='markets';
let logPage='lab', logOrder='start', logDesc=true;
const logSorters={start:e=>e.start,score:e=>e.score,entry:e=>e.entryCap,peak:e=>e.peak/e.price,low:e=>e.low/e.price,latest:e=>e.current/e.price,final:e=>e.final?e.current/e.price:null};

const closeChart=()=>{detailID='';detailHours=6;detailMetric='price';};
const stageTag=t=>'<span class="stage '+esc(t.stage||'Quiet')+'">'+esc(labelStage(t.stage))+'</span>';
let phantomOnly=get('phantomOnly',true)!==false;
const inDirectory=(t,now)=>monitor.listed(t,now)&&!excludedInUS(t.id);
const marketScope=(now=Date.now())=>scanScope(tokens,monitor.listed,phantomOnly,now,monitor.report?.phantom);
const choices=new Map(Object.entries(get('phantom-mints',{})));
const chosen=t=>!phantomOnly||matchesChoice(t,choices);
let namePeers=new Map();
let expiresAt=Infinity;
const storedFilters=get('filters',{});
// Older builds saved the $3M default on a scope or network switch too.
// Preserve a cap entered in the filter form, which always saves a stage.
if(phantomOnly && !Object.hasOwn(storedFilters,'stage') &&
    storedFilters.max===scannerDefaults(false).max)delete storedFilters.max;
let filters = {...scannerDefaults(phantomOnly),...storedFilters};
let tokens = [], meta = {}, page = 'scanner', group='all', sort='priority', desc=true, limit=30;
let lastScan = 0, nextScan = 0, loading = false, failure = '', modal='', detailID='', detailHours=6;
let currentResults = [], lastStart = 0, lastScores = null, notified = new Map();
const levels=createLevels({show,close:()=>dialog.close(),toast,openToken:openTradeToken,get,store,
  onTrigger:(rows,native)=>publish(rows.map(r=>({...r,kind:'target'})),native)});
const titles = {discover:'Discover',setups:'Early setups',wallets:'Wallet radar',scanner:'Market scanner',watchlist:'Watchlist',signals:'Signal log'};

for (const i of $$('[data-icon]')) i.outerHTML = icon(i.dataset.icon);
if (isDesktop) $('#desktop').remove();
else $('#desktop').onclick=async()=>{
  const pick=await detectBuild();
  if(!dialog.open)show('downloads','Get Capflare',downloadOptions(pick));
};
document.addEventListener('error',e=>{if(e.target.tagName==='IMG') e.target.remove();},true);

function showStatus() {
  const offline = navigator.onLine===false || failure || (lastScan && (Date.now()-lastScan>120_000 || !tokens.some(t=>isFreshQuote(t))));
  const status = $('#status');
  status.className = 'status '+(offline?'stale':lastScan?'live':'');
  status.textContent = offline ? (lastScan?'Stale':'Offline') : lastScan?'Live':'Scanning';
  status.title = lastScan ? tokens.length+' quotes at last scan · '+(meta.sources || []).join(', ')+' · '+dateTime(lastScan)+' · '+(meta.warnings?.join(' ')||'View feed details'):'View feed details';
  status.classList.toggle('partial',!!meta.warnings?.length && !offline);
  $('#countdown').innerHTML = loading ? 'Scanning…' : 'Next scan in <b>'+Math.max(0,Math.ceil((nextScan-Date.now())/1000))+'s</b>';
  $('#refresh').classList.toggle('busy',loading);
  $('#refresh').disabled = loading || Date.now()-lastStart<10_000;
  const rapid=$('#rapid');
  if(rapid){
    rapid.hidden=!['scanner','discover','watchlist','setups'].includes(page);
    const focused=focusedQuote();
    const chartOn=focused?.source==='DEX Screener'&&!!focused.pairAddress;
    rapid.textContent=monitor.fastFailed?'Retrying fast scan':chartOn?monitor.focusFailed?'Chart delayed':'5s chart':'10s priority';
    rapid.title=monitor.lastFast?'Checked '+monitor.fastCount+' priority quotes at '+new Date(monitor.lastFast).toLocaleTimeString()+'. Providers may cache prices.':'Priority tokens are requested every 10 seconds.';
    if(chartOn)rapid.title='Active DEX chart checked about every five seconds. '+rapid.title;
    rapid.classList.toggle('delayed',monitor.fastFailed||!!chartOn&&monitor.focusFailed);
  }
  for(const el of $$('[data-age]')){
    const age=Date.now()-Number(el.dataset.age);
    el.textContent=ageLabel(age);
    el.classList.toggle('warn',age>=90_000);
  }
  $('#alerts').classList.toggle('unread',alerts.unread>0);
  $('#alerts').setAttribute('aria-label',alerts.unread?'Notifications · '+alerts.unread+' unread':'Notifications');
  const check=$('#trade-status');
  if(check)check.textContent=tradePoll.status.failed?'Wallet feed delayed. Retrying automatically.':
    tradePoll.status.partial?'Delayed or partial feed. Some trades may be missing.':
    tradePoll.status.checked?'Checked '+new Date(tradePoll.status.checked).toLocaleTimeString():'';

}
function openEvent(event){
  if(event.kind==='trade')goWallet(event.wallet,parseTokenId(event.id)?.address);
  else openTradeToken(event.id);
}
function publish(events,native=alerts.native){
  if(!events.length)return;
  const id=e=>e.key??[e.kind,e.id,e.stage,e.direction,e.target,e.createdAt??e.time].join('|');
  const inbox=get('alerts',alerts);
  if(!Array.isArray(inbox.events))inbox.events=[];
  const seen=new Set(inbox.events.map(id));
  const fresh=events.filter(e=>!seen.has(id(e)));
  if(!fresh.length)return;
  alerts.events=[...fresh,...inbox.events].sort((a,b)=>b.time-a.time).slice(0,50);
  const reading=modal==='alerts' && $('#nt-events')?.hidden===false;
  alerts.unread=reading?0:Math.min(50,(Number(inbox.unread)||0)+fresh.length);
  store('alerts',alerts);
  if(modal==='alerts' && $('#nt-events')){
    $('#nt-events').innerHTML=inboxHTML(alerts.events);
    $('#nt-count').textContent=alerts.events.length;
  }
  const first=fresh[0];
  const body=notificationText(first)+(fresh.length>1?' · +'+(fresh.length-1)+' more':'');
  const kind=first.kind||'signal';
  const title=({trade:'Wallet trade',move:'Watchlist move',target:'Price target',signal:'Market signal'})[kind];
  toast(body);
  if(native)deliverNotification(title,body,kind+':'+first.id,()=>fresh.length>1?alertDialog(alerts.mode,'inbox'):openEvent(first))
    .then(ok=>{if(!ok && $('#nt-permission'))$('#nt-permission').textContent='System delivery failed. Alerts are saved in Activity.';});
  showStatus();
}
function processAlerts() {
  const now=Date.now();
  const monitored=tokens.filter(t=>reliableQuote(t,now) && (!phantomOnly || inDirectory(t,now)&&chosen(t) ||
    (saved(t.id) && (alerts.onlySaved || alerts.danger && t.stage==='Danger'))));
  const {fresh,active}=alertState(monitored,alerts,filters,saved,lastScores,notified,now);
  lastScores=active;
  if(!fresh.length) return;
  const events=fresh.map(t=>eventLog(t,now));
  publish(events);
  if(alerts.discord && window.capflareDiscord) {
    window.capflareDiscord.send(events).then(ok=>{if(!ok)toast('Discord delivery unavailable or rate limited.');})
      .catch(()=>toast('Discord delivery failed.'));
  }
}
function record(rows= tokens){
  const at=Date.now();
  levels.observe(tokens,at);
  if(alerts.moves)publish(moves(rows,watches,alerts,at));
  const reliable=rows.filter(t=>reliableQuote(t,at));
  setupLog=followSignals(setupLog,reliable,at,300,'setups');
  store('setup-log',setupLog);
  log=followSignals(log,reliable,at);
  store('signals',log);
  processAlerts();
}
function redraw(rapid=false) {
  // Quotes can expire while a provider is offline or the browser tab is hidden.
  const now=Date.now();
  expiresAt=Infinity;
  for(const t of tokens){
    const expires=(t.priceAt??t.observedAt)+120_000;
    if(expires>=now)expiresAt=Math.min(expiresAt,expires);
  }
  for(const quote of currentBenchmarks(monitor.report,now))expiresAt=Math.min(expiresAt,quote.time+600_000);
  const directoryExpiry=monitor.report?.phantom?.at+45*60_000;
  if(directoryExpiry>=now)expiresAt=Math.min(expiresAt,directoryExpiry);
  if(!rapid || ['scanner','discover','watchlist','setups'].includes(page)) render(rapid);
  if(modal==='details') details(detailID,true);
  if(modal==='contracts' && dialog.querySelector('[data-compare]'))chooseContract(dialog.querySelector('[data-compare]').dataset.compare,true);
  if(modal==='searchbox') $('#query')?.oninput?.();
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
    const target=modal==='route'?tokenRoute(location.hash):null;
    const data=await monitor.scan([...(target?[target]:[]),...levels.watchlist(),...watches],[...log,...setupLog],currentMarket(),following,enrichmentDone,tokens,()=>tokens);
    tokens=data.tokens;
    lastScan=data.fetchedAt;
    meta={sources:data.sources,warnings:data.warnings,duration:Date.now()-lastStart};
    failure='';
    record();
  }catch(err){
    failure='Couldn’t refresh live quotes. '+(lastScan?'Last scan '+dateTime(lastScan)+'. ':'')+'Retrying automatically.';
    console.warn('Market refresh failed',err);
    if(page==='wallets')refreshWallets();
  }finally{
    loading=false;
    nextScan=lastStart+60_000;
    if(!nextFast){
      nextFast=Date.now()+10_000;
      nextChart=Date.now()+5_000;
    }
    redraw();
    if(modal==='route' && dialog.open)openLinkedMarket(tokenRoute(location.hash));
  }
}
function currentMarket(){
  return byId(detailID)??parseTokenId(detailID);
}
function focusedQuote(){
  if(detailID)return byId(detailID);
  if(!dialog.open && (page==='scanner'||page==='watchlist') && $('#leaders .large'))return byId(spotlight.id);
}
async function focusScan(){
  nextChart=Date.now()+5_000;
  const current=focusedQuote();
  if(!current)return;
  fastLoading=true;
  try{
    const row=await monitor.focus(current);
    if(!row || current!==byId(current.id))return;
    tokens=tokens.map(t=>t.id===row.id?row:t);
    record([row]);
    redraw(true);
  }catch{monitor.focusFailed=true;}
  finally{fastLoading=false;showStatus();}
}
async function fastScan(){
  nextFast=Date.now()+10_000;
  nextChart=Date.now()+5_000;
  fastLoading=true;
  try{
    const before=tokens;
    const featured=page==='scanner'||page==='watchlist'?[byId(spotlight.id),...$$('#leaders [data-highlight]').map(el=>byId(el.dataset.highlight))].filter(Boolean):
      page==='discover'?$$('.discovery-open').slice(0,4).map(el=>byId(el.dataset.open)):[];
    const result=await monitor.fast(before,[...levels.watchlist(),...watches],currentMarket(),filters,phantomOnly,featured,t=>inDirectory(t)&&chosen(t));
    if(before!==tokens || monitor.fastFailed || !monitor.lastFast)return;
    tokens=result;
    if(focusedQuote()?.observedAt===monitor.lastFast)monitor.focusFailed=false;
    record(tokens.filter(t=>t.observedAt===monitor.lastFast));
    redraw(true);
  }catch{monitor.fastFailed=true;}
  finally{fastLoading=false;showStatus();}
}
function toggleFollow(address){
  if(following.includes(address))following=following.filter(a=>a!==address);
  else{
    if(following.length>=50) return toast('Remove a wallet before adding another.');
    following.push(address);
  }
  store('following',following);
  tradePoll.reset();
  render();
  refreshWallets();
}
async function refreshWallets(){
  if(monitor.walletBusy)return;
  await monitor.pullWallets(tokens,following);
  if(!failure)tokens=monitor.rescore(tokens);
  render();
}
function goWallet(address,mint=''){
  if(!solanaAddress(address))return;
  if(page==='wallets'){
    if(dialog.open)dialog.close();
    inspectWallet(address,mint);
  }else{
    pendingWallet={address,mint};
    location.hash='#wallets';
  }
}
async function openTradeToken(id){
  const market=parseTokenId(id);
  if(!market)return;
  const request=++lookupRequest;
  if(!isFreshQuote(byId(id))){
    show('trade-quote','Checking market',`<p role="status">Looking up this ${esc(chainName(market.chain))} contract…</p><code>${esc(market.address)}</code>`);
    const active=()=>request===lookupRequest && dialog.open && modal==='trade-quote';
    try{
      const quote=await monitor.lookup(market.chain,market.address);
      if(!active())return;
      if(quote.id!==id || !isFreshQuote(quote))throw Error('Unavailable');
      const existing=byId(id);
      if(!isFreshQuote(existing)||(existing.priceAt??existing.observedAt)<(quote.priceAt??quote.observedAt)){
        tokens=[quote,...tokens.filter(t=>t.id!==id)];
        expiresAt=Math.min(expiresAt,(quote.priceAt??quote.observedAt)+120_000);
        levels.observe([quote]);
      }
    }catch{
      if(!active())return;
      if(!isFreshQuote(byId(id)))return show('trade-quote','Quote unavailable',`<p>No fresh quote for this contract.</p>
        <code>${esc(market.address)}</code><div class="actions"><button class="btn" data-trade-token="${esc(id)}">Retry</button>
        <a class="btn" href="https://dexscreener.com/${market.chain}/${market.address}" target="_blank" rel="noreferrer">DEX Screener ${icon('outward',14)}</a></div>`);
    }
  }
  details(id);
}
function walletPage(){
  renderWallets({report:monitor.wallets,failed:monitor.walletFailed,loading:monitor.walletBusy,following,toggle:toggleFollow,tokens,
    openToken:openTradeToken,toast,refresh:refreshWallets,lookup:fetchWallet});
  renderPhantom($('#phantom-panel'),{following,follow:toggleFollow,inspect:inspectWallet,isDesktop});
  if(pendingWallet){
    const {address,mint}=pendingWallet;
    pendingWallet='';
    inspectWallet(address,mint);
  }
}
function navigate() {
  spotlight.reset();
  if(window.scrollY)window.scrollTo({top:0});
  page = location.hash==='#phantom'?'wallets':Object.hasOwn(titles,location.hash.slice(1))?location.hash.slice(1):'scanner';
  document.body.dataset.page=page;
  $('#page-title').textContent = titles[page];
  document.title = 'Capflare · '+titles[page];
  for(const link of $$('nav a')) link.dataset.nav===page?link.setAttribute('aria-current','page'):link.removeAttribute('aria-current');
  revealTab($('nav [aria-current]'));
  const target=tokenRoute(location.hash);
  if(dialog.open && !target)dialog.close();
  limit=30; sort='priority'; desc=true; group='all';showStatus();
  render();
  if(location.hash==='#notifications'){
    window.history.replaceState(null,'','#scanner');
    alertDialog(alerts.mode,'inbox');
  }
  if(target){
    show('route','Opening token','<p role="status">Checking the exact '+esc(chainName(target.chain))+' contract…</p>');
    if(lastStart && !loading)openLinkedMarket(target);
  }
}

async function openLinkedMarket(target){
  if(!target)return;
  const {chain,address,id}=target;
  const active=()=>dialog.open && modal==='route' && tokenRoute(location.hash)?.id===id;
  if(!isFreshQuote(byId(id))){
    try{
      const row=await monitor.lookup(chain,address);
      if(!active() || row.id!==id)return;
      if(!isFreshQuote(byId(id)) || (byId(id).priceAt??byId(id).observedAt)<(row.priceAt??row.observedAt)){
        tokens=[row,...tokens.filter(t=>t.id!==id)];
        levels.observe([row]);
      }
      expiresAt=Math.min(expiresAt,(row.priceAt??row.observedAt)+120_000);
    }catch{
      if(active())show('route','Quote unavailable',`<p>No fresh quote for this ${esc(chainName(chain))} contract.</p>
        <code>${esc(address)}</code><div class="actions"><button class="btn" data-do="retryToken">Retry</button>${phantomTokenLink(target)}</div>`);
      return;
    }
  }
  if(active()){
    focusMarket(byId(id),24);
    details(id,false,24);
  }
}
function focusMarket(t,hours){
  if(page!=='scanner'||!t||!inGroup(t,group)||!matches(t,filters)||!reliableQuote(t)||
    (phantomOnly&&(!inDirectory(t)||!chosen(t))))return false;
  spotlight.pick(t.id);
  spotlight.range(hours);
  render();
  return true;
}
function star(t) {
  return `<button data-save="${esc(t.id)}" aria-pressed="${saved(t.id)}" title="${saved(t.id)?'Remove from':'Add to'} watchlist" aria-label="Watch ${esc(t.symbol)}" class="favorite">${icon('star',17)}</button>`;
}
function identity(t,mini=false) {
  return `<div class="identity">${avatar(t)}<div class="id-text">
    <div><b dir="auto" title="${esc(t.symbol)}">${esc(t.symbol)}</b>${mini?'':copy(t)}</div>
    <small dir="auto" title="${esc(t.name || t.address)}">${esc(t.name || short(t.address))}</small>
    ${namePeers.has(t.id)?'<small class="mint-hint" dir="ltr" title="'+esc(t.address)+'">'+short(t.address)+'</small>':''}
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

function recentMarkets(){
  const root=$('#recent');
  const rows=recents.map(byId).filter(t=>reliableQuote(t)&&(!phantomOnly||inDirectory(t)&&chosen(t)));
  root.hidden=!rows.length;
  if(!rows.length){root.replaceChildren();return;}
  refreshView(root,()=>{
    root.innerHTML='<div class="eyebrow">Recently viewed</div>'+rows.map(t=>
      '<button data-open="'+esc(t.id)+'">'+avatar(t)+'<b dir="auto">'+esc(t.symbol)+'</b>'+percent(t.change.h1)+'</button>').join('')+
      '<small>1h price change</small>';
  });
}

const options = [
  ['all','grid','All tokens'], ['setup','pulse','Building up'], ['early','bolt','Under $100K'], ['volume','volume','Volume'], ['fresh','clock','New pairs']
];
const inGroup = (t,key) => key==='setup'?earlyStage(t):key==='early'?t.marketCap<=100_000:groups[key](t);
function controls(counts,visible) {
  const defaults=scannerDefaults(phantomOnly);
  const chains=[...new Set([...visible.map(t=>t.chain),filters.chain])].filter(x=>x!=='all');
  const changed = Object.keys(defaults).filter(key=>key!=='chain' && defaults[key]!==filters[key]).length+Number(!!filters.stage)+Number(!!filters.safer)+Number(!!filters.earlyMin);
  $('#controls').innerHTML = `<div class="tabs">${options.map(([key,symbol,label])=>
    `<button class="tab" data-group="${key}" aria-pressed="${group===key}">${icon(symbol,16)}${label}<span class="counter">${counts[key]}</span></button>`).join('')}</div>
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
  ['token','Token',t=>t.symbol.toLowerCase()],['price','Price (USD)',t=>t.price],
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
  const conflict=comparison(t)?.conflict;
  const flags=conflict?'Sources disagree on price':esc(t.flags.join(' · '));
  const warning=conflict || t.jupiter?.isSus || (t.trades>=10 && !t.sells.m5)
    ? `<span class="warn" role="img" aria-label="${flags}" title="${flags}">${icon('warning',14)}</span>` : '';
  return `<tr tabindex="0" data-open="${esc(t.id)}">
    <td class="token"><div>${star(t)}${identity(t)}</div>
      <small class="mobile-stage">${stageTag(t)} <b aria-label="Early score ${t.earlyScore}">${t.earlyScore}</b></small></td>
    <td class="price" title="${esc(t.source)} · ${new Date(t.priceAt??t.observedAt).toLocaleTimeString()}">${price(t.price)}<small class="short-change">5m ${percent(t.change.m5)}</small></td>
    <td class="priority" title="${esc(t.reasons.join(' · '))}">${stageTag(t)}${warning}<small class="short-score">Early ${t.earlyScore}</small></td>
    <td class="earlyScore" title="Early activity score">${scoreBadge(t.earlyScore)}</td>
    <td class="scorecol">${t.score}</td>
    <td class="market">${money(t.marketCap)}</td>
    <td class="m5">${percent(t.change.m5)}</td><td class="h1">${percent(t.change.h1)}</td>
    <td class="volume">${money(t.volume.h1)}</td><td class="liquidity">${money(t.liquidity)}</td>
    <td class="buys" title="${t.buys.m5??'—'} buys · ${t.sells.m5??'—'} sells"><div class="buysplit">${ratio}
    ${t.buyShare===null?'':`<span><span style="width:${ratio}"></span></span>`}</div></td>
    <td class="open"><button class="quick-chart" data-highlight="${esc(t.id)}" aria-label="Chart ${esc(t.symbol)} on this page" title="Show on main chart">${icon('chart',16)}</button></td></tr>`;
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
    <button data-sort="${key}" aria-label="${label}">${key==='market'?'<span class="cap-label">Market cap</span><span class="short-cap">Cap</span>':label}${sort===key?icon('down',14):icon('sort',13)}</button>${key==='earlyScore'?'<button class="hint" data-do="method" title="How scoring works" aria-label="How scoring works">'+icon('info',13)+'</button>':''}</th>`).join('')}<th class="open"></th></tr></thead>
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
  const asOf=cloud ? report?.asOf : Date.now();
  const entries=[...selectedLog()];
  const by=logSorters[logOrder];
  entries.sort((a,b)=>by(a)==null?by(b)==null?0:1:by(b)==null?-1:(logDesc?-1:1)*(by(a)-by(b)));
  const message=cloud?(report?'Last cloud scan '+dateTime(report.asOf)+(setups?'. Up to 50 recent public setups.':'. Up to 80 recent public signals.'):'Waiting for the public collector.'):'Entries recorded while this device is scanning.';
  const results=setups?(cloud?report?.setups?.stats:stats(entries)):null;
  const summary=results?`<div class="set-intro ledger-review"><div><strong>${results.count} early signals · ${results.settled} with a 24h quote</strong>
     <p>${results.mature?`Of ${results.mature} past the 24h window, ${results.hits[0]} reached 2×, ${results.halved} fell by half and ${results.missed} missed the final quote. Median 24h change · ${percent(results.median==null?null:100*results.median)}.`:'Peak gains, losses and median returns will appear after the first 24-hour window.'}</p></div>
     <a class="btn" href="#setups">Live setups</a></div>`:'';
  const intro=summary+`<div class="ledger-title"><p>${message} All markets · Observed prices before trading costs.</p><button class="btn" data-do="export">${icon('download',15)} Save JSON</button></div>`;
  if(!entries.length){
    $('#results').innerHTML=intro+empty('history','Waiting for signals',setups?'The first qualifying Early setup for each token is recorded here. Developing candidates are excluded.':'Eligible accumulation, acceleration and breakout events are recorded from the first observation.');return;
  }
  const heading=(label,key)=>key?`<th aria-sort="${key===logOrder?logDesc?'descending':'ascending':'none'}"><button data-order="${key}">${label}${icon(key===logOrder?'down':'sort',13)}</button></th>`:'<th>'+label+'</th>';
  $('#results').innerHTML=intro+`<div class="tablebox ledger"><table><thead><tr>
  ${[['Token'],['Detected','start'],['First stage'],['Entry cap','entry'],['Peak cap'],['15m'],['1h'],['6h'],['Peak','peak'],...(setups?[['Low','low']]:[]),['Latest','latest'],['24h','final']].map(([label,key])=>heading(label,key)).join('')}
  </tr></thead><tbody>${entries.slice(0,limit).map(e=>{
    const gain=p=>p==null?'—':percent((p/e.price-1)*100);
    const checkpoint=(mins,p)=>p!=null?'<td>'+gain(p)+'</td>':
      '<td class="pending">'+(asOf-e.start>mins*60_000+SIGNAL_GRACE?'Missed':'Pending')+'</td>';
    const token=byId(e.id);
    return `<tr data-event="${esc(e.id)}" data-start="${e.start}" tabindex="0">
    <td>${identity(token||e,true)}</td><td>${dateTime(e.start)}</td><td>${stageTag(e)}</td><td>${money(e.entryCap)}</td>
    <td>${money(e.peakCap)}${e.millionAt?'<small class="reached">$1M in '+esc(ageText(e.millionAt-e.start))+'</small>':''}</td>
    ${[15,60,360].map(mins=>checkpoint(mins,e.checkpoints?.[mins])).join('')}
    <td>${gain(e.peak)}</td>${setups?'<td>'+gain(e.low)+'</td>':''}<td>${gain(e.current)}<small>${esc(ageText(Math.max(0,Date.now()-e.last)))} ago</small></td>
    ${checkpoint(1440,e.final?e.current:null)}</tr>`;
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
  if(isFreshQuote(byId(d.event)))return details(d.event);
  const source=selectedLog();
  const e=source.find(e=>e.id===d.event&&e.start===+d.start);
  if(!e)return;
  show('history-entry',esc(e.symbol),`<p>${esc(chainName(e.chain))} · ${short(e.address)} ${copy(e)}</p>
    ${stageTag(e)}<p>Recorded ${dateTime(e.start)} at ${price(e.price)}. Last observed ${dateTime(e.last)} at ${price(e.current)}.</p>
    <p>Observed high ${price(e.peak)} · low ${price(e.low)}. No current quote is available.</p>${phantomTokenLink(e)}`);
}
function render(rapid=false) {
  refreshView($('main'),()=>renderPage(rapid));
}
function renderPage(rapid) {
  $('#phantom-panel').hidden=page!=='wallets';
  if(page!=='wallets') $('#phantom-panel').replaceChildren();
  const now=Date.now();
  const {fresh,visible:all,conflicts,namesakes}=marketScope(now);
  const visible=all.filter(chosen);
  namePeers=namesakes;
  const matching=page==='scanner'?visible.filter(t=>matches(t,filters)):[];
  $('#early-count').textContent=visible.filter(t=>t.setup?.stage==='Early'&&matchesSetupFilters(t,setupFilters)).length||'';
  const scope=$('#market-scope');
  scope.hidden=!['scanner','discover','setups'].includes(page);
  const count=visible.filter(t=>t.discovery?.eligible).length;
  $('#discovery-count').textContent=count||'';
  const strip=$('#discovery-strip');
  const catalog=monitor.report?.phantom;
  const unavailable=phantomOnly && (!catalog?.ids?.length || now-catalog.at>45*60_000);
  strip.hidden=page!=='scanner'||!visible.length||unavailable;
  if(!strip.hidden){
    const sustained=visible.filter(t=>t.discovery?.stage==='Sustained').length;
    const trending=discoveryList(visible,monitor.report,now).trends.length;
    strip.innerHTML=`<a href="#discover">${icon('compass',16)}<b>Discover</b>
      ${count?`<span>${sustained} sustained</span><span>${count-sustained} building</span>`:'<span>Watching for demand</span>'}
      <small>${trending} on public lists</small>${icon('arrow',15)}</a>`;
  }
  recentMarkets();
  const market=$('#benchmarks');
  const quotes=currentBenchmarks(monitor.report,now);
  market.hidden=!quotes.length;
  market.innerHTML=quotes.map(q=>`<button data-do="feed" title="Kraken · 5m close ${dateTime(q.time)} · 24h change">
    <i class="coin coin-${q.symbol}">${q.symbol==='BTC'?'₿':q.symbol==='ETH'?'♦':'≋'}</i>
    <b>${q.symbol}</b><span>${price(q.price)}</span>${percent(q.h24)}</button>`).join('')+(quotes.length?'<small>24h</small>':'');
  if(!scope.hidden){
    for(const b of $$('#market-scope [data-scope]'))b.setAttribute('aria-pressed',String((b.dataset.scope==='phantom')===phantomOnly));
    const coverage=$('#coverage');
    coverage.classList.toggle('warn',!!(lastScan&&unavailable));
    coverage.innerHTML=(!lastScan&&loading)?'Checking markets…':unavailable?'Phantom directory unavailable':
      (page==='scanner'?matching.length+' match filters · ':'')+visible.length+' fresh quotes'+
      (phantomOnly?' · '+(catalog.partial?'Partial list':'Directory')+' '+new Date(catalog.at).toLocaleTimeString():'')+
      (visible.length<all.length?' · '+(all.length-visible.length)+' hidden by mint choices':'')+
      (conflicts?' · <span class="warn">'+conflicts+' price '+(conflicts===1?'conflict':'conflicts')+' hidden</span>':'');
  }
  $('#saved-count').textContent = watches.length || '';
  $('#coverage').hidden=scope.hidden;
  const results=$('#results'), leaders=$('#leaders');
  $('#notice').innerHTML = failure ? '<div class="notice">'+icon('warning',16)+esc(failure)+'</div>' : '';
  if(!rapid)$('#controls').innerHTML='';
  if(!['scanner','watchlist'].includes(page)||unavailable&&page==='scanner')leaders.replaceChildren();
  if(page==='signals') return renderLog();
  if(page==='wallets') return walletPage();
  if(!tokens.length && loading) {
    if(page==='scanner') leaders.innerHTML='<div class="spotlight shimmer"></div><div class="highlights shimmer"></div>';
    results.innerHTML='<div class="shimmer waiting" aria-label="Loading quotes"></div>';
    return;
  }
  if(!scope.hidden && unavailable && tokens.length){
    $('#controls').replaceChildren();
    results.innerHTML=empty('clock','Waiting for the Phantom directory','Capflare will retry automatically. Choose All markets to include contracts outside Phantom Explore.',
      '<button class="btn" data-scope="all">View all markets</button>');
    return;
  }
  if(page==='discover'){
    const list=discoveryList(visible,monitor.report,now);
    const view=discoverPage({list,tab:discoverTab,report:monitor.report,limit,star,more,empty,now});
    $('#controls').innerHTML=view.controls;
    results.innerHTML=view.results;
    return;
  }
  if(page==='setups'){
    const view=setupPage({tokens:visible,entries:setupLog,filters:setupFilters,limit,more,empty,identity,star,alternatives});
    $('#controls').innerHTML=view.controls;
    results.innerHTML=view.results;
    $('#setup-order').onchange=ev=>{setupFilters.order=ev.target.value;limit=30;render();};
    return;
  }
  if(page==='scanner') {
    currentResults=matching.filter(t=>inGroup(t,group));
    const counts=Object.fromEntries(options.map(([key])=>[key,matching.filter(t=>inGroup(t,key)).length]));
    spotlight.render(currentResults);
    if(!rapid || !$('#network'))controls(counts,visible);
    else for(const tab of $$('#controls [data-group]'))tab.querySelector('.counter').textContent=counts[tab.dataset.group];
  } else {
    currentResults=fresh.filter(t=>saved(t.id));
    spotlight.render(currentResults.filter(t=>reliableQuote(t)),true);
  }
  if(!fresh.length && failure) results.innerHTML=empty('radar','Waiting for live markets','Check your connection. The scanner will retry every minute.');
  else renderTable();
  if(page==='watchlist'){
    const lost=watches.filter(w=>!isFreshQuote(byId(w.id),now));
    if(lost.length) results.insertAdjacentHTML('beforeend','<h3>Quotes unavailable</h3>'+lost.map(w=>'<div class="lost">'+star(w)+identity(w)+'</div>').join(''));
  }
}

function show(kind, title, html, maintain=false, token=null) {
  if(!dialog.open){
    // Native dialog return focus is lost when the refresh replaced its opener.
    const restore=rememberFocus($('main')) || rememberFocus($('#recent'));
    if(restore)dialog.addEventListener('close',()=>{
      if(document.activeElement===document.body)restore();
    },{once:true});
  }
  const refreshFeed=kind==='feed' && kind===modal;
  const restore=refreshFeed && rememberFocus(dialog);
  const old = maintain || refreshFeed ? dialog.scrollTop : 0;
  modal = kind;
  if (kind!=='details') detailID='';
  dialog.className=kind;
  dialog.innerHTML = `<div class="modalhead"><h2 id="dialog-title">${title}</h2>${token?`<div class="detail-top">${identity(token,true)}${star(token)}</div>`:''}<button data-do="close" class="square" aria-label="Close">${icon('close',20)}</button></div>${html}`;
  if(!dialog.open) dialog.showModal();
  else if(!maintain && !refreshFeed)dialog.querySelector('[data-do=close]').focus({preventScroll:true});
  dialog.scrollTop = old;
  if(restore)restore();
}

const intervals=[[1/12,'m5','5m'],[1,'h1','1h'],[6,'h6','6h'],[24,'h24','24h']];
function panelGrid(entries){
  return '<div class="pairgrid">'+entries.map(([label,n])=>'<div><small>'+label+'</small><strong>'+n+'</strong></div>').join('')+'</div>';
}
function elapsed(ms){
  return ms==null?'':ms<60_000?' · '+Math.round(ms/1000)+'s':' · '+fmt(ms/60_000)+'m';
}
function currentBenchmarks(report,now) {
  if(!Array.isArray(report?.benchmarks))return [];
  return report.benchmarks.filter(q=>['BTC','ETH','SOL'].includes(q?.symbol) &&
    Number.isFinite(q.price) && q.price>0 && Number.isSafeInteger(q.time) &&
    q.time<=now && now-q.time<10*60_000);
}
function outlook(t) {
  const report=monitor.report, now=Date.now();
  if(!reliableQuote(t,now))return '<p>Waiting for consistent market prices.</p>';
  const current=report && !report.failure && report.asOf<=now && now-report.asOf<10*60_000;
  const group=current && report.checkpoints?.groups?.find(g=>g.chain===t.chain && g.stage===t.stage);
  const network=report?.model?.summary?.networks?.find(r=>r.chain===t.chain);
  const valid=current && network?.ready && report.model.ready && now-report.model.trainedAt<=36*3600_000;
  const forecast=valid && Number.isFinite(t.forecast) ?
    'Estimated chance of closing at 2× or higher after 24h and modeled costs of 1% per side · '+fmt(t.forecast*100,2)+'%.' :
    '24h estimate unavailable. See Signal log → Performance for validation results.';
  return (group && actionable(t) && matches(t)?
    `<h3>Previous ${esc(chainName(t.chain))} signals · ${esc(labelStage(t.stage))}</h3>
    ${checkpointView(group.results)}
    <p class="fine">Same network and entry stage, before costs. Higher is the share above entry. Includes windows with at least 20 recorded exits and 85% coverage. These are past outcomes.</p>`:'')+
    '<h3>24h outlook</h3><p>'+forecast+'</p>';
}
// Show every matching contract before filters can leave a single, misleading
// candidate. A click on an explicit address, a watch or a log stays exact.
function alternatives(t,detail=false){
  const others=namePeers.get(t.id)?.filter(row=>row.id!==t.id)??[];
  const selected=phantomOnly&&choices.get(nameKey(t));
  if(!others.length && !(detail&&selected))return '';
  const choice=detail&&phantomOnly&&inDirectory(t)&&reliableQuote(t)?
    '<button class="mint-choice" data-prefer="'+esc(t.id)+'">'+(selected===t.id?'Show all matching contracts':'Show only this contract in scanner &amp; setups')+'</button>':'';
  return `<div class="other-mints"><span>${others.length?'Same name · different contract':'Saved contract choice'}</span>
    ${others.slice(0,2).map(row=>`<button data-exact="${esc(row.id)}" title="${esc(row.address)}">
      <code>${short(row.address)}</code> <b>${price(row.price)}</b> ${icon('right',14)}</button>`).join('')}
    ${others.length>2?'<button data-choose="'+esc(t.id)+'">Compare all</button>':''}${choice}</div>`;
}
function preferContract(id){
  const t=byId(id);
  if(!t || !phantomOnly || !inDirectory(t) || !reliableQuote(t))return;
  const key=nameKey(t);
  if(choices.get(key)===id)choices.delete(key);
  else choices.set(key,id);
  store('phantom-mints',Object.fromEntries(choices));
  lastScores=null;
  if(!choices.has(key) || !focusMarket(t,detailHours))render();
  details(id,true);
  toast(choices.has(key)?'Contract saved for Phantom Explore on this device':'Showing all matching contracts');
}
function chooseContract(id,maintain=false){
  const rows=marketScope().namesakes.get(id);
  if(!rows){
    if(maintain)show('contracts','Quotes changed','<p>One or more contracts are no longer available. Search by address to check the exact token.</p><button data-do="search" class="btn">Search tokens</button>');
    else details(id);
    return;
  }
  const restore=maintain&&rememberFocus(dialog);
  show('contracts','Choose a contract',`<p data-compare="${esc(id)}">${esc(rows[0].name)} has multiple ${esc(chainName(rows[0].chain))} contracts. Match the address in Phantom before opening a chart.</p>
    ${rows.map(t=>`<button class="contract-choice" data-exact="${esc(t.id)}">
      ${avatar(t)}<span><strong dir="auto">${esc(t.symbol)}</strong><small>${money(t.marketCap)} cap · ${esc(t.dex)}</small></span>
      <b>${price(t.price)}</b>${icon('right',16)}
      <code dir="ltr">${esc(t.address)}</code></button>`).join('')}
    <p class="fine">Prices come from market feeds. Directory order does not verify a token.</p>`,maintain);
  if(restore)restore();
}
function openResult(id){
  if(!dialog.open && ['scanner','discover','setups'].includes(page) && namePeers.has(id) &&
    !(phantomOnly && choices.get(nameKey(byId(id)))===id))chooseContract(id);
  else details(id);
}
function details(id,maintain=false,initialHours=null) {
  const scroll=maintain?dialog.scrollTop:0;
  const restore=maintain && rememberFocus(dialog);
  const t=byId(id);
  const tapeScroll=maintain?$('#dialog .tt-scroll')?.scrollTop:0;
  if(id!==detailID){
    tape={side:'all',expanded:false};
    monitor.focusFailed=false;
    detailHours=initialHours??(id===spotlight.id?spotlight.hours:1);
    detailMetric='price';detailScore=t?.stage==='Breakout'?'momentum':'early';
    if(t && tokenRoute(location.hash) && tokenRoute(location.hash).id!==id)
      window.history.replaceState(null,'','#token/'+t.chain+'/'+t.address);
  }
  if(!isFreshQuote(t)){
    detailID=id;
    show('details','Quote unavailable','<p>Waiting for a current price. This view will update when the next quote arrives.</p>',maintain,t);
    if(restore)restore();
    return;
  }
  if(!maintain){
    const pos=recents.indexOf(id);
    if(pos!==-1)recents.splice(pos,1);
    recents.unshift(id);
    if(recents.length>5)recents.pop();
    recentMarkets();
  }
  const discoveryExpanded=maintain && $('#dialog .discovery-explain')?.open;
  const expanded=maintain && $('#dialog .setup-explain')?.open;
  const style=maintain && id===detailID && $('#dialog .large')?.dataset.style==='candles'?'candles':'line';
  const previous=$('#dialog .large');
  const focused=document.activeElement;
  const oldChart=previous?.dataset;
  const expandedSources=maintain && $('#dialog .quote-more')?.open;
  detailID=id;
  const [,key,period]=intervals.find(([h])=>h===detailHours);
  const cap=detailMetric==='cap';
  const w=t.wallet, j=t.staleFlow?null:t.jupiter;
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
  const age=t.createdAt?(t.priceAt??t.observedAt)-t.createdAt:t.age;
  const buttons=intervals.map(([h,k,p])=>`<button data-hours="${h}" aria-pressed="${h===detailHours}">${p} ${percent(cap||Number.isFinite(age)&&age<h*3600_000?null:t.change[k])}</button>`).join('');
  const metric=cap?money(t.marketCap):price(t.price);
  const buys=t.buys[key],sells=t.sells[key];
  const split=Number.isFinite(buys)&&Number.isFinite(sells)&&buys+sells>0?100*buys/(buys+sells):null;
  const conflict=comparison(t)?.conflict;
  const buyBar=split==null?'':`<div class="buy-ratio"><div><span class="up">${fmt(split)}% buys</span><span class="negative">${fmt(100-split)}% sells</span></div>
    <div class="track"><i style="width:${split}%"></i></div></div>`;
  show('details',esc(t.symbol),`
    <div class="workspace-grid">
    <div class="instrument">
    <div class="sub">${esc(chainName(t.chain))} · ${esc(t.dex)} · ${esc(t.source)} <span data-age="${t.priceAt??t.observedAt}">${ageLabel(Date.now()-(t.priceAt??t.observedAt))}</span> ${stageTag(t)}</div>
    <div class="contract-line"><span>${t.chain==='solana'?'Mint':'Contract'}</span><code dir="ltr">${esc(t.address)}</code>${copy(t)}</div>
    ${alternatives(t,true)}
    <div class="priceline"><strong>${metric}</strong><div class="periods">
      <button data-metric="price" aria-pressed="${!cap}">Price</button><button data-metric="cap" aria-pressed="${cap}">Market cap</button>
    </div></div>
    ${conflict?'<p class="warn">Price sources disagree. Current quote excluded from the chart.</p>':''}
    <div class="changes selectable" aria-label="Select period by ${cap?'market cap':'price'} change">${buttons}</div>
    <div class="large" data-style="${style}" data-range="${detailHours}" data-metric="${detailMetric}" data-plot="${esc(id)}"></div>
    </div>
    <aside class="snapshot">
      <div class="split"><h3>Pool activity</h3><b>${period}</b></div>
      ${panelGrid(pairs)}${buyBar}
      <div class="detail-actions">${phantomTokenLink(t)}
        <a class="btn full" target="_blank" rel="noreferrer" href="https://dexscreener.com/${esc(t.chain)}/${esc(t.pairAddress || t.address)}">DEX Screener ${icon('outward',16)}</a>
        ${conflict?'':'<button class="btn price-watch" data-levels="'+esc(t.id)+'">'+icon('bell',15)+' Set a price alert</button>'}
      </div>
      ${quoteInfo(t,monitor.listed(t))}
    </aside>
    </div>
    <div class="analysis-body">
    <p class="chart-note">Times are local. Plotted change uses the first and last visible prices, or the first open and last completed close for candles. ${cap?'Market cap changes require an observed starting cap.':'Changes use observed prices or a provider’s rolling return.'} This chart follows the selected market. Phantom may use a different price feed or time window.</p>
    ${conflict?'':discoveryDetail(t,monitor.report)}
    ${tokenTape(t,monitor.wallets,tape,Date.now())}
    ${conflict?'':setupDetail(t,setupLog.find(e=>e.id===id))}
    <div class="analysis-columns">
    <section>
    <div class="split"><h3>Signal breakdown <button class="hint" data-do="method" title="How scoring works">${icon('info',15)}</button></h3>${scoreBadge(early?t.earlyScore:t.score)}</div>
    <div class="periods factor-switch"><button data-breakdown="early" aria-pressed="${early}">Early · ${t.earlyScore}</button><button data-breakdown="momentum" aria-pressed="${!early}">Momentum · ${t.score}</button></div>
    <p>${t.reasons.slice(0,3).map(esc).join(' · ')}</p>
    ${parts.map(([label,n,max])=>`<div class="part"><span>${label}</span><span class="bar"><i style="width:${100*n/max}%"></i></span><b>${n} / ${max}</b></div>`).join('')}
    ${penalty?'<div class="part negative">Deductions and score limits <b>−'+penalty+'</b></div>':''}
    </section><section>
    <div class="split"><h3>Risk checks</h3><span class="risk-label">Severity ${t.riskScore}/100</span></div>
    <div class="flags">${t.riskFactors.map(([flag,n])=>`<span>${icon('warning',13)}${esc(flag)}${n?' · '+n:''}</span>`).join('')||'No specific warning in the available data.'}</div>
    <p class="fine">${j?'Holder data from Jupiter.':'No Jupiter holder audit available.'} Contract safety and the ability to sell are unverified. Activity may be manipulated.</p>
    </section></div>
    <h3>Participation and liquidity</h3>${panelGrid(flow)}
    <p class="fine">Changes compare recent observations or provider windows. ${w?'Wallet data from pumpdata.fun is sampled. “Winning” refers to a historical wallet classification.':'Detailed wallet activity is unavailable for this token.'}</p>
    ${outlook(t)}
    <div id="comparison"></div></div>`,maintain,t);
  if(tapeScroll && $('#dialog .tt-scroll'))$('#dialog .tt-scroll').scrollTop=tapeScroll;
  if(discoveryExpanded && $('#dialog .discovery-explain'))$('#dialog .discovery-explain').open=true;
  if(expandedSources)$('#dialog .quote-more').open=true;
  if(expanded && $('#dialog .setup-explain'))$('#dialog .setup-explain').open=true;
  const chart=dialog.querySelector('.large');
  if(maintain && oldChart?.range===String(detailHours) && oldChart.metric===detailMetric)copyViewport(previous,chart,focused);
  if(!maintain && initialHours==null && id===spotlight.id && $('#leaders .large'))copyViewport($('#leaders .large'),chart);
  plot(chart,t,detailHours,detailMetric);
  const data=monitor.report?.contexts?.[t.address];
  if(t.chain==='solana' && data){
    const target=$('#comparison');
      target.innerHTML=`<h3>Similar pump.fun launches</h3><p>${fmt(data.n,0)} historical observations · ${esc(data.brief)}.</p>
        <div class="changes">${data.rates.map(r=>'<div>'+r.multiple+'× <span>'+fmt(r.rate*100,2)+'%</span></div>').join('')}</div>
        <p>Share reaching each peak market cap in 24h from the five-minute mark, before costs. These historical rates do not use the current price. Source · pumpdata.fun.</p>`;
  }
  if(maintain)dialog.scrollTop=scroll;
  if(restore)restore();
}
function searchDialog() {
  show('searchbox','Search tokens',`<label class="query">${icon('search')}<input id="query" type="search" placeholder="Name, mint or Phantom link" autocomplete="off" aria-label="Search by name, address or Phantom link"></label><div id="matches"></div>`);
  const q = $('#query');
  function resultList(event) {
    if(!event && $('#lookup')?.disabled)return;
    const root=$('#matches'), restore=rememberFocus(root);
    const selected=$('.lookup select')?.value;
    const input=q.value.trim();
    const {visible,order,namesakes}=marketScope();
    const {items,solana,networks,available,link}=findTokens(visible,input,order);
    const address=link?.address??input;
    const fixedChain=link?.chain??(solana?'solana':null);
    const lookup=available?`<div class="lookup">${fixedChain?'':`<select id="lookup-network" aria-label="Network">${networks.map(c=>'<option value="'+c+'" '+(selected===c?'selected':'')+'>'+esc(chainName(c))+'</option>').join('')}</select>`}
      <button class="btn" id="lookup">Look up ${fixedChain?esc(chainName(fixedChain))+' ':''}contract</button></div>
      <p id="lookup-note" role="status">Direct lookup can include markets outside Phantom Explore.</p>`:'';
    const duplicate=input && !link && items.length>1 && items.slice(0,30).some(t=>namesakes.has(t.id));
    root.innerHTML=`<p>${items.length>30?'Showing 30 of ':''}${items.length} ${items.length===1?'match':'matches'} · ${phantomOnly?'Phantom Explore · US':'All markets'} · All sizes</p>`+
      (duplicate?'<p class="same-name">Some results share a name. Check the mint or paste a Phantom token link.</p>':'')+
      items.slice(0,30).map(t=>`<button class="match" data-exact="${esc(t.id)}" title="${esc(t.address)}">${identity(t,true)}
        <span class="match-quote">${price(t.price)}<small>${esc(chainName(t.chain))} · ${money(t.marketCap)} cap</small></span>
        ${namesakes.has(t.id)||link?'<code dir="ltr">'+esc(t.address)+'</code>':'<small class="match-id">'+short(t.address)+'</small>'}</button>`).join('')+
      lookup+(items.length||available?'':'<p>Try a symbol, a full token contract or a phantom.com token link.</p>');
    restore?.();
    const find=$('#lookup');
    if(find)find.onclick=async()=>{
      if(find.disabled)return;
      const chain=fixedChain||$('#lookup-network').value;
      const id=chain+':'+(solana?address:address.toLowerCase());
      if(isFreshQuote(byId(id)))return details(id,false,24);
      find.disabled=true;find.textContent='Finding pool…';
      if(!fixedChain)$('#lookup-network').disabled=true;
      try {
        const row=await monitor.lookup(chain,address);
        if(!find.isConnected||!dialog.open)return;
        tokens=[row,...tokens.filter(t=>t.id!==row.id)];
        levels.observe([row]);
        details(row.id,false,24);
        expiresAt=Math.min(expiresAt,(row.priceAt??row.observedAt)+120_000);
      } catch {
        if(!find.isConnected)return;
        find.disabled=false;find.textContent='Retry lookup';
        if(!fixedChain)$('#lookup-network').disabled=false;
        $('#lookup-note').textContent='No fresh quote found. Check the address and network.';
      }
    };
  }
  q.oninput=resultList;
  q.onkeydown=ev=>{
    if(ev.key!=='Enter' || ev.isComposing)return;
    const results=$$('#matches .match');
    if(results.length>1 || $('#lookup-network'))(results[0]||$('#lookup-network')).focus();
    else (results[0]||$('#lookup'))?.click();
  };
  resultList();q.focus();
}
function filterDialog() {
  show('filter','Scanner filters',`<form id="filters">
    <div class="fieldgrid">
    ${[['min','Minimum cap ($)'],['max','Maximum cap ($)'],['liquidity','Min. liquidity ($)'],['score','Min. momentum'],['earlyMin','Min. early score']].map(([key,label])=>
       `<label>${label}<input type="number" name="${key}" ${key==='max'?'placeholder="No limit"':'required'} min="0" max="${['earlyMin','score'].includes(key)?100:1e12}" value="${filters[key]??(key==='max'?'':0)}"></label>`).join('')}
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
    if (data.get('max')!=='' && +data.get('min')>+data.get('max')){
      form.elements.max.setCustomValidity('Choose a maximum at least as high as the minimum.');
      return form.reportValidity();
    }
    for (const key of ['min','max','liquidity','score','age','earlyMin']) filters[key]=+data.get(key);
    if(data.get('max')==='')filters.max=null;
    filters.stage=data.get('stage');filters.safer=data.has('safer');
    filters.positive=data.has('positive');dialog.close();applyFilters();
  };
}
function alertDialog(mode=alerts.mode,tab=alerts.unread?'inbox':'settings') {
  const checked=flag=>flag?' checked':'';
  const choice=(items,selected)=>items.map(([value,title])=>`<option value="${value}" ${value===selected?'selected':''}>${title}</option>`).join('');
  const modes=[['break','Breakouts only'],['all','Early signals and breakouts'],['discovery','Discovery · sustained demand'],['setups','Early setups only'],['early','Accumulating or accelerating']];
  const permission=globalThis.Notification?.permission;
  const ready=permission==='granted';
  const delivery=ready?'Permission granted':permission==='default'?'Permission needed':permission==='denied'?'Blocked in system or site settings':'Unavailable in this browser';
  show('alerts','Notifications',`
    <div class="nt-tabs"><button type="button" id="nt-settings">Settings</button>
    <button type="button" id="nt-history">Activity <span id="nt-count">${alerts.events.length}</span></button></div>
    <form id="alerts-form">
    <div class="nt-delivery"><div><b>${icon('bell',16)} System notifications</b>
    <small id="nt-permission" role="status">${delivery}</small></div><button type="button" class="btn" id="nt-test" ${!permission||permission==='denied'?'disabled':''}>Send test</button></div>
    <label class="check"><input type="checkbox" name="native"${checked(alerts.native && ready)}>Show wallet, watchlist and signal notifications outside Capflare</label>
    <p class="fine">${isDesktop?'Leave Capflare running. Alerts work when minimized.':'Keep this tab open. Browsers may pause background checks.'} Activity stays on this device. Missed scans can miss alerts.</p>
    <fieldset id="nt-wallet"><legend>${icon('wallet',16)} Wallet trades</legend>
    <label class="check"><input type="checkbox" name="trades"${checked(alerts.trades)}>Alert on trades from followed wallets (${following.length})</label>
    <div class="fieldgrid"><label>Side<select name="tradeSide">${choice([['both','Buys and sells'],['buy','Buys only'],['sell','Sells only']],alerts.tradeSide)}</select></label>
    <label>Minimum SOL<input name="minSol" type="number" min="0" step="any" value="${esc(alerts.minSol)}" required></label></div>
    <p>${following.length?'':'Follow a Solana address in Wallets to start. '}Checks pumpdata.fun about every 20s. Only reported Pump.fun and PumpSwap trades are covered.</p>
    <small id="trade-status"></small></fieldset>
    <fieldset><legend>${icon('star',16)} Watchlist moves</legend>
    <label class="check"><input type="checkbox" name="moves"${checked(alerts.moves)}>Alert on a five-minute move (${watches.length} saved)</label>
    <div class="fieldgrid"><label>Direction<select name="moveSide">${choice([['both','Either direction'],['up','Gains only'],['down','Losses only']],alerts.moveSide)}</select></label>
    <label>Minimum change (%)<input name="movePct" type="number" min="0.01" step="any" value="${esc(alerts.movePct)}" required></label></div>
    <p>Requires about five minutes of prices from one pool. Each direction can alert once every 15 minutes per token.</p></fieldset>
    <fieldset><legend>${icon('trend',16)} Price targets</legend>
    <label class="check"><input name="priceNative" type="checkbox"${checked(levels.native()&&ready)}>Send system notifications for price targets</label>
    <button type="button" class="btn full" data-levels="all">Manage one-time targets · ${levels.count()} active ${icon('right',15)}</button>
    <p>Targets work independently. Save any pending settings before opening the target manager.</p></fieldset>
    <fieldset><legend>${icon('pulse',16)} Market signals</legend>
    <label class="check"><input type="checkbox" name="enabled"${checked(alerts.enabled)}>Alert when a signal appears</label>
    <label>Signal type<select name="mode">${choice(modes,mode)}</select></label>
    <div class="fieldgrid"><label>Minimum score<input name="threshold" type="number" min="1" max="100" value="${esc(alerts.threshold)}" required></label>
    <label>Track<select name="scope">${choice([['all','Scanner filters'],['watch','Watchlist only']],alerts.onlySaved?'watch':'all')}</select></label></div>
    <label class="check"><input name="danger" type="checkbox"${checked(alerts.danger)}>Include danger warnings for all saved tokens</label>
    <p>After the first scan, new matches can alert once per stage per hour. Breakouts use momentum. Discovery and early setups each use their own score.</p></fieldset>
    ${isDesktop&&window.capflareDiscord?`<fieldset class="discord"><legend>Discord</legend>
    <label class="check"><input type="checkbox" name="discord" ${alerts.discord?'checked':''}>Forward market signals to a channel</label>
    <input type="password" name="webhook" placeholder="https://discord.com/api/webhooks/…" aria-label="Discord webhook URL" autocomplete="off">
    <p id="discord-note">Checking saved webhook…</p><button type="button" id="remove-hook" hidden>Forget webhook</button>
    <p>Forwarding shares matching token details with that channel. Capflare encrypts the webhook on this device.</p></fieldset>`:''}
    <div class="nt-save"><button class="btn primary full" type="submit">Save alerts</button></div>
    </form><div id="nt-events">${inboxHTML(alerts.events)}</div>`);
  const select=inbox=>{
    $('#alerts-form').hidden=inbox;
    $('#nt-events').hidden=!inbox;
    $('#nt-settings').setAttribute('aria-pressed',String(!inbox));
    $('#nt-history').setAttribute('aria-pressed',String(inbox));
    if(inbox){alerts.unread=0;store('alerts',alerts);}
    showStatus();
  };
  $('#nt-settings').onclick=()=>select(false);
  $('#nt-history').onclick=()=>select(true);
  select(tab==='inbox');
  if(tab==='wallet')$('#nt-wallet input')?.focus();
  const request=async()=>{
    if(globalThis.Notification?.permission==='default'){
      try{await Notification.requestPermission();}catch{}
    }
    return globalThis.Notification?.permission==='granted';
  };
  const notice=$('#nt-permission');
  $('#nt-test').onclick=async()=>{
    const ok=await request() && await deliverNotification('Test','Capflare test notification','test',()=>alertDialog());
    notice.textContent=ok?'Test sent. Check your system notifications.':'System notifications unavailable. Activity still works.';
  };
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
    const wantsSystem=data.has('native')||data.has('priceNative');
    const granted=wantsSystem && await request();
    if(!form.isConnected)return;
    if(discord&&note){
      const url=String(data.get('webhook')||'').trim();
      try{
        if(url && !await discord.save(url)){note.textContent='Invalid webhook or secure storage unavailable.';return;}
        if(data.has('discord')&&!await discord.configured()){note.textContent='Enter a valid Discord webhook first.';return;}
      }catch{note.textContent='Webhook could not be saved.';return;}
    }
    if(!form.isConnected)return;
    const rules={trades:data.has('trades'),tradeSide:data.get('tradeSide'),minSol:Number(data.get('minSol')),
      moves:data.has('moves'),moveSide:data.get('moveSide'),movePct:Number(data.get('movePct'))};
    if(['trades','tradeSide','minSol'].some(k=>alerts[k]!==rules[k]))tradePoll.reset();
    if(['moves','moveSide','movePct'].some(k=>alerts[k]!==rules[k]))moves=createMoveTracker();
    Object.assign(alerts,rules,{mode:data.get('mode'),danger:data.has('danger'),discord:data.has('discord'),native:granted&&data.has('native')});
    levels.setNative(granted&&data.has('priceNative'));
    alerts.enabled=data.has('enabled');
    alerts.threshold=+data.get('threshold');
    alerts.onlySaved=data.get('scope')==='watch';
    store('alerts',alerts);lastScores=null;if(tokens.length) processAlerts();
    dialog.close();
    toast(wantsSystem&&!granted?'System notifications unavailable. In-app alerts saved.':'Notification settings saved');
  };
}
function method() {
  show('method','How scoring works',`<p>Capflare ranks recent momentum on a 0–100 scale. A score of 80 does not mean an 80% chance of a gain. The weights are rules of thumb and have no validated prediction rate.</p>
  <h3>Discovery</h3>
  <p>Building requires repeated buying at least two minutes apart and accelerating volume. Sustained adds a separate five-minute buying window, participation checks and growth in traders, holders or liquidity. Both require a consistent pool and source. Watching means the evidence is incomplete.</p>
  <p>Buying, volume, participation and repeated demand each earn up to 20 points, pool depth 14 and public trading trends 6. Risk and paid promotions reduce the score. Watching is capped at 39 and Building at 59. Trend rankings alone cannot qualify a token. CoinGecko search activity appears separately.</p>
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
  const now=Date.now();
  const {fresh,visible,restricted}=marketScope(now);
  const conflicts=fresh.filter(t=>(!phantomOnly||inDirectory(t,now)) && comparison(t,now)?.conflict);
  show('feed','Market data',`<div class="split"><b>${visible.length} fresh quotes · ${phantomOnly?'Phantom Explore':'All markets'}</b><span>${lastScan?dateTime(lastScan):'Waiting for data'}</span></div>
    <p>${esc(failure || (loading?'Scanning for live markets…':'Live quotes refresh about once a minute. Providers may cache data.'))}</p>
    ${feedHealth(meta,monitor,now,failure)}
    <h3>Phantom Explore · United States</h3>
    <p>${monitor.report?.phantom?'Directory checked '+dateTime(monitor.report.phantom.at)+'. ':''}Capflare matches the network and contract in a sample of public listings. Search covers all sizes and shows separate contracts in directory order. Prices come from independent USD feeds.</p>
    <p>The US filter excludes known Solana xStocks and Ondo equities${phantomOnly?' ('+restricted+' hidden this scan)':''}. A public listing cannot confirm what your wallet shows, token verification or swap availability. <a target="_blank" rel="noreferrer" href="https://help.phantom.com/articles/feature-availability-by-region-36291719105299">Phantom’s regional rules ↗</a></p>
    ${choices.size?'<p>Saved contract choices apply to the Phantom scanner, setups and their alerts. Search and your watchlist still show other matches.</p><button class="btn" data-do="clearMints">Clear saved contract choices ('+choices.size+')</button>':''}
    <p>Where a second recent price is available, a difference of 10% or more excludes a quote from rankings and alerts. Pool times show when data was sampled. The last trade can be older.</p>
    ${conflicts.length?'<h3>Price disagreements</h3>'+conflicts.slice(0,10).map(t=>{
      const ref=comparison(t,now);
      return `<button class="match" data-open="${esc(t.id)}">${identity(t,true)}<span class="match-quote">${price(t.price)}<small>${pct(ref.gap)} vs. ${esc(ref.source)}</small></span></button>`;
    }).join(''):''}
    <p>The active DEX Screener chart gets an extra quote check between priority scans, about every five seconds. The 10s scan checks up to 24 priority tokens, prioritizing the open token, highlights, price alerts, saved tokens and emerging setups. ${monitor.fastCount} quotes returned on the last check. A cached quote can be unchanged.</p>
    <h3>Cloud collector</h3><p>${monitor.report?'Last scan '+dateTime(monitor.report.asOf)+' · '+fmt(monitor.report.observations,0)+' observations.':'Waiting for the collector.'} ${monitor.cloudError?'Latest request failed.':''}</p>
    ${currentBenchmarks(monitor.report,now).length?'<h3>Kraken · 5m closes</h3>'+currentBenchmarks(monitor.report,now).map(q=>
      `<p>${esc(q.symbol)} ${price(q.price)} · 1h ${percent(q.h1)} · 24h ${percent(q.h24)} · ${dateTime(q.time)}</p>`).join(''):''}
    <h3>Sources this scan</h3><p>${esc(meta.sources?.join(' · ')||'None yet')}</p>
    <p class="warn">${esc(meta.warnings?.join(' '))}</p>
    <p>DEX Screener provides pool quotes. Jupiter and GeckoTerminal also supply trending tokens and backup quotes. pumpdata.fun adds Solana launches. Quotes may vary between pools. We use reported market cap, without substituting fully diluted value.</p>
    <p>Charts use pool closes, cloud samples and local quotes. A dashed segment connects known prices across a gap. Hover to see the nearest recorded value and its time. ≈ USD uses historical Kraken SOL/USD closes when available, or the latest conversion rate. The source label identifies the method. Candles require completed market bars. The plot fits the available history. The change next to each period uses the provider’s rolling window when available. The line color tracks the visible series. The last close can differ from the current pool quote.</p>
    <p>Watchlists, alert settings and followed addresses stay on this device. Providers receive the addresses you look up or follow. The cloud collector independently tracks public markets. Phantom connects only when requested.</p>`);
}
const actions = {
  clearMints:()=>{choices.clear();store('phantom-mints',{});lastScores=null;render();feedInfo();},
  search:searchDialog,
  retryToken:()=>openLinkedMarket(tokenRoute(location.hash)),
  fold:()=>{spotlight.toggle();render();},
  discoveryAlerts:()=>alertDialog('discovery'),
  setupAlerts:()=>alertDialog('setups'),
  walletAlerts:()=>alertDialog(alerts.mode,'wallet'),
  expandTape:()=>{tape.expanded=!tape.expanded;details(detailID,true);},
  setupHistory:()=>{logPage='setups';location.hash='#signals';},
  resetSetups:()=>{Object.assign(setupFilters,{tab:'candidates',order:'evidence',small:false,solana:false,tight:false,pace:false});limit=30;render();},
  export:exportLog,close:()=>dialog.close(), method, feed:feedInfo, filter:filterDialog,
  more:()=>{limit+=30;render();},
  top:()=>window.scrollTo({top:0,behavior:'smooth'}),
  clear:()=>{filters=scannerDefaults(phantomOnly);group='all';sort='priority';desc=true;if(dialog.open)dialog.close();applyFilters();}
};
document.addEventListener('click',async ev=>{
  const target = ev.target.closest('button,[data-open],[data-event]');
  if(!target) return;
  const d = target.dataset;
  if(d.period){
    spotlight.range(+d.period);
    render();
  } else if(d.highlight){
    spotlight.pick(d.highlight);
    render();
    if(target.classList.contains('quick-chart') || window.innerWidth<760)$('#leaders').scrollIntoView?.({block:'start'});
  } else if(d.scope){
    const useDefault=filters.max===scannerDefaults(phantomOnly).max;
    phantomOnly=d.scope==='phantom';
    if(useDefault)filters.max=scannerDefaults(phantomOnly).max;
    store('phantomOnly',phantomOnly);
    if(phantomOnly && !tokens.some(t=>t.chain===filters.chain&&inDirectory(t)))filters.chain='all';
    applyFilters();
  } else if(d.copy) {
    try {
      await navigator.clipboard.writeText(d.copy);
      const before=target.innerHTML;target.innerHTML=icon('check',14);
      setTimeout(()=>target.innerHTML=before,1200);
      toast('Token address copied');
    } catch {window.prompt('Copy token address',d.copy);}
  } else if(d.save) watch(d.save);
  else if(d.exact){focusMarket(byId(d.exact),24);details(d.exact,false,24);}
  else if(d.prefer)preferContract(d.prefer);
  else if(d.choose)chooseContract(d.choose);
  else if(d.tradeSide){tape.side=d.tradeSide;tape.expanded=false;details(detailID,true);}
  else if(d.inspectWallet)goWallet(d.inspectWallet,d.mint||parseTokenId(detailID)?.address);
  else if(d.tradeToken)openTradeToken(d.tradeToken);
  else if(d.open) openResult(d.open);
  else if(d.do && Object.hasOwn(actions,d.do)) actions[d.do]();
  else if(d.hours) {detailHours=+d.hours;details(detailID,true);}
  else if(d.metric){detailMetric=d.metric;details(detailID,true);}
  else if(d.discover){discoverTab=d.discover;limit=30;render();}
  else if(d.setupTab){setupFilters.tab=d.setupTab;limit=30;render();}
  else if(d.setupFlag){setupFilters[d.setupFlag]=!setupFilters[d.setupFlag];limit=30;render();}
  else if(d.breakdown){detailScore=d.breakdown;details(detailID,true);}
  else if(d.log){logPage=d.log;limit=30;render();}
  else if(d.order){logDesc=logOrder===d.order?!logDesc:true;logOrder=d.order;render();}
  else if(d.event){eventRecord(d);}
  else if(d.group) {
    group=d.group;limit=30;
    sort=group==='fresh'?'age':group==='setup'?'earlyScore':group==='volume'?'volume':'priority';desc=group!=='fresh';render();
  } else if(d.sort) {
    desc=d.sort===sort?!desc:!['age','token'].includes(d.sort);
    sort=d.sort;
    if(page==='watchlist')render();
    else refreshView($('main'),renderTable);
  }
});
dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  if(tokenRoute(location.hash))window.history.replaceState(null,'','#scanner');
  modal='';closeChart();dialog.replaceChildren();
});
dialog.addEventListener('click',ev=>{
  if (ev.target!==dialog) return;
  const b=dialog.getBoundingClientRect();
  if (ev.clientX<b.left||ev.clientX>b.right||ev.clientY<b.top||ev.clientY>b.bottom) dialog.close();
});
document.addEventListener('keydown',e=>{
  if (!dialog.open && e.key==='/' && !e.ctrlKey && !e.metaKey && !e.target.matches('input,textarea,select,[contenteditable]')) {e.preventDefault();searchDialog();}
  if(e.key==='Enter' && e.target.matches('tr[data-event]')) eventRecord(e.target.dataset);
  if (e.key==='Enter' && e.target.matches('tr[data-open]')) openResult(e.target.dataset.open);
});
$('#status').onclick=feedInfo;
$('#refresh').onclick=scan;
$('#method').onclick=method;
$('#alerts').onclick=()=>alertDialog();
$('#search').onclick=searchDialog;
$('.skip').onclick=e=>{e.preventDefault();$('#page-title').focus();};
window.addEventListener('hashchange',navigate);
if(!isDesktop)navigator.serviceWorker?.addEventListener('message',event=>{
  if(event.data?.type==='capflare:activity' && event.source?.scriptURL===new URL('./notification-worker.js',import.meta.url).href)
    alertDialog(alerts.mode,'inbox');
});
window.addEventListener('storage',ev=>{
  if(ev.key==='capflare.alerts'){
    const update=get('alerts',{});
    if(['trades','minSol','tradeSide'].some(k=>update[k]!==alerts[k]))tradePoll.reset();
    if(['moves','movePct','moveSide'].some(k=>update[k]!==alerts[k]))moves=createMoveTracker();
    if(['enabled','threshold','onlySaved','mode','danger'].some(k=>update[k]!==alerts[k]))lastScores=null;
    Object.assign(alerts,update);
    if(modal==='alerts' && $('#nt-events')){
      $('#nt-events').innerHTML=inboxHTML(alerts.events);
      $('#nt-count').textContent=alerts.events.length;
    }
    showStatus();
  }else if(ev.key==='capflare.following'){
    following=get('following',[]);
    tradePoll.reset();
    if(page==='wallets')render();
  }else if(ev.key==='capflare.watches'){
    watches=get('watches',[]);
    render();
  }
});
function tick() {
  showStatus();
  if(document.hidden && !isDesktop && !alerts.enabled && !alerts.trades && !alerts.moves && !levels.count())return;
  if(Date.now()>expiresAt)redraw();
  if(navigator.onLine===false)return;
  tradePoll.poll(alerts,following,tokens);
  if(!loading && Date.now()>=nextScan)scan();
  // Slow discovery or an outage on another provider must not block a chart.
  if(fastLoading||!tokens.length||loading && Date.now()-lastStart<4_000)return;
  if(Date.now()>=nextFast)fastScan();
  else if(Date.now()>=nextChart && nextFast-Date.now()>2500)focusScan();
}
navigate();
scan();
setInterval(tick,1000);
document.addEventListener('visibilitychange',tick);
window.addEventListener('offline',showStatus);
window.addEventListener('online',()=>{
  nextScan=Math.max(lastStart+10_000,Date.now());
  tick();
});
