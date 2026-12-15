// Keep the same token and action even if a new scan reorders the rows.
export function rememberFocus(root) {
  const active=root.ownerDocument.activeElement;
  if(!active || !root.contains(active))return;
  const keys=active.getAttributeNames().filter(k=>k==='id'||k==='href'||k.startsWith('data-')&&k!=='data-inspected-time');
  const special=['.plot','summary'].find(s=>active.matches(s));
  if(!keys.length && !special)return;
  const selector=special || active.localName+keys.map(key=>'['+key+']').join('');
  const matches=()=>[...root.querySelectorAll(selector)].filter(el=>
    keys.every(key=>el.getAttribute(key)===active.getAttribute(key)));
  // A setup can have several buttons that open the same token.
  const index=matches().indexOf(active);
  return ()=>{
    if(active.isConnected)return;
    let replacement=matches()[index];
    if((!replacement || replacement.disabled) && active.matches('[data-zoom-by],[data-chart]'))replacement=root.querySelector('.plot');
    replacement?.focus({preventScroll:true});
  };
}

// Only move horizontally. scrollIntoView can also pull the whole page up on refresh.
export function revealTab(tab) {
  if(!tab)return;
  const strip=tab.parentElement;
  if(strip.scrollWidth<=strip.clientWidth)return;
  const bounds=strip.getBoundingClientRect(), item=tab.getBoundingClientRect();
  if(item.left<bounds.left)strip.scrollLeft+=item.left-bounds.left;
  else if(item.right>bounds.right)strip.scrollLeft+=item.right-bounds.right;
}

export function refreshView(root,update) {
  const restore=rememberFocus(root);
  const tabs=root.querySelector('.tabs');
  const selected=tabs?.querySelector('[aria-pressed=true]');
  const left=tabs?.scrollLeft ?? 0;
  const positions=['#leaders','.picks','.tablebox.ledger','.tablebox:not(.ledger)'].map(selector=>[selector,root.querySelector(selector)?.scrollLeft]);
  update();
  for(const [selector,x] of positions){
    const region=x && root.querySelector(selector);
    if(region)region.scrollLeft=x;
  }
  const next=root.querySelector('.tabs');
  if(next && next!==tabs){
    const tab=next.querySelector('[aria-pressed=true]');
    const key=['group','log','setupTab','discover'].find(k=>tab?.dataset[k]!==undefined);
    if(key && selected?.dataset[key]!==undefined)next.scrollLeft=left;
    if(!key || tab.dataset[key]!==selected?.dataset[key])revealTab(tab);
  }
  restore?.();
}
