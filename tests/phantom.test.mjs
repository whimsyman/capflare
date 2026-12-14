import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { phantomSession, phantomMobile, phantomTokenLink, phantomTokenURL } from '../web/phantom.js';

const key = '26qv4GCcx98RihuK3c4T6ozB3J7L6VwCuFVc7Ta2A3Uo';
const mint = 'FoXyMu5xwXre7zEoSvzViRk3nGawHUp9kUh97y2NDhcq';
const token = { chain: 'solana', address: mint };
const sats = { chain: 'robinhood', address: '0x50A6AC23aEC3Bee5Fe0260eC262e810b107B415e' };

test('Phantom connects only on demand and keeps no address after disconnect', async t => {
  const provider = Object.assign(new EventEmitter(), {
    isPhantom: true,
    connect: t.mock.fn(async () => ({ publicKey: { toString: () => key } })),
    disconnect: t.mock.fn(async () => provider.emit('disconnect'))
  });
  const session = phantomSession();
  assert.equal(provider.connect.mock.callCount(), 0);
  assert.equal(session.state.address, '');
  await Promise.all([session.connect(provider), session.connect(provider)]);
  assert.equal(provider.connect.mock.callCount(), 1);
  assert.equal(session.state.address, key);
  provider.emit('accountChanged', mint);
  assert.equal(session.state.address, mint);
  await session.disconnect();
  assert.equal(provider.disconnect.mock.callCount(), 1);
  assert.equal(session.state.address, '');
  assert.equal(provider.listenerCount('accountChanged'), 0);
  assert.equal(provider.listenerCount('disconnect'), 0);
  await session.connect(provider);
  provider.emit('accountChanged', null);
  assert.equal(session.state.address, '');
  assert.equal(provider.connect.mock.callCount(), 2);
});

test('rejects non-Phantom providers, malformed keys and canceled requests', async () => {
  const session = phantomSession();
  let called = false;
  await session.connect({ isPhantom: false, connect: () => { called = true; } });
  assert.equal(called, false);
  await session.connect({ isPhantom: true, connect: () => ({ publicKey: '<invalid>' }) });
  assert.equal(session.state.address, '');
  await session.connect({ isPhantom: true, connect: () => { throw { code: 4001 }; } });
  assert.match(session.state.message, /canceled/);
  assert.equal(session.state.pending, false);
});

test('uses Phantom token details for supported contracts and mobile CAIP-19 links', () => {
  assert.equal(phantomTokenURL(token, false), 'https://phantom.com/tokens/solana/' + mint);
  assert.equal(phantomTokenURL(token, true), 'https://phantom.com/ul/v1/fungible?token=solana%3A101%2Faddress%3A' + mint);
  assert.equal(phantomTokenURL(sats, false), 'https://phantom.com/tokens/robinhood/' + sats.address.toLowerCase());
  assert.equal(new URL(phantomTokenURL(sats, true)).searchParams.get('token'), 'eip155:4663/address:' + sats.address.toLowerCase());
  assert.match(phantomTokenLink(sats), /Open in Phantom/);
  assert.match(phantomTokenLink(sats), /noopener noreferrer/);
  for (const invalid of [{ ...sats, chain: 'unlisted' }, { ...token, address: 'z'.repeat(44) },
    { ...sats, address: sats.address + '?redirect' }, { ...token, address: '<script>' }, null]) {
    assert.equal(phantomTokenLink(invalid), '');
  }
});

test('mobile browse opens only the fixed Capflare Phantom page', () => {
  const url = new URL(phantomMobile);
  assert.equal(url.origin, 'https://phantom.com');
  assert.equal(decodeURIComponent(url.pathname), '/ul/browse/https://capflare.justloofy.dev/#phantom');
  assert.equal(url.searchParams.get('ref'), 'https://capflare.justloofy.dev/');
});
