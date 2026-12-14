import test from 'node:test';
import assert from 'node:assert/strict';
import { chains, parsePhantomTokenURL, parseTokenId } from '../web/listings.js';
import { phantomTokenURL } from '../web/phantom.js';

const mint = 'FoXyMu5xwXre7zEoSvzViRk3nGawHUp9kUh97y2NDhcq';
const contract = '0x50A6AC23aEC3Bee5Fe0260eC262e810b107B415e';
const pages = 'https://phantom.com/tokens/';
const mobile = 'https://phantom.com/ul/v1/fungible?token=';

test('Phantom page and app links resolve to the exact token ID on every supported chain', () => {
  for (const chain of chains.keys()) {
    const input = { chain, address: chain === 'solana' ? mint : contract };
    const address = chain === 'solana' ? mint : contract.toLowerCase();
    const expected = { chain, address, id: chain + ':' + address };
    assert.deepEqual(parseTokenId(chain + ':' + input.address), expected);
    for (const useApp of [false, true]) {
      assert.deepEqual(parsePhantomTokenURL(phantomTokenURL(input, useApp)), expected);
    }
  }
});

test('pasted Phantom links map BNB and its CAIP network to the same BSC contract', () => {
  const expected = parseTokenId('bsc:' + contract);
  assert.ok(expected);
  assert.deepEqual(parsePhantomTokenURL('  ' + pages + 'bnb/' + contract + '/  '), expected);
  assert.deepEqual(parsePhantomTokenURL(mobile + 'eip155:56/address:' + contract), expected);
});

test('Solana mints with identical abbreviations and different letter case remain distinct', () => {
  for (const address of [mint, mint.replace('Mu5', 'mu5')]) {
    const id = 'solana:' + address;
    const expected = { chain: 'solana', address, id };
    assert.deepEqual(parseTokenId(id), expected);
    assert.deepEqual(parsePhantomTokenURL(pages + 'solana/' + address), expected);
  }
});

test('exact routes reject ambiguous IDs, unsupported chains and malformed addresses', () => {
  const id = 'solana:' + mint;
  for (const input of [null, [id], '', mint, ' ' + id, id + ' ', id + ':extra', 'solana:',
    'solana:zK42Z…pump', 'solana:' + 'z'.repeat(44), 'solana:' + mint.replace('5', '0'),
    'solana:' + contract, 'ethereum:' + mint, 'base:' + contract.slice(1),
    'base:' + contract.slice(0, -1) + 'g', 'bnb:' + contract, 'unknown:' + contract]) {
    assert.equal(parseTokenId(input), null, String(input));
  }
});

test('only exact official HTTPS token pages are accepted', () => {
  const path = '/tokens/solana/' + mint;
  const page = 'https://phantom.com' + path;
  for (const input of [null, [page], path, 'http://phantom.com' + path, 'https://phantom.com.test' + path,
    'https://example.org@phantom.com' + path, 'https://phantom.com@example.org' + path,
    'https://phantom.com:8443' + path, 'https://phantom.com/other/..' + path,
    page + '/extra', page + '?redirect=example.org', page + '#other', pages + 'bsc/' + contract,
    pages + 'solana/' + contract, pages + 'ethereum/' + mint]) {
    assert.equal(parsePhantomTokenURL(input), null, String(input));
  }
});

test('mobile links require one valid token on the correct network and decode only once', () => {
  const token = encodeURIComponent('solana:101/address:' + mint);
  for (const value of ['', '%', encodeURIComponent(token), token + '&token=' + token,
    token + '&ref=other', token + '#other', 'solana:101/mint:' + mint, 'solana:102/address:' + mint,
    'solana:101/address:' + contract, 'eip155:1/address:' + mint, 'eip155:2/address:' + contract]) {
    assert.equal(parsePhantomTokenURL(mobile + value), null, value);
  }
});
