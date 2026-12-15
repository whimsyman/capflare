// Wallet rows are a filtered sample. They omit transfers, earlier purchases,
// fees and sometimes quantities. Never reconstruct inventory or cost from
// this tape, or use the wallet's lifetime cash flow as a trade's profit.
const key = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const positive = n => Number.isFinite(n) && n > 0;
const validTime = (time, now) => positive(time) && time <= now;
const lamports = 1_000_000_000;

function amount(sol) {
  if (!positive(sol)) return null;
  const units = Math.round(sol * lamports);
  return Number.isSafeInteger(units) && units > 0 ? units : null;
}

function totals(trades) {
  let buys = 0, missingSol = 0, spent = 0, received = 0;
  for (const trade of trades) {
    const units = amount(trade.sol);
    if (units == null) missingSol++;
    if (trade.side === 'buy') {
      buys++;
      spent = units == null || spent == null ? null : spent + units;
    } else {
      received = units == null || received == null ? null : received + units;
    }
  }
  // Sum and subtract in lamports to avoid displaying a false gain or loss
  // for a flat set of trades such as 0.1 + 0.2 SOL in and 0.3 SOL out.
  const known = n => trades.length && Number.isSafeInteger(n);
  return {
    count: trades.length, buys, sells: trades.length - buys, missingSol,
    firstAt: trades.at(-1)?.time ?? null, lastAt: trades[0]?.time ?? null,
    spentSol: known(spent) ? spent / lamports : null,
    receivedSol: known(received) ? received / lamports : null,
    flowSol: known(spent) && known(received) ? (received - spent) / lamports : null
  };
}

function providerRecords(profile, address, now) {
  const records = new Map();
  const pnl = profile?.pnl;
  if (profile?.address !== address || !validTime(pnl?.at, now) || !Array.isArray(pnl.coins)) return records;
  for (const row of pnl.coins) {
    if (!key(row?.mint)) continue;
    // Ambiguous rows cannot establish a per-mint cost basis.
    records.set(row.mint, records.has(row.mint) ? null : {...row, at: pnl.at, partial: pnl.partial});
  }
  return records;
}

function observation(t) {
  const units = amount(t.sol);
  const sol = units == null ? null : units / lamports;
  // Only the feed can resolve mint decimals. Never interpret tokensRaw as
  // display units or a slot and instruction number as a transaction ID.
  const tokenAmount = positive(t.tokens) ? t.tokens : null;
  const price = tokenAmount && sol ? sol / tokenAmount : null;
  const signature = typeof t.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{85,88}$/.test(t.signature)
    ? t.signature : null;
  return {...t, sol, tokenAmount, priceSol: positive(price) ? price : null,
    signature, realizedSol: null};
}

/** Analyze one wallet and one input window. Counts, SOL flow and timestamps
 * always describe exactly the returned trades. The optional provider row and
 * its realizedSol are independent all-history figures as of provider.at. */
export function analyzeTrades(rows, address, now = Date.now(), profile = null) {
  // Use a single tape as supplied. Equal-sized fills can share a slot,
  // instruction number and timestamp. None of these is a unique trade key.
  const trades = key(address) && Array.isArray(rows) ? rows
    .filter(t => t?.address === address && key(t.mint) && validTime(t.time, now) &&
      (t.side === 'buy' || t.side === 'sell'))
    .map(observation)
    .sort((a, b) => b.time - a.time || (b.slot ?? 0) - (a.slot ?? 0)) : [];
  const records = providerRecords(profile, address, now);
  const byMint = new Map();
  for (const trade of trades) {
    if (!byMint.has(trade.mint)) byMint.set(trade.mint, []);
    byMint.get(trade.mint).push(trade);
  }
  const groups = Array.from(byMint, ([mint, items]) => {
    const provider = records.get(mint) ?? null;
    const symbol = items.find(t => t.symbol)?.symbol || mint.slice(0, 7);
    return {mint, symbol, ...totals(items), trades: items, provider,
      realizedSol: Number.isFinite(provider?.realizedSol) ? provider.realizedSol : null};
  });
  return {...totals(trades), groups, trades};
}
