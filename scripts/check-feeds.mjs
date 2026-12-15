// Optional real-network smoke check. No wallet, environment variables or keys.
// Run once, outside CI, to avoid consuming shared market API allowances.
import {getReport,archive} from '../web/cloud.js';
import {currentListings,listingTokens} from '../web/listings.js';
import {fetchBenchmarks} from '../web/benchmarks.js';
import {fetchMarkets,fetchFastQuotes} from '../web/feed.js';
import {discoveryList,discoverPage} from '../web/discover-ui.js';
import {fetchHistory} from '../web/history.js';
import {measure} from '../web/signals.js';
import {reliableQuote} from '../web/freshness.js';
import {collectSetups} from '../web/radar.js';
import {createWalletTracker} from '../web/wallets.js';
import {refreshSearches} from '../supabase/functions/capflare-scan/searches.js';
import {trendingTokens} from '../web/search-rank.js';
import {setTimeout as wait} from 'node:timers/promises';

let failed=false;
function check(name,ok,details){
  if(!ok)failed=true;
  console.log(ok?'OK':'CHECK',name,details);
}

const transport=globalThis.fetch;
const throttled=[];
const limited=(host,start=0)=>throttled.slice(start).some(path=>path.startsWith(host+'/'));
globalThis.fetch=async(url,init)=>{
  const response=await transport(url,init);
  if(!response.ok){
    const {hostname,pathname}=new URL(url);
    const route=hostname+pathname.split('/').slice(0,4).join('/');
    console.warn('HTTP',response.status,route);
    // A primary can fail even if an alternate provider answered successfully.
    // No fallback, cached response or later successful request clears a 429.
    if(response.status===429){
      failed=true;
      throttled.push(route);
    }
  }
  return response;
};
const start=Date.now();
const [report,searches,benchmarks]=await Promise.all([getReport(),refreshSearches(),fetchBenchmarks()]);
check('Collector',!report.failure && start-report.asOf<480000,new Date(report.asOf).toISOString());
const ids=currentListings(report.phantom);
check('Phantom directory',ids.size>0,ids.size);
const projects=trendingTokens({searches});
check('CoinGecko',!!searches&&!limited('api.coingecko.com'),projects.length+' contracts');
check('Kraken',benchmarks.length===3&&!limited('api.kraken.com'),benchmarks.map(t=>t.symbol));
const scan=await fetchMarkets({extra:[...listingTokens(ids),...projects],signal:AbortSignal.timeout(25000)});
const now=scan.fetchedAt;
const tokens=scan.tokens.map(t=>measure(t,now)).filter(t=>reliableQuote(t,now));
for(const provider of ['DEX Screener','Jupiter','GeckoTerminal','pumpdata.fun']){
  check(provider,scan.sources.includes(provider) && !scan.warnings.some(w=>w.startsWith(provider)),
    scan.warnings.find(w=>w.startsWith(provider))||'discovery');
}
const {report:radar}=collectSetups(tokens,{trails:report.setups?.ranges},now);
const list=discoveryList(tokens,{searches},now);
const matches=tokens.filter(t=>ids.has(t.id));
check('Market scan',matches.length>0,{quotes:tokens.length,directory:matches.length,trends:list.trends.length,
  watching:list.markets.length,qualified:list.active.length,reportBytes:JSON.stringify(radar).length});
const valid=tokens.every(t=>Number.isInteger(t.discovery.score)&&t.discovery.score>=0&&t.discovery.score<=100);
check('Discovery',valid&&Object.keys(radar.ranges).length>0,Object.keys(radar.ranges).length+' histories');
for(const tab of ['markets','trends','active','history']){
  const stub=()=>'';
  const page=discoverPage({list,tab,report:{...report,searches,setups:radar},limit:30,star:stub,empty:stub,more:stub,now});
  check(tab,!/NaN|undefined|\[object Object\]/.test(page.results),'render');
}
const t=matches.filter(t=>t.pairAddress && t.chain==='solana' && t.source==='DEX Screener' && t.age>=86400000)
  .sort((a,b)=>b.volume.h1-a.volume.h1)[0];
if(!t)throw Error('No fresh pool for history check');
console.log('Testing 24h chart for',t.id,t.dex,t.pairAddress);
const beforeHistory=throttled.length;
const [bars,prices,wallets]=await Promise.all([
  fetchHistory(t,{hours:24}),archive(t.id),createWalletTracker().scan({tokens,signal:AbortSignal.timeout(20000)})
]);
const validBars=bars.length>0&&bars.every((p,i)=>Number.isFinite(p.price)&&p.price>0&&
  p.time<=Date.now()&&(!i||p.time>bars[i-1].time));
const primary=bars.source==='GeckoTerminal'&&bars.pairAddress===t.pairAddress&&
  bars.address===t.address&&bars.chain===t.chain&&!bars.estimated&&validBars;
const historyLimited=limited('api.geckoterminal.com',beforeHistory);
check('GeckoTerminal history',primary&&!historyLimited,
  historyLimited?'HTTP 429':primary?bars.length+' completed bars':'No matching pool candles');
const archived=prices.filter(p=>p.pairAddress===t.pairAddress&&p.id===t.id&&
  (p.source===t.source||p.source==='GeckoTerminal')&&p.time>=now-86400000&&p.time<=now);
const archivePoints=new Set(archived.map(p=>p.time)).size;
check('Same-pool archive',archivePoints>=2,{usable:archivePoints,received:prices.length});
if(!primary){
  const backup=validBars?bars.source:archivePoints>=2?'Same-pool archived quotes':'No usable history';
  console.log('FALLBACK 24h chart',backup,{bars:bars.length,archivedQuotes:archivePoints});
}
check('Wallet activity',!!wallets.trades.length&&!limited('pumpdata.fun',beforeHistory),
  {trades:wallets.trades.length,warnings:wallets.warnings});
await wait(Math.max(0,now+11000-Date.now()));
const priority=await fetchFastQuotes({watchlist:[t],checkPrices:true,signal:AbortSignal.timeout(8000)});
const current=priority.tokens.find(row=>row.id===t.id);
check('Priority refresh',!priority.warnings.length&&current&&reliableQuote({...current,observedAt:priority.fetchedAt},priority.fetchedAt),
  {sources:priority.sources,warnings:priority.warnings});
if(throttled.length)console.error('CHECK HTTP 429',throttled.length,'requests throttled:',[...new Set(throttled)]);
process.exitCode=failed?1:0;
