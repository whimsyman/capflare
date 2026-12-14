import {currentListings,listingTokens} from './listings.js';
import {comparison,isFreshQuote,reliableQuote} from './freshness.js';
import {fetchMarkets,fetchFastQuotes} from './feed.js';
import {measure,matches} from './signals.js';
import {getReport} from './cloud.js';
import {createWalletTracker} from './wallets.js';
import {predict} from './model.js';
import {activeEntries,priority,sample} from './outcomes.js';
import {observe,recentQuotes} from './plots.js';
import {evaluateLive,rankedSetups} from './radar.js';

const prioritySort=(a,b)=>priority(b)-priority(a)||b.earlyScore-a.earlyScore||b.volume.m5-a.volume.m5;
const priceTime=t=>t.priceAt??t.observedAt;

function closestReference(quote,other,now){
  const candidates=[quote.reference,other?.reference];
  // A fallback provider may have supplied the previous primary price. Keep
  // its actual timestamp, even when a cached response arrives out of order.
  if(other?.source && other.source!==quote.source && priceTime(other) != null &&
      isFreshQuote({...other,observedAt:other.observedAt??now},now)){
    candidates.push({source:other.source,price:other.price,at:priceTime(other)});
  }
  const skew=ref=>Math.abs(priceTime(quote)-ref.at);
  return candidates.filter(reference=>reference?.source && comparison({...quote,reference},now))
    .sort((a,b)=>skew(a)-skew(b)||b.at-a.at)[0];
}

export function createMonitor({get,store}) {
  const tracker=createWalletTracker(get('wallet-cache',{}));
  let walletScan=null, cloudScan=null, references=get('reference',[]), previous=new Map(), scanVersion=0;
  const m={report:get('report',null), wallets:null, lastFast:0, fastCount:0, fastFailed:false, cloudError:false,
    walletBusy:false, walletFailed:false};
  let ids=currentListings(m.report?.phantom);
  const listed=(t,now=Date.now())=>ids.has(t.id) && now-m.report.phantom.at<=45*60_000;
  async function pullWallets(tokens,addresses){
    if (walletScan) return walletScan;
    m.walletBusy=true;
    walletScan=tracker.scan({tokens,addresses,signal:AbortSignal.timeout(20_000)})
      .then(result=>{
        m.wallets=result;
        store('wallet-cache',tracker.serialize());
        m.walletFailed=false;
      }).catch(()=>{m.walletFailed=true;})
      .finally(()=>{walletScan=null;m.walletBusy=false;});
    return walletScan;
  }
  async function cloud() {
    if(!cloudScan) cloudScan=getReport().then(report=>{
      if (report.asOf < m.report?.asOf) return;
      m.report=report;m.cloudError=false;
      ids=currentListings(report.phantom);
      store('report',report);
    }).catch(()=>{m.cloudError=true;}).finally(()=>{cloudScan=null;});
    return cloudScan;
  }
  function enrich(t,time){
    const flow=m.wallets?.byMint?.[t.address];
    const fromServer=m.report?.walletFlow?.[t.address];
    const wallet=t.chain==='solana' ? (time-m.wallets?.asOf<600_000 && flow || time-m.report?.asOf<480_000 && fromServer || null) : null;
    const row=measure({...t,wallet},time,previous.get(t.id));
    row.setup=evaluateLive(row,m.report?.setups?.ranges?.[row.id],recentQuotes(row),Date.now());
    row.forecast=predict(m.report?.model,row,time);
    return row;
  }
  function rescore(rows){
    return rows.map(t=>enrich(t,t.observedAt)).sort(prioritySort);
  }
  // A full discovery and a smaller priority request can hit different caches.
  // Keep the complete newer snapshot, including its original observation time.
  function latest(quote,prior,now,rapid=false){
    if(prior && (prior.id!==quote.id || prior.chain!==quote.chain || prior.address!==quote.address))prior=null;
    if(prior && isFreshQuote(prior,now) && priceTime(prior)>=priceTime(quote)) {
      const reference=closestReference(prior,quote,now);
      return reference===prior.reference ? prior : {...prior,reference};
    }
    const row={...quote,reference:closestReference(quote,prior,now)};
    if(rapid && prior) {
      // Only retain slower inputs when they refer to the same asset and pool.
      // An earlier snapshot must never fill in missing price, cap or volume.
      row.jupiter??=prior.jupiter;
      if(quote.pairAddress && quote.pairAddress===prior.pairAddress)row.gecko??=prior.gecko;
      row.boosted ||= prior.boosted;
      row.image ||= prior.image;
    }
    return enrich(row,now);
  }
  async function scan(watches,log,current,following,update,tokens=[]){
    scanVersion++;
    const keep=activeEntries(log,Date.now());
    const snapshots=references.filter(s=>Date.now()-s.at<=600_000);
    previous=new Map();
    for (const entry of snapshots){
      if(Date.now()-entry.at<30_000)continue;
      for(const t of entry.values)if(!previous.has(t.id))previous.set(t.id,t);
    }
    const synced=cloud();
    // Avoid blocking every market scan on the collector when a valid
    // directory is already local. Use a newer report if it arrives first.
    const cached=ids.size && Date.now()-m.report.phantom.at<44*60_000;
    const extra=cached?listingTokens(ids):synced.then(()=>listingTokens(ids));
    const data=await fetchMarkets({extra,watchlist:[...watches,...keep,...(current?[current]:[])]});
    const now=data.fetchedAt;
    if(!data.tokens.some(t=>isFreshQuote({...t,observedAt:now},now)))throw new Error('All market snapshots have expired');
    const prior=new Map(tokens.map(t=>[t.id,t]));
    if(current)prior.set(current.id,current);
    const rows=data.tokens.map(t=>latest(t,prior.get(t.id),now)).filter(t=>isFreshQuote(t,now));
    // Do not evict an open detail or watchlist quote during a partial outage.
    // It retains its timestamp and expires on the normal schedule.
    const included=new Set(rows.map(t=>t.id));
    for(const item of [current,...watches]){
      const t=prior.get(item?.id);
      if(!t || included.has(t.id) || !isFreshQuote(t,now))continue;
      included.add(t.id);
      rows.push(t);
    }
    rows.sort(prioritySort);
    const reliable=rows.filter(t=>reliableQuote(t,now));
    observe(reliable,now);
    if(!snapshots.length || now-snapshots.at(-1).at>=45_000){
      snapshots.push({at:now,values:reliable.slice(0,460).map(sample)});
      references=snapshots.slice(-4);
      store('reference',references);
    }
    // A slow wallet provider must not hold up the quote table or its refresh.
    Promise.all([synced,pullWallets(rows,following)]).then(()=>update(now));
    return {...data,tokens:rows};
  }
  async function fast(tokens,watches,current,filters,phantomOnly=false,highlights=[]){
    const version=scanVersion;
    const selection=new Map();
    const visible=phantomOnly?tokens.filter(t=>listed(t)):tokens;
    for (const t of [current,...highlights.slice(0,3),...watches.slice(0,12),...rankedSetups(visible).slice(0,7),...visible.filter(t=>matches(t,filters)),...visible]) {
      if(t?.id)selection.set(t.id,t);
      if(selection.size>=24)break;
    }
    if(!selection.size) {
      m.fastCount=0;
      m.lastFast=0;
      m.fastFailed=false;
      return tokens;
    }
    let data;
    try {
      data=await fetchFastQuotes({checkPrices:true,watchlist:[...selection.values()],signal:AbortSignal.timeout(8000)});
    } catch(error) {
      if(version!==scanVersion)return tokens;
      m.fastCount=0;
      m.lastFast=0;
      m.fastFailed=true;
      throw error;
    }
    if(version!==scanVersion)return tokens;
    const result=new Map(tokens.map(t=>[t.id,t]));
    const applied=[];
    for(const quote of data.tokens){
      // A watched contract may have been absent from the last full scan.
      if(!selection.has(quote.id) || !isFreshQuote({...quote,observedAt:data.fetchedAt},data.fetchedAt))continue;
      const update=latest(quote,result.get(quote.id),data.fetchedAt,true);
      if(!isFreshQuote(update,data.fetchedAt))continue;
      result.set(update.id,update);
      applied.push(update);
    }
    m.fastCount=applied.length;
    m.lastFast=applied.length?data.fetchedAt:0;
    if(applied.length){
      observe(applied.filter(t=>reliableQuote(t,data.fetchedAt)),data.fetchedAt);
    }
    m.fastFailed=!applied.length;
    return [...result.values()].sort(prioritySort);
  }
  async function lookup(chain,address){
    const data=await fetchFastQuotes({checkPrices:true,watchlist:[{chain,address}],signal:AbortSignal.timeout(8000)});
    const id=chain+':'+(chain==='solana'?address:address.toLowerCase());
    const found=data.tokens.find(t=>t.id===id);
    if(!found)throw new Error('No matching pool');
    const row=enrich(found,data.fetchedAt);
    if(!isFreshQuote(row,data.fetchedAt))throw new Error('Stale quote');
    if(reliableQuote(row,data.fetchedAt))observe([row],data.fetchedAt);
    return row;
  }
  return Object.assign(m,{scan,fast,rescore,pullWallets,cloud,lookup,listed});
}
