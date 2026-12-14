import {ageText, avatar, chainName, dateTime, esc, fmt, icon, pct, price, short} from './ui.js'
import {labelStage} from './outcomes.js'

const START = 10_000
const KEY = 'capflare.paper.v1'
const FRESH = 90_000
const MAX_OPEN = 12
const MAX_TRADES = 1000
const defaults = {size:100, stop:15, target:50, trail:0, fee:1, slip:1, note:''}
const finite = Number.isFinite
const positive = x => finite(x) && x>0
const cents = n => Math.round(n*100)/100
const validPrice = p => finite(p) && p>=1e-30 && p<=1e18
const validId = id => typeof id==='string' && /^[a-z0-9-]{1,32}:[\w-]{12,128}$/.test(id)
const fresh = (q,now) => q && validId(q.id) && validPrice(q.price) &&
  Number.isSafeInteger(q.observedAt) && q.observedAt>0 && q.observedAt<=now && now-q.observedAt<=FRESH
const asset = id => {
  const [chain,address]=id.split(':')
  return {id,chain,address}
}
const clean = (s,n) => String(s??'').replace(/[\x00-\x1F\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,n)
const ensure = (ok,message) => { if (!ok) throw new Error(message) }
const reasons=['Stop loss','Take profit','Trailing stop','Manual']

// Size is the full cash debit. Deduct the buy fee from the budget, then
// apply adverse slippage to each fill. Value open positions net of exit costs.
const quantity = p => p.size*(1-p.fee/100)/(p.entry*(1+p.slip/100))
const valueAt = (p,mark) => cents(quantity(p)*mark*(1-p.slip/100)*(1-p.fee/100))
const profit = p => cents(valueAt(p,p.mark)-p.size)
export function paperTotals(book) {
  let committed=0, openPnl=0, realized=0, wins=0, closed=0
  for(const p of book) {
    const pnl=profit(p)
    if(p.reason) {
      closed++
      realized+=pnl
      wins+=Number(pnl>0)
    } else {
      committed+=p.size
      openPnl+=pnl
    }
  }
  return {cash:cents(START+realized-committed), equity:cents(START+realized+openPnl),
    openPnl:cents(openPnl), realized:cents(realized), wins, closed}
}

function settings(input) {
  const {size,stop,target,trail,fee,slip,note}=input
  ensure(positive(size)&&size>=1&&size<=1e12&&size===cents(size),'Use a size of at least $1 with up to two decimals.')
  for(const [name,n,max] of [['Stop',stop,99.99],['Target',target,100_000],['Trail',trail,99.99],
    ['Fee',fee,25],['Slippage',slip,25]]) {
    ensure(finite(n)&&n>=0&&n<=max&&cents(n)===n,name+' must be 0–'+max+'% with up to two decimals.')
  }
  return {size,stop,target,trail,fee,slip,note:clean(note,200)}
}

export function paperLevels(p) {
  const stop=p.stop ? p.entry*(10000-Math.round(p.stop*100))/10000 : null
  const target=p.target ? p.entry*(10000+Math.round(p.target*100))/10000 : null
  const trail=p.trail ? p.high*(10000-Math.round(p.trail*100))/10000 : null
  return {stop,target,trail}
}

// Compare unadjusted quotes to trigger levels and settle at the first
// observed price through the level. A gap can produce a much larger loss.
function triggered(p) {
  const {stop,target,trail}=paperLevels(p)
  const epsilon=Number.EPSILON*p.mark*2
  if(target && p.mark+epsilon>=target) return 'Take profit'
  if(trail && trail>(stop||0) && p.mark-epsilon<=trail) return 'Trailing stop'
  if(stop && p.mark-epsilon<=stop) return 'Stop loss'
  return null
}

export function paperBuy(book,q,input,now=Date.now()) {
  ensure(fresh(q,now),'Wait for a fresh quote before opening a trade.')
  const opts=settings({...defaults,...input})
  ensure(opts.size<=paperTotals(book).cash,'Size exceeds available virtual cash.')
  ensure(!book.some(p=>p.id===q.id&&!p.reason),'This position is already open.')
  ensure(book.filter(p=>!p.reason).length<MAX_OPEN,'Close a position before opening another.')
  ensure(book.length<MAX_TRADES,'Journal full. Export it before resetting the simulation.')
  return [{...opts,id:q.id,symbol:clean(q.symbol,32)||short(asset(q.id).address),
    stage:clean(q.stage,32),opened:now,entryAt:q.observedAt,last:q.observedAt,
    entry:q.price,mark:q.price,high:q.price,low:q.price},...book]
}

export function paperMark(book,quotes,now=Date.now()) {
  const lookup=new Map()
  for(const q of quotes) {
    if(fresh(q,now) && q.observedAt>(lookup.get(q.id)?.observedAt||0)) lookup.set(q.id,q)
  }
  return book.map(p=>{
    const q=lookup.get(p.id)
    if(p.reason || !q || q.observedAt<=Math.max(p.last,p.opened)) return p
    const next={...p,mark:q.price,last:q.observedAt,high:Math.max(p.high,q.price),low:Math.min(p.low,q.price)}
    const reason=triggered(next)
    return reason ? {...next,reason,closed:q.observedAt} : next
  })
}

export function paperEdit(p,input) {
  const next={...p,...settings({...p,stop:input.stop,target:input.target,trail:input.trail,note:input.note})}
  ensure(!p.reason && !triggered(next),'That level is already crossed. Adjust it or close the position.')
  return next
}

export function paperClose(p,q,now=Date.now()) {
  ensure(!p.reason && fresh(q,now) && q.id===p.id && q.observedAt===p.last && q.price===p.mark,
    'Wait for a fresh matching quote to close this position.')
  return {...p,closed:now,reason:'Manual'}
}

export function decodeBook(raw) {
  if(raw==null) return []
  const data=JSON.parse(raw)
  const invalid='The saved simulation has invalid records.'
  ensure(data?.version===1 && Array.isArray(data.trades) && data.trades.length<=MAX_TRADES,invalid)
  const active=new Set()
  const book=data.trades.map(r=>{
    ensure(validId(r?.id)&&typeof r.symbol==='string'&&typeof r.note==='string',invalid)
    const {id,entry,mark,high,low,entryAt,opened,last}=r
    ensure([entry,mark,high,low].every(validPrice) && low<=Math.min(entry,mark) && high>=Math.max(entry,mark),invalid)
    ensure([entryAt,opened,last].every(n=>Number.isSafeInteger(n)&&n>0&&n<8.64e15)
      && entryAt<=opened && opened-entryAt<=FRESH && last>=entryAt,invalid)
    const p={...settings(r),id,symbol:clean(r.symbol,32),stage:clean(r.stage,32),entry,mark,high,low,entryAt,opened,last}
    if(r.reason!=null) {
      ensure(reasons.includes(r.reason)&&Number.isSafeInteger(r.closed)&&r.closed>=Math.max(last,opened)&&r.closed<8.64e15,invalid)
      return {...p,reason:r.reason,closed:r.closed}
    }
    ensure(!active.has(id)&&!triggered(p),invalid)
    active.add(id)
    return p
  })
  ensure(active.size<=MAX_OPEN&&paperTotals(book).cash>=0,invalid)
  return book
}

const usd = n => n.toLocaleString('en-US',{style:'currency',currency:'USD'})
const signed = n => (n>0?'+':'')+usd(n)
const tone = n => n>0?'up':n<0?'negative':''
const textPnl = p => '<strong class="'+tone(profit(p))+'">'+signed(profit(p))+'</strong><small>'+pct(100*profit(p)/p.size)+'</small>'
const metric = (name,value,cls='') => '<div><small>'+name+'</small><strong class="'+cls+'">'+value+'</strong></div>'
const delay = (when,now) => esc(ageText(Math.max(0,now-when)))+' ago'
const quoteLabel = q => '<b dir="auto">'+esc(q.symbol)+'</b><small>'+esc(chainName(asset(q.id).chain))+' · '+short(asset(q.id).address)+'</small>'
const tag = (q,live) => '<div class="pp-asset">'+avatar({...asset(q.id),symbol:q.symbol,image:live?.image})+'<div>'+quoteLabel(q)+'</div></div>'
const button = (action,value,label,cls='') => '<button type="button" class="btn '+cls+'" data-paper-'+action+'="'+esc(value)+'">'+label+'</button>'

function positionRow(p,i,q,now) {
  const stale=!fresh(q,now) || q.observedAt!==p.last
  const levels=paperLevels(p)
  const rule=(key,name)=>levels[key] ? '<span>'+name+' '+price(levels[key])+'</span>' : ''
  return '<div class="pp-position"><div class="pp-posline">'+
    '<button data-paper-token="'+esc(p.id)+'">'+tag(p,q)+'</button>'+
    metric('Size',usd(p.size))+metric('Entry',price(p.entry))+metric(stale?'Last · stale':'Mark',price(p.mark),stale?'warn':'')+
    '<div class="pp-result">'+textPnl(p)+'</div>'+
    '<div class="pp-controls">'+button('edit',i,'Edit')+button('close',i,'Close','pp-sell')+'</div></div>'+
    '<div class="pp-rules">'+(rule('stop','Stop')+rule('target','Target')+rule('trail','Trail')||'No automatic exits')+
    '<span>High '+price(p.high)+'</span><span>Quote '+delay(p.last,now)+'</span></div>'+
    (p.note?'<p>'+esc(p.note)+'</p>':'')+'</div>'
}

function candidateRow(t) {
  return '<button type="button" class="pp-candidate" data-paper-order="'+esc(t.id)+'">'+tag(t,t)+
    '<span class="stage '+esc(t.stage)+'">'+esc(labelStage(t.stage))+'</span><b>'+price(t.price)+'</b>'+icon('right',15)+'</button>'
}

function journalRow(p,i) {
  return '<button class="pp-journal-row" data-paper-review="'+i+'">'+tag(p)+
    metric('Closed',esc(dateTime(p.closed)))+metric('Exit',esc(p.reason))+
    metric('Quote',price(p.mark))+'<div class="pp-result">'+textPnl(p)+'</div>'+icon('right',15)+'</button>'
}

function receipt(p) {
  return '<div class="pp-receipt">'+tag(p)+'<div class="pp-result">'+textPnl(p)+'</div></div>'+
    '<div class="pp-check">'+metric('Size',usd(p.size))+metric('Modeled proceeds',usd(valueAt(p,p.mark)))+
    metric('Entry quote',price(p.entry))+metric('Exit quote',price(p.mark))+
    metric('Observed high',price(p.high))+metric('Observed low',price(p.low))+
    metric('Opened',esc(dateTime(p.opened)))+metric(p.reason||'Last quote',esc(dateTime(p.closed||p.last)))+'</div>'+
    '<p>'+esc(labelStage(p.stage))+' at entry · '+p.fee+'% fee and '+p.slip+'% slippage per side.</p>'+
    (p.note?'<p>'+esc(p.note)+'</p>':'')
}

function exportBook(book) {
  const data={simulated:true,exportedAt:new Date().toISOString(),startingUSD:START,...paperTotals(book),
    trades:book.map(p=>({...p,units:quantity(p),levels:paperLevels(p),netUSD:valueAt(p,p.mark),pnlUSD:profit(p)}))}
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
  a.download='capflare-paper-'+new Date().toISOString().slice(0,10)+'.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}

export function createPaper({show,close,toast,refresh,openToken}) {
  let book=[], quotes=new Map(), raw=null, broken=false, temporary=false, journalLimit=20
  const dialog=document.getElementById('dialog')
  function load() {
    try {raw=localStorage.getItem(KEY)} catch {temporary=true;return}
    try {book=decodeBook(raw);broken=false} catch {broken=true;book=[]}
  }
  load()
  window.addEventListener('storage',e=>{
    if((e.key===KEY||e.key===null)&&!temporary) {load();refresh()}
  })
  function commit(next) {
    if(!temporary) {
      try {
        if(localStorage.getItem(KEY)!==raw) {
          load();refresh();toast('The simulation changed in another tab. Review it before continuing.');return false
        }
        const json=JSON.stringify({version:1,trades:next})
        localStorage.setItem(KEY,json)
        raw=json
      } catch {temporary=true;toast('Storage unavailable. Paper trades will last for this session.')}
    }
    book=next
    broken=false
    return true
  }
  function finish(next,message) {
    if(!commit(next)) return
    close()
    refresh()
    toast(message)
  }
  function observe(tokens,now=Date.now()) {
    quotes=new Map(tokens.filter(t=>fresh(t,now)).map(t=>[t.id,t]))
    if(!book.length||broken) return
    const next=paperMark(book,tokens,now)
    const changed=next.filter((p,i)=>p!==book[i])
    if(changed.length && commit(next)) {
      const exits=changed.filter(p=>p.reason)
      if(exits.length) toast(exits.map(p=>p.symbol+' · '+p.reason+' '+signed(profit(p))).join(' / '))
    }
  }
  const watchlist=()=>book.filter(p=>!p.reason).map(p=>asset(p.id))
  const candidates=()=>[...quotes.values()].filter(t=>fresh(t,Date.now()))

  function html() {
    const now=Date.now(), totals=paperTotals(book)
    const controls=button('export','','Export JSON')+button('reset','','Reset')
    if(broken) return '<div class="pp"><p class="warn">Stored paper trades could not be read. Reset the simulation to start over.</p>'+button('reset','','Reset')+'</div>'
    const closed=book.filter(p=>p.reason).sort((a,b)=>b.closed-a.closed)
    const opened=book.filter(p=>!p.reason)
    const pnl=cents(totals.equity-START)
    const stale=opened.some(p=>!fresh(quotes.get(p.id),now)||quotes.get(p.id).observedAt!==p.last)
    const picks=candidates().slice(0,3)
    return '<div class="pp">'+(temporary?'<p class="warn">Session only. Export your trades before leaving this page.</p>':'')+
      '<div class="pp-summary"><div class="pp-balance"><div><small>Virtual equity</small>'+
      '<strong>'+usd(totals.equity)+'</strong><span class="'+tone(pnl)+'">'+signed(pnl)+' · '+pct(100*pnl/START)+'</span></div>'+
      button('new','',icon('bolt',16)+' New paper trade','primary')+'</div>'+
      '<div class="pp-account">'+metric('Available cash',usd(totals.cash))+metric('Open P&L',signed(totals.openPnl),tone(totals.openPnl))+
      metric('Realized P&L',signed(totals.realized),tone(totals.realized))+
      metric('Win rate',closed.length ? fmt(100*totals.wins/closed.length)+'% · '+totals.wins+'/'+closed.length : '—')+'</div></div>'+
      '<p class="pp-limit">'+icon('info',15)+'<span>Simulation only · '+usd(START)+' starting cash. P&L includes modeled fees and slippage. '+
      'Keep Capflare running. Stops and targets use the next observed quote, so they can miss moves or fill past your level. Real liquidity and sellability can differ.</span></p>'+
      (stale?'<p class="warn">Equity includes last known prices for missing quotes. Exits wait for a new observation.</p>':'')+
      '<div class="pp-title"><h2>Open positions <span>'+opened.length+'</span></h2></div>'+
      '<div class="pp-panel">'+(opened.length ? opened.map(p=>positionRow(p,book.indexOf(p),quotes.get(p.id),now)).join('') :
      '<div class="pp-intro"><strong>No open positions</strong><p>'+(picks.length?'Choose a live quote below or open a simulated trade from any token.':'Waiting for fresh token quotes.')+'</p></div>'+
      picks.map(candidateRow).join(''))+'</div>'+
      '<div class="pp-title"><h2>Trade journal <span>'+closed.length+'</span></h2><div>'+controls+'</div></div>'+
      '<div class="pp-panel">'+(closed.length ? closed.slice(0,journalLimit).map(p=>journalRow(p,book.indexOf(p))).join('') :
      '<div class="pp-intro"><p>Closed trades will appear here with their exit reason, costs and notes.</p></div>')+'</div>'+
      (closed.length>journalLimit?button('more','','Show more'):'')+
      '<p class="pp-local">'+(temporary?'Session only':'Saved on this device')+' · Up to 12 simultaneous positions and 1,000 trades per journal. Export before resetting.</p></div>'
  }

  function picker() {
    show('paper-order','New paper trade','<div class="pp"><label class="pp-query">Choose a live quote<input type="search" placeholder="Token, symbol or address" autocomplete="off"></label><div class="pp-options"></div></div>')
    const field=dialog.querySelector('.pp-query input')
    field.oninput=()=>{
      const term=field.value.trim().toLowerCase()
      const items=candidates().filter(t=>[t.symbol,t.name,t.id].some(s=>String(s).toLowerCase().includes(term)))
      dialog.querySelector('.pp-options').innerHTML=items.slice(0,40).map(candidateRow).join('')||'<p>No matching fresh quotes.</p>'
    }
    field.oninput()
    field.focus()
  }

  function order(id) {
    if(broken) return toast('Reset the unreadable paper journal first.')
    const previous=book.find(p=>p.id===id&&!p.reason)
    const q=quotes.get(id)
    if(!fresh(q,Date.now())) return toast('No fresh quote. Wait for the next scan.')
    const cash=paperTotals(book).cash
    const values=previous||{...defaults,size:Math.min(defaults.size,cash)}
    const input=(name,label,max,min=0)=>'<label>'+label+'<input type="number" name="'+name+'" min="'+min+'" max="'+
      max+'" value="'+values[name]+'" required step=".01" inputmode="decimal"></label>'
    const fixed=previous ? '<p>Size '+usd(previous.size)+' · Entry '+price(previous.entry)+' · High '+price(previous.high)+'</p>' :
      '<div class="fieldgrid">'+input('size','Size ($)',Math.min(1e12,cash),1)+input('fee','Fee per side (%)',25)+'</div>'
    show('paper-order',previous?'Edit paper exits':'Open paper trade',
      '<form id="pp-ticket" class="pp"><div class="pp-receipt">'+tag(q,q)+'<strong id="pp-quote">'+price(q.price)+'</strong></div>'+
      (previous?'':'<p>Available '+usd(cash)+' · Virtual USD only</p>')+fixed+
      '<div class="fieldgrid">'+input('stop','Stop loss (%)',99.99)+input('target','Take profit (%)',100000)+
      input('trail','Trailing stop (%)',99.99)+(previous?'':input('slip','Slippage per side (%)',25))+'</div>'+
      '<label>Trade note<input name="note" maxlength="200" value="'+esc(values.note)+'" placeholder="What are you testing?"></label>'+
      '<div class="pp-check"></div><p class="pp-guidance">Enter 0 to turn off an exit. Stop and target use the entry quote. The trailing stop follows the highest observed quote. Actual simulated exits can gap past these levels.</p>'+
      '<p class="pp-error" role="status"></p><button class="btn primary full" type="submit">'+(previous?'Save exits':'Open simulated position')+'</button></form>')
    const form=dialog.querySelector('#pp-ticket'), warning=form.querySelector('.pp-error')
    let seen=q.price
    function preview(submit) {
      const panel=form.querySelector('.pp-check')
      warning.textContent=''
      try {
        const live=quotes.get(id)
        ensure(fresh(live,Date.now()),'Waiting for a fresh quote. Retry after the next scan.')
        const input=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,k==='note'?v:v===''?NaN:Number(v)]))
        const current=book.find(p=>p.id===id&&!p.reason)
        ensure(current?.opened===previous?.opened,'This position has changed. Open the ticket again.')
        const p=current?paperEdit(current,input):paperBuy(book,live,input)[0]
        const {stop,target,trail}=paperLevels(p)
        const floor=Math.max(stop||0,trail||0)
        const net=n=>n ? signed(valueAt(p,n)-p.size) : 'Off'
        panel.innerHTML=metric('Effective stop',price(floor||null))+metric('P&L at stop',net(floor))+
          metric('Target',price(target))+metric('P&L at target',net(target))+
          metric('Units',quantity(p).toLocaleString('en-US',{maximumSignificantDigits:6}))+metric('Break-even quote',price(p.size/(quantity(p)*(1-p.slip/100)*(1-p.fee/100))))
        const moved=seen!==live.price
        seen=live.price
        form.querySelector('#pp-quote').textContent=price(seen)
        if(!submit) return
        if(moved) return void(warning.textContent='Price changed. Review the updated quote, then submit again.')
        finish(current?book.map(t=>t===current?p:t):[p,...book],current?'Paper exits updated':p.symbol+' paper position opened')
      } catch (error) {
        panel.replaceChildren()
        warning.textContent=error.message
      }
    }
    form.oninput=()=>preview(false)
    form.onsubmit=event=>{event.preventDefault();preview(true)}
    preview(false)
  }

  function exit(p,warning='') {
    show('paper-order','Close paper position','<div class="pp">'+receipt(p)+
      '<p>The full simulated position closes at the displayed quote with modeled costs.</p>'+
      '<p class="pp-error" role="status">'+esc(warning)+'</p><button class="btn full primary" id="pp-confirm">Close simulated position</button></div>')
    dialog.querySelector('#pp-confirm').onclick=()=>{
      const current=book.find(r=>r.id===p.id&&r.opened===p.opened&&!r.reason)
      if(!current) {close();return toast('Position already closed.')}
      if(current.mark!==p.mark) return exit(current,'Price changed. Review the new quote.')
      try {
        const done=paperClose(current,quotes.get(p.id))
        finish(book.map(t=>t===current?done:t),done.symbol+' paper exit · '+signed(profit(done)))
      } catch(error){dialog.querySelector('.pp-error').textContent=error.message}
    }
  }
  function reset() {
    show('paper-order','Reset paper account?','<p>This removes all simulated positions and their journal from this device and restores '+usd(START)+' in virtual cash.</p>'+
      '<div class="actions"><button data-do="close">Cancel</button><button class="btn" id="pp-confirm">Reset simulation</button></div>')
    dialog.querySelector('#pp-confirm').onclick=()=>finish([],'Paper account reset')
  }
  document.addEventListener('click',event=>{
    const d=event.target.closest('button')?.dataset
    if(!d) return
    if(d.paperOrder) order(d.paperOrder)
    else if(d.paperToken) openToken(d.paperToken)
    else if(d.paperNew!==undefined) picker()
    else if(d.paperExport!==undefined) exportBook(book)
    else if(d.paperReset!==undefined) reset()
    else if(d.paperMore!==undefined) {journalLimit+=20;refresh()}
    else if(d.paperEdit && book[d.paperEdit]) order(book[d.paperEdit].id)
    else if(d.paperClose && book[d.paperClose]) exit(book[d.paperClose])
    else if(d.paperReview && book[d.paperReview]) show('paper-order','Paper trade record','<div class="pp">'+receipt(book[d.paperReview])+'</div>')
  })
  return {watchlist,observe,html,order}
}
