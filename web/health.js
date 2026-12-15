import {esc,fmt} from './ui.js';

export function ageLabel(age){
  if(!Number.isFinite(age)||age<0)return 'Time unavailable';
  const seconds=Math.floor(age/1000);
  return (seconds<60?seconds+'s':Math.floor(seconds/60)+'m')+' ago';
}

export function feedHealth(meta,monitor,now,failure){
  const {report}=monitor;
  const providers=['DEX Screener','GeckoTerminal','Jupiter','pumpdata.fun'];
  const feed=providers.map(name=>{
    const loaded=meta.sources?.includes(name);
    const partial=meta.warnings?.some(text=>text.startsWith(name)) || monitor.fastWarnings?.some(text=>text.startsWith(name));
    return [name,failure?'Last scan failed':!meta.sources?'Waiting':!loaded?'Unavailable':partial?'Limited':'Responded',loaded&&!partial&&!failure];
  });
  const recent=(at,max)=>at<=now && now-at<=max;
  const searches=report?.searches;
  const searchOK=recent(searches?.at,1200000);
  const ok=recent(report?.asOf,480000)&&!monitor.cloudError&&!report.failure;
  feed.push(['CoinGecko searches',searchOK?(searches.delayed?'Cached · ':'')+ageLabel(now-searches.at):'Unavailable',searchOK&&!searches.delayed],
    ['Cloud collector',report?.asOf?(ok?'':'Delayed · ')+ageLabel(now-report.asOf):'Waiting',ok]);
  const since=monitor.lastFast?ageLabel(now-monitor.lastFast):'';
  return `<div class="health-list">${feed.map(([name,value,good])=>`<div>${esc(name)}<span class="${good?'up':'warn'}">${esc(value)}</span></div>`).join('')}</div>
    <p>${meta.duration?'Last successful scan took '+fmt(meta.duration/1000)+'s. ':''}${monitor.fastFailed?'Priority request failed. Retrying automatically.':since?'Priority check '+since+' · '+monitor.fastCount+' of '+monitor.fastRequested+' prices returned.':''}</p>
    <p>Jupiter tracks five-minute trends, GeckoTerminal ranks pools and pumpdata.fun ranks net SOL inflows. CoinGecko ranks project searches over 24 hours. Arrows compare consecutive list positions. A missing rank means there is no current match in the sampled lists.</p>`;
}
