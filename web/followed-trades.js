import {readTradeWindow} from './wallets.js';

let resumeAt = 0;

// Opt-in client polling only. Schedule one batch every 20s while active.
// The provider returns oldest first, up to 2,000 prints in the last 3h.
// Preserve duplicate-looking swaps: a slot is not a transaction identifier.
// Use an overlapping cursor and deduplicate alerts in the caller.
export async function fetchFollowedTrades(addresses, sinceMs, signal) {
  signal?.throwIfAborted();
  const wait = resumeAt - Date.now();
  if (wait > 0) throw Object.assign(new Error('Wallet feed is cooling down.'), {wait});
  try {
    const {trades, partial, at, nextSince} = await readTradeWindow(addresses, sinceMs, signal);
    trades.sort((a, b) => a.time - b.time || a.slot - b.slot || a.index - b.index);
    return Object.defineProperties(trades, {
      asOf: {value: at}, partial: {value: partial}, nextSince: {value: nextSince}
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error.wait > 0) resumeAt = Math.max(resumeAt, Date.now() + error.wait);
    throw error;
  }
}
