// Public Kraken OHLC. The final row is the still-open interval, even if the
// response arrives late. Kraken timestamps the open. Capflare uses the close.
const minute = 60_000;
const pairs = {
  BTC: ['XBTUSD', 'XXBTZUSD'],
  ETH: ['ETHUSD', 'XETHZUSD'],
  SOL: ['SOLUSD', 'SOLUSD'],
};
const positive = n => Number.isFinite(n) && n > 0;
const boundary = step => Math.floor(Date.now() / step) * step;

async function closes(symbol, step) {
  const [pair, key] = pairs[symbol];
  try {
    const response = await fetch('https://api.kraken.com/0/public/OHLC?pair=' + pair + '&interval=' + step / minute, {
      credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(3500)
    });
    if (!response.ok) return null;
    const data = await response.json();
    const rows = data?.result?.[key];
    if (!Array.isArray(data?.error) || data.error.length || !Array.isArray(rows) ||
        rows.length < 2 || rows.length > 721 || Object.keys(data.result).some(k => k !== 'last' && k !== key)) return null;

    const end = boundary(step);
    if (rows.at(-1)?.[0] * 1000 !== end) return null;
    const values = new Map();
    for (const row of rows.slice(0, -1)) {
      if (!Array.isArray(row) || !Number.isSafeInteger(row[0])) continue;
      const time = row[0] * 1000 + step;
      if (time > end || time <= end - 720 * step || time % step !== 0) continue;
      const [open, high, low, close] = row.slice(1, 5).map(Number);
      if (![open, high, low, close, Number(row[6])].every(positive) ||
          low > Math.min(open, close) || high < Math.max(open, close) ||
          !Number.isSafeInteger(row[7]) || row[7] <= 0) continue;
      if (values.has(time)) return null;
      values.set(time, close);
    }
    return values.has(end) ? values : null;
  } catch {
    return null;
  }
}

/** The collector publishes only pairs with a close at the latest 5m boundary.
 * A missing baseline stays null. A missing pair never blocks the others. */
export async function fetchBenchmarks() {
  const step = 5 * minute;
  const symbols = Object.keys(pairs);
  const rates = await Promise.all(symbols.map(symbol => closes(symbol, step)));
  const time = boundary(step);
  const result = [];
  for (const [index, symbol] of symbols.entries()) {
    const values = rates[index], price = values?.get(time);
    if (!price) continue;
    const change = hours => {
      const baseline = values.get(time - hours * 60 * minute);
      const pct = (price / baseline - 1) * 100;
      return Number.isFinite(pct) ? pct : null;
    };
    result.push({symbol, time, price, h1:change(1), h24:change(24)});
  }
  return result;
}

// All tokens share the same SOL/USD timeline. Reuse in-flight requests and
// retry an unavailable feed at most once per minute, or at the next close.
const solCache = new Map();
function solCloses(step) {
  const cached = solCache.get(step);
  if (cached && cached.expires > Date.now()) return cached.pending;
  const entry = {expires:boundary(step) + step};
  entry.pending = closes('SOL', step).then(values => {
    if (!values) entry.expires = Math.min(entry.expires, Date.now() + minute);
    return values;
  });
  solCache.set(step, entry);
  return entry.pending;
}

/** Replace a single SOL rate with one rate per completed interval. Keep the
 * original series intact if any close is missing so a rate change cannot look
 * like a token move. OHLC remains approximate. Volume was supplied in USD. */
export async function historicalSol(bars) {
  if (!Array.isArray(bars) || !bars.length || !bars.estimated || !positive(bars.solRate) ||
      ![minute, 5 * minute].includes(bars.intervalMs)) return bars;
  const step = bars.intervalMs, end = boundary(step);
  if (bars.some(bar => !positive(bar?.price) || !Number.isSafeInteger(bar.time) ||
      bar.time % step !== 0 || bar.time > end || bar.time <= end - 720 * step)) return bars;
  const rates = await solCloses(step);
  if (!rates) return bars;
  const converted = Object.assign([], bars);
  for (const [index, bar] of bars.entries()) {
    const scale = rates.get(bar.time) / bars.solRate;
    if (!positive(scale)) return bars;
    const point = {...bar};
    for (const key of ['price', 'open', 'high', 'low']) {
      if (bar[key] == null) continue;
      if (!positive(bar[key]) || !positive(bar[key] * scale)) return bars;
      point[key] = bar[key] * scale;
    }
    converted[index] = point;
  }
  delete converted.solRate;
  const source = bars.source || 'Token trades';
  const label = '≈ USD at Kraken SOL/USD ' + step / minute + 'm closes';
  converted.source = source.includes('≈ USD at current SOL/USD') ?
    source.replace('≈ USD at current SOL/USD', label) : source + ' (' + label + ')';
  return converted;
}
