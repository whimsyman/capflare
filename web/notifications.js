import {solanaAddress,parseTokenId} from './listings.js';
import {isFreshQuote,comparison} from './freshness.js';
import {quoteTime} from './signals.js';
import {labelStage} from './outcomes.js';
import {esc,fmt,pct,price,icon,short,chainName} from './ui.js';

const minute=60_000;
const clean=value=>String(value??'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,32);
const stamp=time=>new Date(time).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'});

// Keep independent timelines. A ticker name, a cached response, or a
// five-minute change from an unrelated pool cannot establish a crossing.
export function createMoveTracker(){
  const histories=new Map();
  return (rows,watches,settings,now)=>{
    const tracked=new Set(settings.moves?watches.map(w=>w.id):[]);
    for(const id of histories.keys())if(!tracked.has(id))histories.delete(id);
    const events=[];
    for(const row of rows){
      if(!tracked.has(row.id) || !row.pairAddress || !row.source || row.id!==row.chain+':'+row.address)continue;
      const time=quoteTime(row), old=histories.get(row.id);
      if(!isFreshQuote(row,now,90_000)||time<(old?.last??0))continue;
      if(comparison(row,now)?.conflict){histories.delete(row.id);continue;}
      if(time===old?.last)continue;
      const state=old && time-old.last<=2*minute && old.source===row.source && old.pool===row.pairAddress?
        old:{source:row.source,pool:row.pairAddress,samples:[],side:'',cooldowns:{}};
      state.last=time;
      state.samples=state.samples.filter(p=>time-p.time<=330_000);
      const distance=p=>Math.abs(time-p.time-5*minute);
      const baseline=state.samples.reduce((best,p)=>!best||distance(p)<distance(best)?p:best,null);
      state.samples.push({time,price:row.price});
      histories.set(row.id,state);
      if(!baseline || distance(baseline)>30_000)continue;
      const change=100*(row.price-baseline.price)/baseline.price;
      const side=!Number.isFinite(change)||Math.abs(change)+1e-9<settings.movePct?'':change>0?'up':'down';
      if(side && side!==state.side && now>=(state.cooldowns[side]??0) &&
          (settings.moveSide==='both'||settings.moveSide===side)){
        state.cooldowns[side]=now+15*minute;
        events.push({kind:'move',id:row.id,symbol:row.symbol,time,price:row.price,change,seconds:Math.round((time-baseline.time)/1000),side});
      }
      state.side=side;
    }
    return events;
  };
}

export function tradeKey(t){
  return [t.address,t.mint,t.time,t.signature,t.slot,t.index,t.side,t.solRaw??t.sol,t.tokensRaw,t.pool].join(':');
}

// Inclusive second-resolution boundaries overlap. Keep a short deduplication
// window and never replay the provider's backlog after enabling or resuming.
export function createTradePoll(fetchRows,deliver,clock=Date.now){
  let started=clock(),next=0,pending=null,from=started;
  const seen=new Map();
  const status={checked:0,partial:false,failed:false};
  function reset(){
    started=from=clock();
    pending?.abort();
    pending=null;
    Object.assign(status,{checked:0,partial:false,failed:false});
  }
  async function poll(settings,following,tokens){
    const now=clock();
    if(!settings.trades || !following.length || pending || now<next)return;
    const addresses=new Set(following.filter(solanaAddress).slice(0,50));
    if(!addresses.size)return;
    const controller=pending=new AbortController();
    next=now+20_000;
    const timeout=setTimeout(()=>controller.abort(),12_000);
    try{
      const rows=await fetchRows([...addresses],Math.max(started,now-120_000,from-45_000),controller.signal);
      if(controller!==pending || controller.signal.aborted)return;
      const end=clock(), events=[];
      for(const [key,time] of seen)if(end-time>120_000)seen.delete(key);
      const names=new Map(tokens.map(t=>[t.id,t.symbol]));
      for(const t of rows){
        if(!addresses.has(t.address) || !solanaAddress(t.mint) || !['buy','sell'].includes(t.side) ||
            !Number.isSafeInteger(t.time) || t.time<=started || t.time>end || end-t.time>120_000 ||
            !Number.isFinite(t.sol) || t.sol<=0 || t.sol<settings.minSol ||
            (settings.tradeSide!=='both' && settings.tradeSide!==t.side))continue;
        const key=tradeKey(t);
        if(seen.has(key))continue;
        seen.set(key,t.time);
        const id='solana:'+t.mint;
        events.push({kind:'trade',key,id,wallet:t.address,time:t.time,side:t.side,sol:t.sol,symbol:names.get(id)});
      }
      const asOf=Number.isSafeInteger(rows.asOf)?Math.min(now,rows.asOf):now;
      from=rows.partial?Math.max(from,Math.min(asOf,rows.nextSince??from)):asOf;
      Object.assign(status,{checked:end,partial:!!rows.partial||end-asOf>45_000,failed:false});
      if(events.length)deliver(events.sort((a,b)=>b.time-a.time));
    }catch(error){
      if(pending!==controller)return;
      status.failed=true;
      next=Math.max(next,clock()+(Number(error?.wait)||20_000));
    }finally{
      clearTimeout(timeout);
      if(pending===controller){
        pending=null;
        if(controller.signal.aborted)status.failed=true;
      }
    }
  }
  return {poll,reset,status};
}

export function notificationText(e){
  const token=parseTokenId(e.id);
  if(!token)return '';
  const name=[clean(e.symbol),short(token.address)].filter(Boolean).join(' ');
  if(e.kind==='trade')return short(e.wallet)+' '+(e.side==='buy'?'bought ':'sold ')+name+' · '+fmt(e.sol,6)+' SOL';
  if(e.kind==='target')return name+' reached '+price(e.price)+' · '+e.direction+' '+'$'+e.target.toLocaleString('en-US',{maximumSignificantDigits:12});
  if(e.kind==='move')return name+' '+pct(e.change)+' in '+Math.floor(e.seconds/60)+'m '+e.seconds%60+'s · '+price(e.price);
  return name+' · '+labelStage(e.stage)+' · '+e.score+'/100';
}

export function inboxHTML(events){
  return events.slice(0,50).map(e=>{
    const token=parseTokenId(e?.id);
    if(!token || !Number.isSafeInteger(e.time) || e.time<=0 || e.time>8.64e15 ||
       ![undefined,'signal','move','target','trade'].includes(e.kind) ||
       e.kind==='trade'&&(token.chain!=='solana'||!solanaAddress(e.wallet)||!Number.isFinite(e.sol)||e.sol<=0||!['buy','sell'].includes(e.side)) ||
       e.kind==='move'&&(!Number.isFinite(e.change)||!Number.isFinite(e.price)||!Number.isFinite(e.seconds)) ||
       e.kind==='target'&&(!Number.isFinite(e.target)||!Number.isFinite(e.price)||!['above','below'].includes(e.direction)))return '';
    const [type,symbol]=({trade:['Wallet trade','wallet'],move:['Watchlist','trend'],target:['Price target','bell']})[e.kind]??['Market signal','pulse'];
    return `<div class="nt-entry"><button ${e.kind==='trade'?'data-inspect-wallet="'+e.wallet+'" data-mint="'+token.address+'"':'data-trade-token="'+esc(e.id)+'"'}>
      <span>${icon(symbol,14)} ${type} · ${esc(chainName(token.chain))} · ${stamp(e.time)}</span>
      <b>${esc(notificationText(e))}</b></button>${e.kind==='trade'?`<button class="square" data-trade-token="${esc(e.id)}" title="Open token chart" aria-label="Open token chart">${icon('trend',16)}</button>`:''}</div>`;
  }).join('')||'<p>No notifications yet. New activity will appear here.</p>';
}

export function notifySystem(title,body,tag,open,api=globalThis.Notification){
  if(api?.permission!=='granted')return false;
  try{
    const n=new api('Capflare · '+title,{body,tag,icon:'./icon.svg'});
    n.onclick=()=>{
      n.close();
      window.capflareDesktop?.showNotificationTarget();
      window.focus();
      open();
    };
    return true;
  }catch{return false;}
}

// Some mobile browsers only expose system banners through a service worker.
// The worker never fetches market data or subscribes the device to a server.
export async function deliverNotification(title,body,tag,open,host=globalThis){
  if(notifySystem(title,body,tag,open,host.Notification))return true;
  if(host.Notification?.permission!=='granted'||host.location?.protocol!=='https:')return false;
  let timer;
  try{
    const workers=host.navigator.serviceWorker;
    if(!workers)return false;
    const worker=new URL('./notification-worker.js',import.meta.url);
    const ready=async()=>{
      await workers.register(worker.href);
      return workers.ready;
    };
    const registration=await Promise.race([ready(),new Promise(resolve=>{
      timer=setTimeout(()=>resolve(null),6000);
    })]);
    if(!registration||registration.active?.scriptURL!==worker.href)return false;
    await registration.showNotification('Capflare · '+title,{body,tag,icon:'./icon.svg'});
    return true;
  }catch{return false;}
  finally{clearTimeout(timer);}
}
