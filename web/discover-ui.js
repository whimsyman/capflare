import {freshRanks,researchLinks} from './attention.js';
import {searchRank} from './search-rank.js';
import {esc,icon,avatar,price,percent,short,fmt,dateTime,chainName} from './ui.js';

const sectionNames={markets:'Emerging',active:'Repeat buying',trends:'Public trends',history:'Outcomes'};
const moved=r=>r.previousRank!=null && r.at-r.previousAt>=30000?r.previousRank-r.rank:null;
const stage=t=>t.discovery?.stage;
const compare=(a,b)=>b.t.discovery.score-a.t.discovery.score || b.t.volume.m5-a.t.volume.m5 || a.t.id.localeCompare(b.t.id);
const description={
  Sustained:'Buying persisted across separate five-minute windows with broader activity or deeper liquidity.',
  Building:'Repeated buying and faster volume. Confirmation over a full five-minute window is still developing.',
  Watching:'Early activity. More evidence is needed before this market can qualify.',
  Extended:'The price has already moved beyond the early range.',
  Excluded:'The latest reading failed one or more discovery checks.'
};

export function attentionRows(t,report,now){
  return [searchRank(t,report,now),...freshRanks(t,now)].filter(Boolean);
}
function rankLabel(r){
  const change=moved(r);
  const title=r.source+' · '+r.window+' · '+dateTime(r.at)+(change==null?'':' · Previously #'+r.previousRank+' at '+dateTime(r.previousAt));
  return `<span class="trend-rank" title="${esc(title)}">${esc(r.source)} <b>#${r.rank}</b>${change?
    `<em class="${change>0?'up':'negative'}" aria-label="${change>0?'up':'down'} ${Math.abs(change)} places">${change>0?'↑':'↓'}${Math.abs(change)}</em>`:''}</span>`;
}

export function discoveryList(tokens,report,now=Date.now()){
  const annotated=tokens.filter(t=>t.discovery).map(t=>({t,ranks:attentionRows(t,report,now)}));
  const markets=annotated.filter(({t})=>t.discovery.eligible || (stage(t)==='Watching' && t.discovery.score>0))
    .sort(compare);
  const active=markets.filter(({t})=>t.discovery.eligible);
  const trends=annotated.filter(row=>row.ranks.length).map(row=>({...row,
    climbing:row.ranks.some(r=>moved(r)>0),
    best:Math.min(...row.ranks.map(r=>r.rank))
  })).sort((a,b)=>Number(!!a.t.boosted)-Number(!!b.t.boosted)||
    b.ranks.length-a.ranks.length||Number(b.climbing)-Number(a.climbing)||a.best-b.best||compare(a,b));
  return {markets,active,trends};
}

function evidence(t){
  const d=t.discovery;
  const width=d.score;
  return `<span class="discovery-score ${esc(d.stage)}" title="${esc(description[d.stage])}">
    <span><b>${width}</b> ${esc(d.stage)}</span><i><i style="width:${width}%"></i></i></span>`;
}

function market({t,ranks},star,trending){
  const d=t.discovery;
  const reason=d.stage==='Excluded'||d.stage==='Extended'?d.warnings[0]:d.reasons[0]||d.warnings[0];
  const stageInfo=d.eligible?d.reasons[0]:d.warnings[0];
  const label=trending?ranks.map(rankLabel).join(''):esc(reason);
  const detail=trending?stageInfo:d.reasons[1]||(!d.eligible&&stageInfo!==reason?stageInfo:'');
  return `<div class="discovery-item">
    ${star(t)}
    <button data-open="${esc(t.id)}" class="discovery-open" title="${esc(t.name)} · ${esc(t.address)}">
      <span class="discovery-token">${avatar(t)}<span><strong dir="auto">${esc(t.symbol)}</strong><small>${esc(chainName(t.chain))} · ${short(t.address)}</small></span></span>
      <span class="discovery-price"><b>${price(t.price)}</b><small>${percent(t.change.m5)} · 5m</small></span>
      ${evidence(t)}
      <span class="discovery-reason"><span>${label}</span>${detail?`<small>${esc(detail)}</small>`:''}${t.boosted?'<small class="warn">Paid promotion</small>':''}</span>
      ${icon('right',15)}
    </button>
  </div>`;
}

function resultsPage(report,now){
  const history=report?.setups?.discovery;
  if(!history?.length)return '<p class="notice">Waiting for the first discovery report from the collector.</p>';
  return `<div class="discovery-history">
    <h2>After the first signal</h2>
    <p>All markets · ${dateTime(report.asOf)}${now-report.asOf>480000?' · Collector delayed':''}. Each contract enters once per stage per 24 hours. Both stages can include the same token.</p>
    ${history.map(group=>`<section><h3>${esc(group.stage)} <small>${group.count} signals</small></h3>
      <div class="outcome-grid">${group.results.map(r=>`<div>
        <small>${r.minutes<60?r.minutes+'m':r.minutes/60+'h'} median</small>
        <strong>${r.median==null?'—':percent(100*r.median)}</strong>
        <span>${r.n} of ${r.elapsed} priced</span>
        <span>${r.n? r.up+' higher · '+(r.n-r.up)+' flat or lower':'Waiting for prices'}</span>
      </div>`).join('')}</div></section>`).join('')}
    <p>Outcomes use the first price from the original pool and source within five minutes after each checkpoint. Missing prices stay in the coverage count. Medians require 20 priced observations and at least 85% coverage. Returns exclude costs.</p>
    <p>Up to 2,400 entries over 14 days. Historical outcomes cannot establish future returns.</p>
  </div>`;
}

function attentionPanel(list,report,now){
  const top=list.trends.filter(row=>row.ranks.some(r=>r.source==='CoinGecko')).sort((a,b)=>a.ranks[0].rank-b.ranks[0].rank);
  const up=list.trends.filter(row=>row.climbing&&!row.t.boosted);
  const search=report?.searches;
  const ready=search?.at<=now && now-search.at<=1200000;
  return `<aside class="discovery-aside">
    <section><header>${icon('search',16)} Trending searches</header>
      <p>CoinGecko · 24h${ready?' · '+dateTime(search.at):' · unavailable'}</p>
      ${top.slice(0,5).map(({t,ranks})=>`<button data-open="${esc(t.id)}" title="${esc(t.address)}">
        <small>#${ranks[0].rank}</small>${avatar(t)}<span dir="auto">${esc(t.symbol)}</span><small>${esc(chainName(t.chain))}</small>
      </button>`).join('')||'<p>'+(ready?'No matching contracts in this view.':'Waiting for a recent search list.')+'</p>'}
      ${top.length?'<p>Search rank covers the project across networks.</p>':''}
    </section>
    <section><header>${icon('trend',17)} Climbing the lists</header>
      ${up.slice(0,5).map(({t,ranks})=>`<button data-open="${esc(t.id)}" title="${esc(chainName(t.chain))} · ${esc(t.address)}">
        ${avatar(t)}<span dir="auto">${esc(t.symbol)}</span>${rankLabel(ranks.find(r=>moved(r)>0))}
      </button>`).join('')||'<p>No comparable upward moves yet. Rank changes need two readings on the same list.</p>'}
      <button class="source-link" data-do="feed">View sources ${icon('arrow',14)}</button>
    </section>
  </aside>`;
}

export function discoverPage({list,tab,report,limit,star,more,empty,now}){
  const rows=list[tab]||[];
  const titles={
    markets:'Ranked by repeat buying, volume growth, participation and pool depth. Watching means the signal is still unconfirmed.',
    active:'Building requires repeated demand. Sustained also requires separate five-minute windows and growth in participation or liquidity.',
    trends:'Project searches and trading lists, including markets that fail the risk checks. Paid promotions appear last. Arrows show movement within one list.'
  };
  const controls=`<div class="discovery-tools"><div class="tabs">${Object.entries(sectionNames).map(([id,label])=>
    `<button class="tab" data-discover="${id}" aria-pressed="${id===tab}">${label}${list[id]?` <span class="counter">${list[id].length}</span>`:''}</button>`).join('')}</div>
    <button class="btn" data-do="discoveryAlerts">${icon('bell',15)} Discovery alerts</button></div>`;
  if(tab==='history')return {controls,results:resultsPage(report,now)};
  const panel=rows.length?`<div class="discovery-list">${rows.slice(0,limit).map(row=>market(row,star,tab==='trends')).join('')}</div>${more(rows.length)}`:
    empty('pulse',tab==='trends'?'No recent rank data':tab==='active'?'No repeated demand':'No early candidates',
      tab==='trends'?'Coverage varies by network and source.':'The scanner will keep checking for fresh activity and sufficient liquidity.',
      `<button class="btn" data-discover="${tab==='trends'?'markets':'trends'}">${tab==='trends'?'View emerging markets':'View public trends'}</button>`);
  const results=`<div class="discovery-layout">
    <section><div class="discovery-title"><h2>${esc(sectionNames[tab])} <button class="hint" data-do="method" aria-label="How discovery works">${icon('info',15)}</button></h2>
      <p>${titles[tab]}</p></div>${panel}</section>
    ${attentionPanel(list,report,now)}</div>`;
  return {controls,results};
}

export function discoveryDetail(t,report,now=Date.now()){
  const d=t.discovery;
  if(!d)return '';
  const ranks=attentionRows(t,report,now);
  const links=researchLinks(t);
  const search=ranks.find(r=>r.source==='CoinGecko');
  if(search && !links.some(link=>link.label==='CoinGecko'))links.push({label:'CoinGecko',url:'https://www.coingecko.com/en/coins/'+search.coin});
  const available=links.filter(link=>globalThis.location?.protocol!=='capflare:' || link.label==='CoinGecko');
  return `<div class="discovery-detail">
    <section><div class="split"><h3>Discovery</h3>${evidence(t)}</div>
      <p>${esc(description[d.stage])}</p>
      ${d.reasons.slice(0,3).map(reason=>`<div class="driver">${icon('check',14)}${esc(reason)}</div>`).join('')}
      ${d.warnings.length?`<p class="warn">${d.warnings.slice(0,2).map(esc).join(' · ')}</p>`:''}
      <details class="discovery-explain"><summary>Score breakdown · ${d.samples} ${d.samples===1?'reading':'readings over '+fmt(d.span/60000)+'m'}</summary>
        ${d.parts.map(([label,points,max])=>`<div class="part"><span>${esc(label)}</span><span class="bar"><i style="width:${100*points/max}%"></i></span><b>${points} / ${max}</b></div>`).join('')}
        <p>Risk and stage limits deduct ${d.penalty} points. Scores measure current evidence and give no probability of a gain.</p>
        ${d.warnings.slice(2).map(reason=>`<p>${esc(reason)}</p>`).join('')}
      </details>
    </section>
    <section><h3>Public attention</h3>
      ${ranks.map(r=>`<div class="discovery-rankline">${rankLabel(r)}<small>${r.window} · ${dateTime(r.at)}</small></div>`).join('')||'<p>No recent matching trend data for this contract.</p>'}
      ${t.boosted?'<p class="warn">Paid promotion detected. Trend points withheld.</p>':''}
      ${available.length?`<div class="discovery-links">${available.map(link=>`<a href="${esc(link.url)}" target="_blank" rel="noreferrer noopener">${esc(link.label)} ${icon('outward',13)}</a>`).join('')}</div><p class="fine">External profiles can be supplied by the project. Verify the contract independently.</p>`:''}
      ${ranks.length?'<p class="fine">CoinGecko tracks project searches. Trading lists reflect market activity and can be influenced by promotion.</p>':''}
    </section></div>`;
}
