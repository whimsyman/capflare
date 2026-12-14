import {solanaAddress,chains} from './listings.js';
import {isFreshQuote,comparison} from './freshness.js';
import {chainName,esc,price,pct} from './ui.js';

export function scanScope(tokens, listed, phantomOnly, now=Date.now()) {
  const fresh=[], visible=[];
  let conflicts=0;
  for(const t of tokens) {
    if(!isFreshQuote(t,now))continue;
    fresh.push(t);
    if(phantomOnly && !listed(t,now))continue;
    if(comparison(t,now)?.conflict) { conflicts++; continue; }
    visible.push(t);
  }
  return {fresh,visible,conflicts};
}

// A full mint must never resolve to a similar symbol or a mint of different case.
// EVM addresses can refer to different assets on different chains.
export function findTokens(tokens, input) {
  const address=input.trim(), term=address.toLowerCase();
  const solana=solanaAddress(address), evm=/^0x[0-9a-fA-F]{40}$/.test(address);
  const items=tokens.filter(t=>solana ? t.chain==='solana' && t.address===address :
    evm ? t.chain!=='solana' && t.address.toLowerCase()===term :
    [t.symbol,t.name,t.chain,chainName(t.chain)].some(s=>s?.toLowerCase().includes(term)) ||
      (t.chain==='solana'?t.address.includes(address):t.address.toLowerCase().includes(term)));
  const networks=evm?[...chains.keys()].filter(c=>c!=='solana' && !items.some(t=>t.chain===c)):[];
  return {items,solana,networks,available:solana?!items.length:networks.length>0};
}

export function quoteInfo(t,listed,now=Date.now()){
  const check=comparison(t,now);
  const at=t.priceAt??t.observedAt;
  const time=ms=>new Date(ms).toLocaleTimeString();
  const link=listed?'Listed on Phantom Explore':'Outside this Phantom Explore sample';
  const reference=check?`<span class="${check.conflict?'warn':''}">${esc(check.source)} ${price(check.price)} at ${time(check.at)} · Main quote ${pct(check.gap)} vs. ${esc(check.source)}</span>`:'';
  return `<div class="quote-info"><div><strong>${esc(t.source)}</strong><span>USD · ${t.source==='Jupiter'?'Updated':'Sampled'} ${time(at)}</span>
    <span class="quote-identity">${link}</span></div>
    ${check?.conflict?'<b class="warn">Prices differ by 10% or more. Excluded from rankings and alerts.</b>':''}
    <details class="quote-more"${check?.conflict?' open':''}><summary>Contract &amp; sources${check?' · '+pct(check.gap)+' vs. '+esc(check.source):''}</summary>
      ${reference}<span>${esc(chainName(t.chain))} contract</span><code dir="ltr">${esc(t.address)}</code>
      ${t.pairAddress?'<span>Trading pool</span><code dir="ltr">'+esc(t.pairAddress)+'</code>':''}
    </details></div>`;
}
