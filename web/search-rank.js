import {parseTokenId} from './listings.js';

export function searchRank(t, report, now=Date.now()){
  const snapshot=report?.searches;
  const at=snapshot?.at;
  const row=snapshot?.byId?.[t.id];
  const valid=n=>Number.isInteger(n)&&n>0&&n<=15;
  if(!row || !valid(row.rank) || !Number.isSafeInteger(at) || at>now || now-at>1200000 ||
    !/^[a-z0-9_-]{1,100}$/.test(row.coin) || parseTokenId(t.id)?.address!==t.address ||
    t.id!==t.chain+':'+t.address)return null;
  const comparable=valid(row.previousRank) && Number.isSafeInteger(row.previousAt) &&
    row.previousAt<at && at-row.previousAt<=1800000;
  return {source:'CoinGecko',window:'24h',rank:row.rank,at,coin:row.coin,
    previousRank:comparable?row.previousRank:null,previousAt:comparable?row.previousAt:null};
}
export function trendingTokens(report,now=Date.now()){
  return Object.keys(report?.searches?.byId||{}).map(parseTokenId).filter(t=>t && searchRank(t,report,now));
}
