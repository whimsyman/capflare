// Public trending lists are separate observations. Positions are only
// comparable within a single provider, window and chain (and pool, if known).
// Never infer a previous position from absence, a paid placement or a name.
const windows = new Map([['Jupiter', '5m'], ['GeckoTerminal', '1h'], ['pumpdata.fun', '1h']]);
const maxAge = 180_000;
// The collector runs every three minutes. Allow some scheduling and CDN
// jitter for the comparison only, never for the current observation.
const comparisonWindow = 300_000;
const position = value => Number.isSafeInteger(value) && value > 0 && value <= 100;

export function freshRanks(token, now = Date.now()) {
  return ranksWithin(token, now, maxAge);
}

function ranksWithin(token, now, ttl) {
  const records = token?.attention?.ranks;
  if (!Array.isArray(records) || !Number.isFinite(now)) return [];
  const found = new Map();
  for (const row of records) {
    if (!row || !windows.has(row.source) || row.window !== windows.get(row.source) ||
        !position(row.rank) || !Number.isSafeInteger(row.at) || row.at <= 0 ||
        now < row.at || now - row.at > ttl) continue;
    if (row.source !== 'GeckoTerminal' && token.chain && token.chain !== 'solana') continue;
    if (row.pairAddress && row.pairAddress !== token.pairAddress) continue;
    const current = found.get(row.source);
    if (current && (current.at > row.at || (current.at === row.at && current.rank <= row.rank))) continue;
    const earlier = position(row.previousRank) && Number.isSafeInteger(row.previousAt) &&
      row.previousAt > 0 && row.previousAt < row.at && row.at - row.previousAt <= comparisonWindow;
    found.set(row.source, {
      source: row.source, window: row.window, rank: row.rank, at: row.at,
      ...(row.pairAddress ? { pairAddress: row.pairAddress } : {}),
      previousRank: earlier ? row.previousRank : null, previousAt: earlier ? row.previousAt : null
    });
  }
  return [...found.values()].sort((a, b) => a.source.localeCompare(b.source));
}

export function rememberRanks(token, prior, now = Date.now()) {
  const previous = token.id && token.id === prior?.id ? ranksWithin(prior, now, comparisonWindow) : [];
  return freshRanks(token, now).map(row => {
    const old = previous.find(p => p.source === row.source && p.pairAddress === row.pairAddress);
    if (!old) return row;
    // A cached response does not constitute another observation.
    if (old.at >= row.at) return old;
    return { ...row, previousRank: old.rank, previousAt: old.at };
  });
}

// Token publishers can supply arbitrary URLs and labels. Allow only familiar
// public profile routes, rebuild from fixed origins and strip query parameters.
function profile(input) {
  if (typeof input !== 'string' || input.length > 512 || !/^https:\/\//i.test(input) ||
      /[\\\s\u0000-\u001f\u007f]/.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.username || url.password || url.port) return null;
    const host = url.hostname.replace(/^www\./, '');
    const path = url.pathname.replace(/\/$/, '');
    if (host === 'twitter.com' || host === 'x.com') {
      if ((/^\/[a-z0-9_]{1,15}$/i.test(path) &&
           !/^\/(?:i|intent|share|home|login|logout|settings|search|compose|messages|redirect|oauth)$/i.test(path)) ||
          /^\/i\/communities\/\d{8,24}$/.test(path)) return { label: 'X', url: 'https://x.com' + path };
    }
    if (host === 't.me' && /^\/[a-z][a-z0-9_]{4,31}$/i.test(path) &&
        !/(?:bot$|^\/(?:share|login|proxy|socks|joinchat|addstickers|confirmphone)$)/i.test(path)) {
      return { label: 'Telegram', url: 'https://t.me' + path };
    }
    if (host === 'coingecko.com' && /^\/en\/coins\/[a-z0-9-]{1,100}$/.test(path)) {
      return { label: 'CoinGecko', url: 'https://www.coingecko.com' + path };
    }
  } catch { /* malformed profile */ }
  return null;
}

export function researchLinks(token) {
  const links = token?.attention?.links;
  if (!Array.isArray(links)) return [];
  const profiles = new Map();
  for (const item of links.slice(0, 32)) {
    const link = profile(item?.url);
    if (link && !profiles.has(link.label)) profiles.set(link.label, link);
  }
  return [...profiles.values()];
}
