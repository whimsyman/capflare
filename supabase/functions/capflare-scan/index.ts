// The public GET response is a small market report. Only the DB's scheduled
// one-use ticket can trigger a scan. This function accepts no user portfolios.
import postgres from 'npm:postgres@3.4.7';
import {refreshListings} from './catalog.js';
import {refreshSearches} from './searches.js';
import {trendingTokens} from '../../../web/search-rank.js';
import {discoveryDue} from '../../../web/discovery-log.js';
import {backfillCandidates} from './backfill.js';
import {currentListings, listingTokens} from '../../../web/listings.js';
import {reliableQuote} from '../../../web/freshness.js';
import {fetchMarkets} from '../../../web/feed.js';
import {fetchBenchmarks} from '../../../web/benchmarks.js';
import {fetchHistory} from '../../../web/history.js';
import {measure, matches} from '../../../web/signals.js';
import {createWalletTracker} from '../../../web/wallets.js';
import {sample, activeEntries, followSignals, stats, priority, signalHistory} from '../../../web/outcomes.js';
import {collectSetups} from '../../../web/radar.js';
import {dueQuotes, updateCohort, splitCohort, trainModel, predict, fetchLaunch} from '../../../web/model.js';

const sql=postgres(Deno.env.get('SUPABASE_DB_URL')!,{
  prepare:false,max:1,idle_timeout:5,connect_timeout:8,connection:{application_name:'capflare-collector'}
});
const headers={'Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff'};
const json=(data:unknown,status=200,extra={})=>Response.json(data,{status,headers:{...headers,...extra}});
let cached: {at:number,data:unknown}|null=null;
const queryReport=async()=>{
  const now=Date.now();
  if(!cached || now-cached.at>60_000){
    const [row]=await sql`select report,attempts,successes,scanned,completed, failure from capflare.collector where singleton`;
    cached={at:now,data:{...row.report,attempts:Number(row.attempts),successes:Number(row.successes),
      scanned:row.scanned,completed:row.completed,failure:row.failure}};
  }
  return json(cached.data,200,{'Cache-Control':'public,max-age=60,stale-while-revalidate=30'});
};

async function run(ticket:string) {
  const [row]=await sql`update capflare.collector set ticket=null where singleton
    and ticket=${ticket}::uuid and issued>now()-interval '90 seconds' returning state,issued`;
  if(!row) return json({error:'Invalid or expired ticket'},403);
  const previous=row.state;
  let phase='market discovery';
  try {
    const start=Date.now();
    const active=previous.active||[];
    const history=previous.log||[];
    const follow=activeEntries(history,start);
    const setupFollow=activeEntries(previous.radar?.log||[],start);
    const developing=(previous.radar?.keep||[]).filter(e=>e.until>start);
    // Optional public benchmarks run alongside discovery, outside scoring.
    const benchmarks=fetchBenchmarks().catch(()=>[]);
    const directory=refreshListings(previous.phantom,start);
    const search=refreshSearches(previous.searches,start);
    const discovery=await fetchMarkets({
      previous:previous.samples||[],
      extra:Promise.all([directory,search]).then(([snapshot,searches])=>[
        ...listingTokens(currentListings(snapshot)),...trendingTokens({searches})]),
      watchlist:[...dueQuotes(active,start),...follow,...setupFollow,...developing,
        ...discoveryDue(previous.radar?.discoveryLog,start)],signal:AbortSignal.timeout(22_000)
    });
    const now=discovery.fetchedAt;
    const phantom=await directory;
    const searches=await search;
    phase='wallet activity';
    const tracker=createWalletTracker(previous.wallets);
    const report=await tracker.scan({tokens:discovery.tokens,signal:AbortSignal.timeout(15_000)}).catch(()=>null);
    const saved=new Map((previous.samples||[]).map(t=>[t.id,t]));
    phase='signal analysis';
    const tokens=discovery.tokens.map(t=>{
      if (t.chain==='solana') t.wallet=report?.byMint?.[t.address]??null;
      return measure(t,now,saved.get(t.id));
    }).filter(t=>reliableQuote(t,now));
    if(!tokens.length) throw new Error('No current quotes');
    const {active:pending,archive}=splitCohort(updateCohort(active,tokens,now));
    const epoch=Math.floor(now/21_600_000);
    let model=previous.model;
    const retrain=!model || Math.floor(model.trainedAt/21_600_000)!==epoch;
    // Retry expensive training at most once per half-hour. Collection must
    // continue even if fitting the last window hits a worker resource limit.
    if(!model || (retrain && new Date(now).getUTCMinutes()%30<4)){
      phase='evaluation';
      const archived=await sql`select samples from capflare.history where recorded>now()-interval '60 days' order by id`;
      model=trainModel([...archived.flatMap(r=>r.samples),...archive,...pending],now);
    }
    for(const t of tokens) t.forecast=predict(model,t,now);
    const log=followSignals(history,tokens.sort((a,b)=>priority(b)-priority(a)),now,900);
    const radar=collectSetups(tokens,previous.radar,now);
    const counts={};
    const matching=tokens.filter(t=>matches(t));
    for(const t of matching) counts[t.stage]=(counts[t.stage]||0)+1;
    // Launch records have a smaller daily quota and no browser CORS. Process
    // at most one new candidate every six minutes on the trusted schedule.
    const launchCache=(previous.launchCache||[]).filter(x=>now-x.at<86_400_000);
    const next=matching.find(t=>t.chain==='solana' && t.age>=300_000 && t.age<86_400_000 &&
      (t.address.endsWith('pump')||t.dex==='pumpswap'||t.dex==='pumpfun') &&
      !launchCache.some(x=>x.mint===t.address));
    if(next && (!launchCache.length||now-launchCache[0].at>=355_000)){
      const context=await fetchLaunch(next.address);
      launchCache.unshift({mint:next.address,at:now,context});
    }
    const accumulated=(previous.accumulated||0)+archive.length;
    const summary={
      benchmarks:await benchmarks,checkpoints:signalHistory(log,now),
      version:2, phantom, searches, started:previous.started||now, asOf:now, scheduleMinutes:3,
      trends:Object.fromEntries(tokens.filter(t=>t.attention?.ranks?.length).slice(0,250)
        .map(t=>[t.id,{ranks:t.attention.ranks,boosted:!!t.boosted}])),
      setups:radar.report,scannedTokens:tokens.length, matching:matching.length,counts,
      sources:discovery.sources,warnings:[...discovery.warnings,...(report?.warnings||(!report?['Wallet feed unavailable']:[]))].slice(0,6),
      observations:accumulated+pending.length,active:pending.length,
      model, stats:stats(log,now), signals:log.slice(0,80).map(({image,...e})=>e),
      wallets:report?.wallets?.length||0, trades:report?.trades?.length||0,
      contexts:Object.fromEntries(launchCache.filter(x=>x.context).slice(0,80).map(x=>[x.mint,x.context])),
      walletFlow:Object.fromEntries(matching.filter(t=>t.wallet).slice(0,80).map(t=>[t.address,t.wallet])),
      stageStats:['Watch','Accelerating','Breakout'].map(stage=>({stage,...stats(log.filter(e=>e.stage===stage),now)}))
    };
    // Rank changes used to punch holes in the charts of quieter markets.
    // Save every reliable market in the directory, plus the wider scanner.
    const listed=currentListings(phantom,now);
    const marks=tokens.filter(t=>listed.has(t.id) || t.marketCap>=1000)
      .map(t=>({asset:t.id,stamp:t.priceAt??t.observedAt,price:t.price,cap:t.marketCap,
        pool:t.pairAddress,source:t.source}));
    // Use three spare GeckoTerminal requests per cycle for older chart points
    // preceding the first scanner quote. Never backfill outcomes or cap values.
    const checked=Object.fromEntries(Object.entries(previous.checked||{}).filter(([,until])=>Number(until)>now));
    const picks=backfillCandidates(tokens,matching,listed,checked);
    const older=(await Promise.all(picks.map(async t=>{
      const points=await fetchHistory(t,{hours:24,geckoOnly:true}).catch(()=>[]);
      checked[t.id]=now+(points.length?86_400_000:3_600_000);
      return points.filter(p=>!t.createdAt || p.time>=t.createdAt).map(p=>({
        asset:t.id,stamp:p.time,price:p.price,pool:t.pairAddress,source:'GeckoTerminal'}));
    }))).flat();
    const state={phantom,searches,radar:radar.state,started:summary.started,active:pending,model,accumulated,launchCache,checked,
      log:log.map(({image,...e})=>e),samples:tokens.map(t=>t.attention?.ranks?.length?
        {...sample(t),attention:{ranks:t.attention.ranks}}:sample(t)),wallets:tracker.serialize()};
    phase='persist';
    await sql.begin(async tx=>{
      if(older.length) await tx`insert into capflare.prices(asset,stamp,price,pool,source)
        select b.asset,b.stamp,b.price,b.pool,b.source from jsonb_to_recordset(${tx.json(older)}::jsonb)
        as b(asset text,stamp bigint,price double precision,pool text,source text)
        where b.stamp<coalesce((select min(p.stamp) from capflare.prices p where p.asset=b.asset and p.pool=b.pool),${now})-60000
        on conflict do nothing`;
      await tx`insert into capflare.prices(asset,stamp,price,cap,pool,source)
        select asset,stamp,price,cap,pool,source from jsonb_to_recordset(${tx.json(marks)}::jsonb)
        as marks(asset text,stamp bigint,price double precision,cap double precision,pool text,source text) on conflict do nothing`;
      await tx`delete from capflare.prices where stamp < ${now-90_000_000}`;
      if(archive.length) await tx`insert into capflare.history(samples) values(${tx.json(archive)})`;
      if(retrain) await tx`delete from capflare.history where recorded < now()-interval '60 days'`;
      await tx`update capflare.collector set scanned=to_timestamp(${now}/1000.0),completed=now(),successes=successes+1,
        failure=null,state=${tx.json(state)},report=${tx.json(summary)} where singleton`;
    });
    cached=null;
    return json({ok:true,quotes:tokens.length,active:pending.length});
  } catch(err) {
    console.error('Capflare failed at '+phase+' ('+String(err?.code||err?.name||'unknown').slice(0,40)+')');
    await sql`update capflare.collector set completed=now(),failure=${phase} where singleton`;
    return json({ok:false,phase},503);
  }
}

Deno.serve(async req=>{
  try{
    if(req.method==='GET') {
      const asset=new URL(req.url).searchParams.get('asset');
      if (asset===null) return await queryReport();
      if(!/^[a-z0-9-]{1,32}:[\w-]{12,128}$/.test(asset)) return json({error:'Invalid asset'},400);
      const points=await sql`select stamp,price,cap,pool,source from capflare.prices where asset=${asset}
        and stamp>=${Date.now()-86_400_000} order by stamp desc limit 800`;
      // The first three fields retain compatibility with installed clients.
      return json({asset,points:points.map(p=>[Number(p.stamp),p.price,p.cap,p.pool,p.source]).reverse()},200,{'Cache-Control':'public,max-age=45'});
    }
    if(req.method!=='POST') return json({error:'Method not allowed'},405);
    const ticket=req.headers.get('X-Capflare-Ticket')||'';
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ticket))
      return json({error:'Missing collector ticket'},403);
    return await run(ticket);
  }catch(err){
    console.error('Collector connection failed ('+String(err?.code||err?.name||'unknown').slice(0,40)+')');
    return json({error:'Collector unavailable'},503);
  }
});
