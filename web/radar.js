import {evaluateSetup} from './setups.js';
import {followSignals,stats} from './outcomes.js';
import {reliableQuote} from './freshness.js';
import {quoteTime} from './signals.js';
import {discover,discoverySample} from './discovery.js';
import {trackDiscovery,discoveryStats} from './discovery-log.js';

const halfHour=30*60_000;
// Keep short, same-pool histories for the 3-minute collector. Compact tuples
// avoid a second round trip for each token when a browser first opens.
function prior(t,trail) {
  if(!Array.isArray(trail) || !t.pairAddress || trail[0]!==t.pairAddress ||
    trail[1]!==t.source || !Array.isArray(trail[2]))return [];
  const at=quoteTime(t);
  return trail[2].filter(row=>Array.isArray(row)&&row[0]<at&&row[0]>=at-halfHour);
}
export function evaluateLive(t,trail,local,now){
  const points=prior(t,trail).map(([time,price,liquidity,m5,cap])=>({time,price,liquidity,volume:{m5},cap}));
  return evaluateSetup(t,points.concat(local),now);
}
export function rankedSetups(tokens) {
  return tokens.filter(t=>t.setup?.eligible).sort((a,b)=>
    Number(b.setup.stage==='Early')-Number(a.setup.stage==='Early')||
    b.setup.score-a.setup.score||b.volume.m5-a.volume.m5);
}

export function collectSetups(tokens,previous,now){
  const trails={},old=previous?.trails||{};
  for(const t of tokens) {
    t.setup=evaluateLive(t,old[t.id],[],now);
    t.discovery=discover(t,old[t.id],[],now);
    if(!t.pairAddress||!reliableQuote(t,now)||t.marketCap<5000||t.liquidity<2500) continue;
    const at=quoteTime(t),trail=old[t.id];
    if(trail?.[0]===t.pairAddress && trail[1]===t.source && Array.isArray(trail[2]) &&
        trail[2].at(-1)?.[0]>=at && trail[2].at(-1)[0]<=now) {
      trails[t.id]=trail;
      continue;
    }
    const points=prior(t,trail);
    points.push(discoverySample(t));
    trails[t.id]=[t.pairAddress,t.source,points.slice(t.marketCap>2e6?-4:-11)];
  }
  const ranked=rankedSetups(tokens);
  const rankedDiscovery=tokens.filter(t=>t.discovery.stage!=='Excluded' && t.trades>=10 && t.volume.m5>=500)
    .sort((a,b)=>b.discovery.score-a.discovery.score||b.earlyScore-a.earlyScore);
  const discoveryLog=trackDiscovery(previous?.discoveryLog,tokens,now);
  const log=followSignals(previous?.log||[],tokens,now,600,'setups');
  const ranges={};
  // Also seed markets that may qualify between two collector runs.
  for(const t of [...ranked,...tokens.filter(t=>t.marketCap<=2e6)]){
    if(trails[t.id] && t.trades>=5 && t.volume.m5>=180)ranges[t.id]=trails[t.id];
    if(Object.keys(ranges).length>=80)break;
  }
  // The same pool samples seed both algorithms. Include a short additional
  // history for active markets beyond the original setup universe.
  for(const t of rankedDiscovery.slice(0,100)){
    const trail=trails[t.id];
    if(trail && !ranges[t.id])ranges[t.id]=[trail[0],trail[1],trail[2].slice(-3)];
  }
  // Briefly continue following developing candidates even after they leave
  // discovery. Do not extend that window once an asset no longer qualifies.
  const keep=new Map();
  for(const t of [...ranked,...rankedDiscovery.filter(t=>t.discovery.eligible)])keep.set(t.id,{id:t.id,chain:t.chain,address:t.address,until:now+halfHour});
  for(const e of previous?.keep||[])if(e.until>now&&!keep.has(e.id))keep.set(e.id,e);
  return {
    state:{log:log.map(({image,...e})=>e),discoveryLog,trails,keep:[...keep.values()].slice(0,50)},
    report:{ranges,discovery:discoveryStats(discoveryLog,now),stats:stats(log,now),signals:log.slice(0,50).map(({image,...e})=>e)}
  };
}
