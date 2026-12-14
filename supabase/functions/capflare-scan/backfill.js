import {nameMatches} from '../../../web/contracts.js';

// Reserve one of the existing three requests for a new, ambiguous listing.
// Capitalization limits for scoring must not also decide which market gets
// price history. Keep at least one non-Solana candidate where available.
export function backfillCandidates(tokens,matching,listed,checked) {
  const available=t=>t.pairAddress && Number.isFinite(t.age) && t.age>600_000 && !checked[t.id];
  const directory=tokens.filter(t=>listed.has(t.id));
  const names=nameMatches(directory);
  const ambiguous=directory.filter(t=>available(t) && t.age<86_400_000 && names.has(t.id) &&
    t.liquidity>=3000 && t.volume.h1>0).sort((a,b)=>b.volume.h1-a.volume.h1);
  const liquid=matching.filter(t=>available(t) && (t.age<86_400_000 || t.eligible))
    .sort((a,b)=>b.volume.h1-a.volume.h1);
  const picks=[ambiguous[0],liquid.find(t=>t.chain!=='solana'),...liquid].filter(Boolean);
  return [...new Map(picks.map(t=>[t.id,t])).values()].slice(0,3);
}
