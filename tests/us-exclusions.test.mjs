import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {selectIds} from '../scripts/update-us-exclusions.mjs';
import {solanaAddress} from '../web/listings.js';
import {excludedInUS} from '../web/us-exclusions.js';

const xStock='XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp';
const ondo='123mYEnRLM2LLYsJW3K6oyYh8uP1fngj732iG638ondo';
const backpack='AAPLEDt8RpzPgXyhvFzkMBofvFSQw9gpeMCoUdPdLnB8';
const header='ticker,issuer,network,contract,symbol,unit_rule,sibling_mint';

test('only exact issuer and network rows contribute their own contract, without ticker or sibling matching',()=>{
  const csv=[header,
    'AAPL,xStocks,Solana,'+xStock+',AAPLx,per_share,',
    'AAPL,Ondo,Solana,'+ondo+',AAPLon,per_share,',
    'AAPL,Backpack,Solana,'+backpack+',AAPL,per_share,',
    'AAPL,Ondo,Ethereum,0x123,AAPLon,solana_sibling,'+backpack,
    'AAPL,NotOndo,Solana,'+backpack+',AAPLon,per_share,',
    'AAPL,Ondo,Solana,'+ondo+',AAPLon,per_share,'
  ].join('\r\n');
  assert.deepEqual(selectIds(csv),['solana:'+ondo,'solana:'+xStock]);
  assert.throws(()=>selectIds(csv.replace('network','chain')),/CSV format/);
  assert.throws(()=>selectIds(csv.replace(xStock,'invalid')),/Invalid mint/);
});

test('exclusions are case-sensitive and do not infer issuer from a prefix, suffix or symbol',()=>{
  assert.ok(excludedInUS('solana:'+xStock));
  assert.ok(excludedInUS('solana:'+ondo));
  for(const id of [null,undefined,xStock,'solana:AAPLx','solana:'+backpack,'base:'+ondo,'Solana:'+ondo,
    'solana:'+xStock.replace('Eh','eh'),'solana:'+ondo.replace('YEn','Yen'),'solana:'+ondo+' ',
    'solana:So11111111111111111111111111111111111111112']){
    assert.equal(excludedInUS(id),false);
  }
});

test('the pinned Bitquery snapshot contains exactly the reviewed set of valid Solana mints',async()=>{
  const source=await readFile(new URL('../web/us-exclusions.js',import.meta.url),'utf8');
  assert.ok(source.includes('/61d5601b57fe9ad865f3517e4795cc782b954dfc/tokens.csv'));
  assert.ok(source.includes('Copyright (c) 2026 Bitquery'));
  const ids=source.match(/solana:\w+/g);
  assert.equal(ids.length,568);
  assert.equal(new Set(ids).size,568);
  assert.ok(ids.every(id=>solanaAddress(id.slice(7)) && excludedInUS(id)));
  assert.equal(createHash('sha256').update(ids.join('\n')).digest('hex'),
    '0b02cbb466ec6959b0e4b0a5a278ce641bbf94fe329d92e7dd826615e234b712');
});
