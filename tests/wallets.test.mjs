import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWalletTracker, fetchWallet } from '../web/wallets.js';

const minute = 60_000;
const now = Math.floor(Date.now() / 1000);
const mint = 'A'.repeat(40) + 'pump';
const [winner, loser, bot, dev] = ['W','L','B','D'].map(c => c.repeat(44));
const buy = (wallet, slot = 12) =>
  ({ wallet, ts: now - 120, mint, slot, side: 'buy', sol: 20, usd: 1200, mcap_sol: 1000 });
const profiles = {
  [winner]: { class: 'winner', pnl_sol: 10, put_in: 30, took_out: 40, coins: 21,
    recent: { flip_share: .2, median_hold_s: 35 } },
  [loser]: { class: 'net_loser', pnl_sol: -50, put_in: 70, took_out: 20, coins: 32 },
  [bot]: { class: 'bot', pnl_sol: 18, coins: 1000 }
};

function mockApi(t) {
  return t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/trades/large.json') return Response.json({
      sol_usd: 60, as_of: new Date().toISOString(),
      trades: [buy(winner), buy(winner, 10), buy(bot), buy(loser), { ...buy(loser), side: 'sell' }]
    });
    if (pathname === '/trades/since.json') return Response.json({ trades: [
      buy(winner), { ...buy(winner, 14), mcap_sol: undefined, sol: 0.1, usd: undefined }
    ] });
    if (pathname === '/free/wallets') return Response.json(profiles);
    if (pathname === '/events/since.json') {
      const kind = searchParams.get('kinds');
      const row = kind === 'create'
        ? { kind, mint, deployer: dev, ts: now - 140, early_buy_share: .42, launch_slot_buyout: true }
        : { kind, mint, deployer: dev, ts: now - 60, sold_share_of_bought: .95, sol: 8 };
      return Response.json({ events: [row] });
    }
    return Response.json({ address: winner, wallet: profiles[winner],
      last_trades: { trades: [{ side: 'buy', mint, at: new Date().toISOString(), sol: 2 }] } });
  });
}

test('keeps losers and bots, excludes duplicate trades and counts distinct buyers per mint', async t => {
  mockApi(t);
  const report = await createWalletTracker().scan({ addresses: [loser] });
  assert.equal(report.wallets.length, 3);
  assert.equal(report.trades.length, 6);
  const w = report.wallets.find(w => w.address === winner);
  assert.equal(w.buys, 3);
  assert.equal(w.earlyBuys, 2);
  assert.equal(w.flipPct, 20);
  assert.equal(report.wallets.find(w => w.followed).netSol, -50);
  assert.equal(report.trades.find(t => t.slot === 14).entryCap, null);
  assert.equal(report.trades.find(t => t.slot === 12).entryCap, 60_000);
  const m = report.byMint[mint];
  assert.equal(m.earlyWinners, 1);
  assert.equal(m.loserBuys, 1);
  assert.equal(m.botBuys, 1);
  assert.equal(m.clusterSize, 3);
  assert.equal(m.largeSells, 1);
  assert.equal(m.devSoldPct, 95);
  assert.equal(m.bundlePct, 42);
  assert.equal(m.lastSaleSol, 8);
  assert.equal(m.launchBuyout, true);
  assert.equal(report.sales[0].address, dev);
  assert.equal(report.sales[0].creator, true);
  assert.equal(report.sales[0].side, 'sell');
});

test('restored tracker uses cache, leaving provider quota for other work', async t => {
  const fetch = mockApi(t);
  const tracker = createWalletTracker();
  const report = await tracker.scan();
  const n = fetch.mock.callCount();
  const restored = createWalletTracker(JSON.parse(JSON.stringify(tracker.serialize())));
  assert.deepEqual(await restored.scan(), report);
  assert.equal(fetch.mock.callCount(), n);
  assert.ok(JSON.stringify(tracker.serialize()).length < 1_000_000);
});

test('invalid addresses never make network calls; single wallet resolves independently', async t => {
  const fetch = mockApi(t);
  await assert.rejects(fetchWallet('../../invalid'), /Solana/);
  assert.equal(fetch.mock.callCount(), 0);
  const wallet = await fetchWallet(winner);
  assert.equal(wallet.medianHoldSec, 35);
  assert.equal(wallet.trades[0].sol, 2);
  assert.equal(wallet.trades[0].entryCap, null);
  assert.equal(wallet.trades[0].early, false);
});

test('backs off on rate limits without inferring missing activity', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ retry_after_s: 900 }, { status: 429 }));
  const tracker = createWalletTracker();
  const result = await tracker.scan();
  assert.equal(result.asOf, null);
  assert.equal(result.trades.length, 0);
  assert.ok(result.warnings.length);
  const next = await tracker.scan();
  assert.equal(fetch.mock.callCount(), 3);
  assert.ok(next.warnings.length);
  assert.ok(Object.values(tracker.serialize().waits).every(time => time >= now * 1000 + 15 * minute));
});

test('rejects caller cancellation without fetching further pages', async t => {
  const fetch = mockApi(t);
  await assert.rejects(createWalletTracker().scan({ signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 0);
});
