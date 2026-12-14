import {fetchMarkets,fetchFastQuotes} from './feed.js';
import {measure,matches} from './signals.js';
import {getReport} from './cloud.js';
import {createWalletTracker} from './wallets.js';
import {predict} from './model.js';
import {activeEntries,priority,sample} from './outcomes.js';
import {observe,recentQuotes} from './plots.js';
import {evaluateLive,rankedSetups} from './radar.js';

const prioritySort=(a,b)=>priority(b)-priority(a)||b.earlyScore-a.earlyScore||b.volume.m5-a.volume.m5;
export function createMonitor({get,store}) {
  const tracker=createWalletTracker(get('wallet-cache',{}));
  let walletScan=null, cloudScan=null, references=get('reference',[]), previous=new Map();
  const m={report:get('report',null), wallets:null, lastFast:0, fastCount:0, fastFailed:false, cloudError:false,
    walletBusy:false, walletFailed:false};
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
      m.report=report;m.cloudError=false;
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
  async function scan(watches,log,current,following,update){
    const keep=activeEntries(log,Date.now());
    const snapshots=references.filter(s=>Date.now()-s.at<=600_000);
    previous=new Map();
    for (const entry of snapshots){
      if(Date.now()-entry.at<30_000)continue;
      for(const t of entry.values)if(!previous.has(t.id))previous.set(t.id,t);
    }
    const synced=cloud();
    const data=await fetchMarkets({watchlist:[...watches,...keep,...(current?[current]:[])]});
    const now=data.fetchedAt;
    const rows=data.tokens.map(t=>enrich(t,now)).sort(prioritySort);
    observe(rows,now);
    if(!snapshots.length || now-snapshots.at(-1).at>=45_000){
      snapshots.push({at:now,values:rows.slice(0,460).map(sample)});
      references=snapshots.slice(-4);
      store('reference',references);
    }
    // A slow wallet provider must not hold up the quote table or its refresh.
    Promise.all([synced,pullWallets(rows,following)]).then(()=>update(now));
    return {...data,tokens:rows};
  }
  async function fast(tokens,watches,current,filters){
    const selection=new Map();
    for (const t of [current,...watches.slice(0,12),...rankedSetups(tokens).slice(0,7),...tokens.filter(t=>matches(t,filters)),...tokens]) {
      if(t?.id)selection.set(t.id,t);
      if(selection.size>=24)break;
    }
    if(!selection.size)return tokens;
    const data=await fetchFastQuotes({watchlist:[...selection.values()],signal:AbortSignal.timeout(8000)});
    const fresh=new Map(data.tokens.map(t=>[t.id,t]));
    const applied=[];
    const result=tokens.map(t=>{
      const quote=fresh.get(t.id);
      if(!quote)return t;
      // Carry only the slower, token-wide audit inputs. Never reuse old pool prices.
      const update=enrich({...quote,jupiter:t.jupiter,gecko:quote.pairAddress===t.pairAddress?t.gecko:undefined,boosted:t.boosted||quote.boosted,
        image:quote.image||t.image},data.fetchedAt);
      applied.push(update);
      return update;
    });
    m.fastCount=applied.length;
    if(applied.length){
      m.lastFast=data.fetchedAt;
      observe(applied,data.fetchedAt);
    }
    m.fastFailed=!applied.length;
    return result.sort(prioritySort);
  }
  async function lookup(chain,address){
    const data=await fetchFastQuotes({watchlist:[{chain,address}],signal:AbortSignal.timeout(8000)});
    const id=chain+':'+(chain==='solana'?address:address.toLowerCase());
    const found=data.tokens.find(t=>t.id===id);
    if(!found)throw new Error('No matching pool');
    const row=enrich(found,data.fetchedAt);
    observe([row],data.fetchedAt);
    return row;
  }
  return Object.assign(m,{scan,fast,rescore,pullWallets,cloud,lookup});
}
