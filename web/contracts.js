// Group for comparison only. Every market retains its own chain + address.
export const fold=value=>value?.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
export const nameKey=t=>JSON.stringify([t.chain,fold(t.name),fold(t.symbol)]);
// A preference can only hide other contracts. Never fall back to one of
// them when the chosen token is missing, stale or outside the user's filters.
export function matchesChoice(t,choices){
  const id=choices.get(nameKey(t));
  return !id || t.id===id;
}
export function nameMatches(rows,order=new Map()) {
  const groups=new Map(), matches=new Map();
  for(const t of rows){
    if(!t.name || !t.symbol)continue;
    const key=nameKey(t);
    if(!groups.has(key))groups.set(key,new Map());
    groups.get(key).set(t.id,t);
  }
  for(const group of groups.values()){
    if(group.size<2)continue;
    const sorted=[...group.values()].sort((a,b)=>directoryOrder(a,b,order));
    for(const t of sorted)matches.set(t.id,sorted);
  }
  return matches;
}

export function directoryOrder(a,b,order){
  return (order.get(a.id)??Infinity)-(order.get(b.id)??Infinity) ||
    (b.marketCap||0)-(a.marketCap||0) || (b.liquidity||0)-(a.liquidity||0) || a.id.localeCompare(b.id);
}
