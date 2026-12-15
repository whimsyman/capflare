import {matches, DAY, HOUR, SIGNAL_GRACE, multiples, quoteTime, updateSignalWindows} from './signals.js';
import {reliableQuote} from './freshness.js';

export const labelStage = stage => ({Sustained:'Sustained demand',Watch:'Accumulating',Extended:'Overextended',Quiet:'Quiet',Accelerating:'Accelerating',Breakout:'Breakout',Early:'Early setup',Building:'Building',Excluded:'Filtered out',Danger:'Danger'}[stage] || 'Momentum');
export const earlyStage = t => t.stage==='Watch' || t.stage==='Accelerating';
export const signalScore = t => t.stage==='Sustained' ? t.discovery?.score ?? t.score : t.stage==='Early' ? t.setup?.score ?? t.score : earlyStage(t) ? t.earlyScore : t.score;
export const actionable = t => t.eligible && (earlyStage(t) || t.stage==='Breakout');
export function priority(t) {
  // Keep warnings searchable, but out of the featured list.
  if (t.stage==='Danger') return -200+t.score;
  if (t.stage==='Extended') return -100+t.score;
  if (actionable(t)) return 100+signalScore(t);
  return Math.max(t.earlyScore || 0,t.score);
}
export function sample(t) {
  const {id,observedAt,priceAt,price,liquidity,pairAddress,source}=t;
  return {id,observedAt,priceAt,price,liquidity,pairAddress,source,volume:{m5:t.volume.m5},
    buys:{m5:t.buys.m5},sells:{m5:t.sells.m5},
    jupiter:{holders:t.jupiter?.holders,traders:t.jupiter?.traders,updatedAt:t.jupiter?.updatedAt},
    gecko:{traders:t.gecko?.traders}};
}

const isActive = (e,now) => !e.final && now-e.start <= DAY+SIGNAL_GRACE;
export const activeEntries = (log,now) => log.filter(e=>isActive(e,now));
export {multiples};

export function followSignals(previous,tokens,now,capacity=600,strategy='signals') {
  const old=previous.filter(e=>now-e.start<14*DAY);
  const added=[];
  for(const t of updateSignalWindows(old,tokens,now)) {
    const qualifies=strategy==='setups' ? t.setup?.stage==='Early' : matches(t)&&actionable(t);
    if(!qualifies||!t.buys.m5||!t.sells.m5) continue;
    const {id,symbol,address,chain,image,stage,price,marketCap}=t;
    const signal=strategy==='setups' ? {stage:'Early',score:t.setup.score,rangeHigh:t.setup.breakout,rangeLow:t.setup.support,
      buyPct:t.setup.buyPct,volumeRatio:t.setup.volumeRatio,change5m:t.change.m5,reason:t.setup.reasons?.[0]} : {stage,score:signalScore(t)};
    added.push({id,symbol,chain,address,image,...signal,price,start:t.observedAt,last:t.observedAt,
      lastPriceAt:quoteTime(t),
      low:price,peak:price,entryCap:marketCap,peakCap:marketCap,current:price,cap:marketCap,
      checkpoints:{},hits:{},forecast:t.forecast??null,risk:t.riskScore});
  }
  return [...added,...old].slice(0,capacity);
}

export function stats(log,now=Date.now()) {
  const settled=log.filter(e=>e.final);
  const mature=log.filter(e=>e.final||now-e.start>DAY+SIGNAL_GRACE);
  const completed=settled.map(e=>e.current/e.price-1).sort((a,b)=>a-b);
  const n=completed.length;
  const median=n?(completed[Math.floor((n-1)/2)]+completed[Math.floor(n/2)])/2:null;
  return {count:log.length, mature:mature.length,settled:n,missed:mature.length-n,
    winners:completed.filter(r=>r>0).length,median,
    hits:multiples.map(k=>mature.filter(e=>e.peak>=k*e.price).length),
    million:mature.filter(e=>e.millionAt).length,halved:mature.filter(e=>e.low<=.5*e.price).length};
}

// A material change of stage may alert before the next one-hour cooldown.
export function alertState(tokens, settings, filters, saved, prior, cooldowns, now) {
  const active=new Map(), fresh=[];
  for(const t of tokens) {
    if(!reliableQuote(t,now)) continue;
    const hazard=t.stage==='Danger' && settings.danger && saved(t.id);
    if(!hazard && (settings.onlySaved ? !saved(t.id) : !matches(t,filters))) continue;
    const rightStage=settings.mode==='all' || (settings.mode==='early' ? earlyStage(t) : t.stage==='Breakout');
    const setup=settings.mode==='setups' && !hazard;
    const discovery=settings.mode==='discovery' && !hazard;
    const qualified=discovery ? t.discovery?.stage==='Sustained' && t.discovery.eligible && t.discovery.score>=settings.threshold
      : setup ? t.setup?.stage==='Early' && t.setup.score>=settings.threshold
      : actionable(t) && rightStage && signalScore(t)>=settings.threshold;
    if(!qualified && !hazard) continue;
    const stage=discovery?'Sustained':setup?'Early':t.stage;
    const key=t.id+':'+stage;
    active.set(t.id,stage);
    if(prior && settings.enabled && prior.get(t.id)!==stage && now-(cooldowns.get(key)||0)>=HOUR) {
      cooldowns.set(key,now);
      fresh.push(discovery?{...t,stage,reasons:t.discovery.reasons}:setup?{...t,stage,reasons:t.setup.reasons}:t);
    }
  }
  for (const [key,stamp] of cooldowns) if(now-stamp>HOUR) cooldowns.delete(key);
  return {active,fresh};
}
export function eventLog(t,now) {
  return {id:t.id,symbol:t.symbol,time:now,score:signalScore(t),cap:t.marketCap,stage:t.stage,
    address:t.address,chain:t.chain,reason:t.stage==='Danger'?t.flags[0]:t.reasons?.[0]};
}

// Only compare fully elapsed checkpoints, including the collection grace
// period. Earlier successful marks must not get a head start over misses.
export function checkpointStats(entries, now=Date.now()){
  const valid=entries.filter(e=>Number.isSafeInteger(e.start) && now-e.start<=14*DAY &&
    Number.isFinite(e.price) && e.price>0);
  return [15,60,360,1440].map(minutes=>{
    let elapsed=0;
    const moves=[];
    for(const e of valid){
      if(now<e.start+minutes*60_000+SIGNAL_GRACE)continue;
      elapsed++;
      const exit=minutes===1440?(e.final?e.current:null):e.checkpoints?.[minutes];
      const move=exit/e.price-1;
      if(Number.isFinite(exit) && exit>0 && Number.isFinite(move))moves.push(move);
    }
    moves.sort((a,b)=>a-b);
    const n=moves.length,mid=Math.floor(n/2);
    const quantile=q=>moves[Math.floor(q*(n-1))]??null;
    return {minutes,elapsed,n,up:moves.filter(x=>x>0).length,
      median:n?(moves[mid]+moves[Math.floor((n-1)/2)])/2:null,
      lower:quantile(.25),upper:quantile(.75)};
  });
}

export function signalHistory(log,now=Date.now()){
  const groups=new Map();
  for(const e of log){
    if(!e.chain || !['Watch','Accelerating','Breakout'].includes(e.stage))continue;
    const key=e.chain+':'+e.stage;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(e);
  }
  const rows=[];
  for(const group of groups.values()){
    const {chain,stage}=group[0];
    const results=checkpointStats(group,now).filter(r=>r.n>=20 && r.n>=r.elapsed*.85);
    if(results.length)rows.push({chain,stage,results});
  }
  return {overall:checkpointStats(log,now),groups:rows};
}
