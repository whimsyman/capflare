// Keep the full CoinGecko platform directory off individual devices.
// Search ranks describe attention to a project across chains, not trade flow.
import {parseTokenId} from '../../../web/listings.js';

const platforms = new Map([
  ['solana','solana'], ['ethereum','ethereum'], ['base','base'],
  ['binance-smart-chain','bsc'], ['polygon-pos','polygon']
]);
const minute=60000;
const base='https://api.coingecko.com/api/v3/';

export function joinSearches(trending, directory, at, previous) {
  if (!Array.isArray(trending?.coins) || !trending.coins.length || !Array.isArray(directory) || !directory.length)
    throw Error('Incomplete search coverage');
  const ranks=new Map();
  for(const [index,entry] of trending.coins.slice(0,15).entries()) {
    const id=entry?.item?.id;
    if(typeof id==='string' && /^[a-z0-9_-]{1,100}$/.test(id) && !ranks.has(id)) ranks.set(id,index+1);
  }
  if(!ranks.size)throw Error('Empty search list');
  const byId={};
  for(const coin of directory) {
    const rank=ranks.get(coin?.id);
    if(!rank)continue;
    for(const [platform,chain] of platforms){
      const contract=coin.platforms?.[platform];
      if(typeof contract!=='string')continue;
      const token=parseTokenId(chain+':'+contract);
      if(!token)continue;
      const prior=previous?.byId?.[token.id];
      const compare=prior?.coin===coin.id && at>previous.at && at-previous.at<=30*minute;
      // Withhold a contract if the directory assigns it to two projects.
      if(Object.hasOwn(byId,token.id))byId[token.id]=null;
      else byId[token.id]={coin:coin.id,rank,previousRank:compare?prior.rank:null,previousAt:compare?previous.at:null};
    }
  }
  return {at,byId:Object.fromEntries(Object.entries(byId).filter(([,row])=>row))};
}

export async function refreshSearches(previous,now=Date.now()) {
  if(previous?.at<=now && now-previous.at<12*minute)return previous;
  const signal=AbortSignal.timeout(6500);
  async function read(path){
    const r=await fetch(base+path,{signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
    if(!r.ok)throw Error('Search data unavailable');
    return r.json();
  }
  try {
    const trending=await read('search/trending');
    const directory=await read('coins/list?include_platform=true');
    return joinSearches(trending,directory,now,previous);
  } catch {
    // On a failed refresh, keep the prior timestamp, never an invented rank.
    return previous?.at<=now && now-previous.at<=20*minute?{...previous,delayed:true}:null;
  }
}
