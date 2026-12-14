import {listingIds,currentListings} from '../../../web/listings.js';

// Fixed public directory pages only. Never send private watchlists to Phantom.
// Refresh across clients at most once per collector interval, independent of quotes.
const pages=['solana','solana/page/2','ethereum','base','bnb'];
export async function refreshListings(previous, now=Date.now()) {
  if(currentListings(previous,now).size && now-previous.at<9*60_000)return previous;
  const groups=await Promise.all(pages.map(async page=>{
    try {
      const response=await fetch('https://phantom.com/explore/'+page,{
        redirect:'error',credentials:'omit',signal:AbortSignal.timeout(6000)
      });
      if(!response.ok)return [];
      const html=await response.text();
      return listingIds(html).slice(0,210);
    } catch { return []; }
  }));
  const ids=[...new Set(groups.flat())];
  // Never give an old snapshot a new timestamp during an outage.
  if(!ids.length)return currentListings(previous,now).size?previous:null;
  return {at:now,ids,partial:groups.some(group=>!group.length)};
}
