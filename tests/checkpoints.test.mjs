import test from 'node:test'
import assert from 'node:assert/strict'
import {checkpointStats,signalHistory} from '../web/outcomes.js'
import {checkpointView} from '../web/lab.js'

const now=Date.UTC(2026,11,14,10), minute=60_000
const entry=(age,exit,chain='solana',stage='Breakout')=>({
  chain,stage,start:now-age*minute,price:2,checkpoints:{15:exit},current:100,peak:200
})

test('elapsed checkpoints include missed prices, never substitute a current or peak price',()=>{
  const [m15,h1,h6,h24]=checkpointStats([
    entry(19,80),entry(20,1),entry(22,3),entry(70,null),entry(1500,2),
    {...entry(1501,2),current:3,final:true},entry(16*1440,30)
  ],now)
  assert.deepEqual([m15.elapsed,m15.n,m15.up,m15.median],[5,4,1,0])
  assert.deepEqual([h1.elapsed,h1.n,h1.median],[3,0,null])
  assert.equal(h6.elapsed,2)
  assert.deepEqual([h24.elapsed,h24.n,h24.median],[2,1,.5])
  assert.match(checkpointView([m15]),/4 \/ 5/)
  assert.doesNotMatch(checkpointView([h1]),/NaN|Infinity/)
})
test('only well-covered network and stage groups show token history',()=>{
  const cohort=Array.from({length:19},()=>entry(65,3))
  assert.deepEqual(signalHistory([...cohort,entry(65,3,'base'),entry(65,3,'solana','Watch')],now).groups,[])
  cohort.push(entry(65,1))
  const {groups}=signalHistory(cohort,now)
  assert.equal(groups.length,1)
  assert.equal(groups[0].results.length,1)
  assert.equal(groups[0].results[0].n,20)
  assert.deepEqual(signalHistory([...cohort,...Array.from({length:4},()=>entry(65,null))],now).groups,[])
})
