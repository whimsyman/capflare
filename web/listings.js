// Phantom's token pages and CAIP-19 identifiers, as listed on phantom.com/explore.
// https://docs.phantom.com/phantom-deeplinks/other-methods/fungible
export const chains = new Map([
  ['solana', ['solana', 'solana:101']], ['ethereum', ['ethereum', 'eip155:1']],
  ['base', ['base', 'eip155:8453']], ['bsc', ['bnb', 'eip155:56']],
  ['polygon', ['polygon', 'eip155:137']], ['hyperevm', ['hyperevm', 'eip155:999']],
  ['robinhood', ['robinhood', 'eip155:4663']], ['arc', ['arc', 'eip155:5042']]
]);
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function solanaAddress(text) {
  if (typeof text !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) return false;
  let n = 0n;
  for (const c of text) n = n * 58n + BigInt(alphabet.indexOf(c));
  const zeroBytes = text.match(/^1*/)[0].length;
  return zeroBytes + (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) === 32;
}

// A supported network or a well-formed link is not evidence of a listing.
// Match exact token links actually seen on Phantom Explore.
const slugs = new Map([...chains].map(([chain,[slug]])=>[slug,chain]));
const valid = (chain,address) => chains.has(chain) && (chain==='solana' ?
  solanaAddress(address) : /^0x[0-9a-f]{40}$/i.test(address));

export function listingIds(html) {
  const ids=new Set();
  for(const [,slug,address] of html.matchAll(/<a\b[^>]*?\shref=["']\/tokens\/([a-z]+)\/([a-zA-Z0-9]+)\/?["']/gi)) {
    const chain=slugs.get(slug);
    if(valid(chain,address)) ids.add(chain+':'+(chain==='solana'?address:address.toLowerCase()));
  }
  return [...ids];
}

export function currentListings(catalog, now=Date.now()) {
  if(!Array.isArray(catalog?.ids) || !Number.isSafeInteger(catalog.at) ||
    catalog.at>now+30_000 || now-catalog.at>45*60_000)return new Set();
  return new Set(catalog.ids.slice(0,1200).filter(id=>{
    if(typeof id!=='string')return false;
    const [chain,address,extra]=id.split(':');
    return extra===undefined && valid(chain,address);
  }));
}

export function listingTokens(ids) {
  return Array.from(ids,id=>{
    const [chain,address]=id.split(':');
    return {chain,address};
  });
}
