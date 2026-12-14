import test from 'node:test';
import assert from 'node:assert/strict';
import {refreshView,rememberFocus,revealTab} from '../web/view.js';

test('refresh keeps the same action on the same setup when rankings move',()=>{
  let focused;
  function button(id){
    return {
      localName:'button',isConnected:true,matches:()=>false,
      getAttributeNames:()=>['data-open','aria-pressed'],getAttribute:()=>id,
      focus(options){focused=this;assert.equal(options.preventScroll,true);}
    };
  }
  const active=button('solana:first');
  let buttons=[button('solana:first'),active,button('solana:other')];
  const root={
    ownerDocument:{activeElement:active},contains:el=>buttons.includes(el),
    querySelectorAll:s=>s==='button[data-open]'?buttons:[]
  };
  const restore=rememberFocus(root);
  active.isConnected=false;
  buttons=[button('solana:other'),button('solana:first'),button('solana:first')];
  restore();
  assert.equal(focused,buttons[2]);
  focused=null;
  buttons=[button('solana:other')];
  restore();
  assert.equal(focused,null);
});

test('chart focus follows the new SVG even when its inspected quote changes',()=>{
  let focused;
  function graph(time){
    return {localName:'svg',isConnected:true,matches:s=>s==='.plot',
      getAttributeNames:()=>['data-inspected-time','aria-label'],getAttribute:()=>time,
      focus(){focused=this;}};
  }
  const active=graph('1000'),next=graph('1010');
  const root={ownerDocument:{activeElement:active},contains:el=>el===active,
    querySelectorAll:s=>s==='.plot'?[active.isConnected?active:next]:[]};
  const restore=rememberFocus(root);
  active.isConnected=false;
  restore();
  assert.equal(focused,next);
});

function strip(log,offset,left){
  const tabs={
    scrollWidth:520,clientWidth:300,scrollLeft:left,
    getBoundingClientRect:()=>({left:0,right:300}),querySelector:()=>selected
  };
  const selected={dataset:{log},parentElement:tabs,
    getBoundingClientRect:()=>({left:offset-tabs.scrollLeft,right:offset+80-tabs.scrollLeft})};
  return tabs;
}

test('refresh keeps a manually scrolled tab strip and ledger, selection reveals a clipped tab',()=>{
  let tabs=strip('lab',0,150), ledger={scrollLeft:417};
  const root={ownerDocument:{activeElement:null},
    querySelector:s=>s==='.tabs'?tabs:s==='.tablebox.ledger'?ledger:null};
  refreshView(root,()=>{tabs=strip('lab',0,0);ledger={scrollLeft:0};});
  assert.equal(tabs.scrollLeft,150);
  assert.equal(ledger.scrollLeft,417);
  refreshView(root,()=>{tabs=strip('device',420,0);});
  assert.equal(tabs.scrollLeft,200);
  refreshView(root,()=>{tabs=strip('lab',0,0);});
  assert.equal(tabs.scrollLeft,0);
  tabs=strip('setups',170,100);
  revealTab(tabs.querySelector());
  assert.equal(tabs.scrollLeft,100);
});
