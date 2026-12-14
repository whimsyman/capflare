import test from 'node:test'
import assert from 'node:assert/strict'
import {paperBuy,paperTotals,paperEdit,paperLevels,paperMark,paperClose,decodeBook} from '../web/paper.js'

const now=Date.UTC(2026,11,14)
const quote=(price=100,after=0,id='solana:aaaaaaaaaaaa')=>({
  id,symbol:'PAPER',stage:'Early',observedAt:now+after,price
})
const buy=(options={})=>paperBuy([],quote(),options,now)
const mark=(book,price,after=1000)=>paperMark(book,[quote(price,after)],now+after)
const noCosts={fee:0,slip:0}
const encode=trades=>JSON.stringify({version:1,trades})

test('cash, open value and realized P&L reconcile with fees and adverse slippage on each fill',()=>{
  const book=buy()
  assert.deepEqual(paperTotals(book),{cash:9900,equity:9996.07,openPnl:-3.93,realized:0,wins:0,closed:0})
  const open=mark(book,125)
  const done=paperClose(open[0],quote(125,1000),now+2000)
  const net=Math.round((100*.99/101)*125*.99*.99*100)/100
  assert.equal(paperTotals([done]).cash,9900+net)
  assert.equal(paperTotals(open).equity,paperTotals([done]).equity)
  assert.equal(paperTotals([done]).wins,1)
  assert.equal(paperTotals([done]).openPnl,0)
})

test('gap settles at the next actual mark, skipping stale, duplicate and out-of-order quotes',()=>{
  const book=buy(noCosts)
  const next=mark(book,110)
  const missing=paperMark(next,[quote(0,4000),quote(1,3000,'solana:bbbbbbbbbbbb'),
    quote(200,1000),quote(1,500),quote(50,6000)],now+5000)
  assert.deepEqual(missing,next)
  assert.deepEqual(paperMark(next,[quote(1,5000)],now+100000),next)
  const done=mark(next,21,500000)
  assert.equal(done[0].reason,'Stop loss')
  assert.equal(done[0].mark,21)
  assert.equal(paperTotals(done).realized,-79)
  assert.deepEqual(mark(done,500,600000),done)
})

test('threshold ties, high-water trailing stops, tighter fixed stops and disabled exits',()=>{
  const fixed=buy({...noCosts,target:10})
  assert.equal(mark(fixed,110)[0].reason,'Take profit')
  assert.equal(mark(fixed,85)[0].reason,'Stop loss')
  const trail=buy({target:0,trail:10})
  const peak=mark(trail,150)
  assert.deepEqual(paperLevels(peak[0]),{stop:85,target:null,trail:135})
  assert.equal(mark(peak,135,2000)[0].reason,'Trailing stop')
  assert.equal(mark(buy({stop:10,trail:20}),45)[0].reason,'Stop loss')
  assert.equal(mark(buy({stop:0,target:0,trail:0}),1)[0].reason,undefined)
})

test('editing leaves cost basis and high-water mark intact and rejects retroactive exits',()=>{
  const [p]=mark(buy(),120)
  const edit=paperEdit(p,{stop:5,target:45,trail:5,fee:0,size:0,note:'Thesis'})
  assert.deepEqual(paperLevels(edit),{stop:95,target:145,trail:114})
  assert.equal(edit.size,p.size)
  assert.equal(edit.fee,p.fee)
  assert.equal(edit.note,'Thesis')
  assert.throws(()=>paperEdit(p,{stop:5,target:10,trail:0}),/already crossed/)
  assert.throws(()=>paperEdit(mark([p],99,2000)[0],{stop:5,target:100,trail:1}),/already crossed/)
})

test('rejects unaffordable sizes, duplicate tokens and unsafe input',()=>{
  for(const o of [{size:10001},{size:-1},{size:Infinity},{size:10.501},{fee:-2},
    {slip:NaN},{fee:200},{target:-20},{trail:100},{stop:100}]) assert.throws(()=>buy(o))
  assert.throws(()=>paperBuy(buy(),quote(),{},now),/already open/)
  for(const q of [quote(0),quote(-1),quote(Infinity),quote(30,-90001),quote(5,1),quote(1,0,'bad')])
    assert.throws(()=>paperBuy([],q,{},now))
  const [p]=buy()
  assert.throws(()=>paperClose(p,quote(101),now))
  assert.throws(()=>paperClose(p,quote(),now+91000))
  assert.throws(()=>paperClose(p,quote(100,0,'base:bbbbbbbbbbbb'),now))
})

test('restored journal validates fields and never invents fills from corrupt storage',()=>{
  const ended=mark(buy(),200)
  const both=paperBuy(ended,quote(200,3000),{note:'Second position'},now+3000)
  assert.deepEqual(decodeBook(encode(both)),both)
  assert.deepEqual(decodeBook(null),[])
  assert.throws(()=>decodeBook('{'))
  assert.throws(()=>decodeBook(encode([both[0],both[0]])))
  for(const patch of [{entry:-100},{mark:null},{last:1},{high:1},{reason:'unknown'},{id:'x:y'}])
    assert.throws(()=>decodeBook(encode([{...both[0],...patch}])))
})
