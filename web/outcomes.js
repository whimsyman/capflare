import {matches, DAY, HOUR} from './signals.js';

export const labelStage = stage => ({Watch:'Accumulating',Extended:'Overextended',Quiet:'Quiet',Accelerating:'Accelerating',Breakout:'Breakout',Early:'Early setup',Building:'Building',Excluded:'Filtered out',Danger:'Danger'}[stage] || 'Momentum');
export const earlyStage = t => t.stage==='Watch' || t.stage==='Accelerating';
export const signalScore = t => t.stage==='Early' ? t.setup?.score ?? t.score : earlyStage(t) ? t.earlyScore : t.score;
export const actionable = t => t.eligible && (earlyStage(t) || t.stage==='Breakout');
export function priority(t) {
  // Keep warnings searchable, but out of the featured list.
  if (t.stage==='Danger') return -200+t.score;
  if (t.stage==='Extended') return -100+t.score;
  if (actionable(t)) return 100+signalScore(t);
  return Math.max(t.earlyScore || 0,t.score);
}
export function sample(t) {
  const {id,observedAt,price,liquidity,pairAddress,source}=t;
  return {id,observedAt,price,liquidity,pairAddress,source,volume:{m5:t.volume.m5},
    buys:{m5:t.buys.m5},sells:{m5:t.sells.m5},
    jupiter:{holders:t.jupiter?.holders,traders:t.jupiter?.traders,updatedAt:t.jupiter?.updatedAt},
    gecko:{traders:t.gecko?.traders}};
}

const isActive = (e,now) => !e.final && now-e.start <= DAY+300_000;
export const activeEntries = (log,now) => log.filter(e=>isActive(e,now));
export const multiples=[2,5,10,100];

export function followSignals(previous,tokens,now,capacity=600,strategy='signals') {
  const quotes=new Map(tokens.map(t=>[t.id,t]));
  const old=previous.filter(e=>now-e.start<14*DAY);
  const seen=new Set();
  for (const e of old) {
    if(now-e.start<=DAY+300_000) seen.add(e.id);
    const t=quotes.get(e.id);
    if (!isActive(e,now) || !t?.price || now<=e.last) continue;
    e.last=now;
    e.current=t.price;
    e.cap=t.marketCap;
    if(now-e.start<=DAY){
      e.peak=Math.max(t.price,e.peak);
      e.low=Math.min(t.price,e.low??e.price);
      e.peakCap=Math.max(t.marketCap||0,e.peakCap||e.entryCap);
      if(e.entryCap<1e6 && t.marketCap>=1e6 && !e.millionAt) e.millionAt=now;
      e.hits??={};
      for(const k of multiples) if(!e.hits[k] && t.price>=k*e.price) e.hits[k]=now;
      if(!e.dangerAt && t.stage==='Danger') e.dangerAt=now;
      for (const minutes of [15,60,360]){
        const offset=now-e.start-minutes*60_000;
        if(offset>=0 && offset<=300_000) (e.checkpoints??={})[minutes]??=t.price;
      }
    }
    if(now-e.start>=DAY) e.final=true;
  }
  const added=[];
  for(const t of tokens) {
    const qualifies=strategy==='setups' ? t.setup?.stage==='Early' : matches(t)&&actionable(t);
    if(!qualifies||seen.has(t.id)||!(t.price>0)||!t.buys.m5||!t.sells.m5) continue;
    const {id,symbol,address,chain,image,stage,price,marketCap}=t;
    seen.add(id);
    const signal=strategy==='setups' ? {stage:'Early',score:t.setup.score,rangeHigh:t.setup.breakout,rangeLow:t.setup.support,
      buyPct:t.setup.buyPct,volumeRatio:t.setup.volumeRatio,change5m:t.change.m5,reason:t.setup.reasons?.[0]} : {stage,score:signalScore(t)};
    added.push({id,symbol,chain,address,image,...signal,price,start:now,last:now,
      low:price,peak:price,entryCap:marketCap,peakCap:marketCap,current:price,cap:marketCap,
      checkpoints:{},hits:{},forecast:t.forecast??null,risk:t.riskScore});
  }
  return [...added,...old].slice(0,capacity);
}

export function stats(log,now=Date.now()) {
  const settled=log.filter(e=>e.final);
  const mature=log.filter(e=>e.final||now-e.start>DAY+300_000);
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
    const hazard=t.stage==='Danger' && settings.danger && saved(t.id);
    if(!hazard && (settings.onlySaved ? !saved(t.id) : !matches(t,filters))) continue;
    const rightStage=settings.mode==='all' || (settings.mode==='early' ? earlyStage(t) : t.stage==='Breakout');
    const setup=settings.mode==='setups' && !hazard;
    const qualified=setup ? t.setup?.stage==='Early' && t.setup.score>=settings.threshold
      : actionable(t) && rightStage && signalScore(t)>=settings.threshold;
    if(!qualified && !hazard) continue;
    const stage=setup?'Early':t.stage;
    const key=t.id+':'+stage;
    active.set(t.id,stage);
    if(prior && settings.enabled && prior.get(t.id)!==stage && now-(cooldowns.get(key)||0)>=HOUR) {
      cooldowns.set(key,now);
      fresh.push(setup?{...t,stage,reasons:t.setup.reasons}:t);
    }
  }
  for (const [key,stamp] of cooldowns) if(now-stamp>HOUR) cooldowns.delete(key);
  return {active,fresh};
}
export function eventLog(t,now) {
  return {id:t.id,symbol:t.symbol,time:now,score:signalScore(t),cap:t.marketCap,stage:t.stage,
    address:t.address,chain:t.chain,reason:t.stage==='Danger'?t.flags[0]:t.reasons?.[0]};
}
