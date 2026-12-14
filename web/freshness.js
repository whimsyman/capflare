// A recent HTTP response does not establish that a provider's price is recent.
// Quotes without a provider timestamp use the local observation as a ceiling.
export function isFreshQuote(t, now = Date.now(), maxAge = 120_000) {
  if (!t || !Number.isFinite(t.price) || t.price <= 0) return false;
  const recent = at => Number.isSafeInteger(at) && at > 0 && at <= now && now - at <= maxAge;
  if (!recent(t.observedAt) || (t.priceAt != null && !recent(t.priceAt))) return false;
  if (t.source === 'Jupiter' && (t.staleFlow || (t.jupiter?.updatedAt != null && !recent(t.jupiter.updatedAt)))) return false;
  return true;
}

// Compare two independent quotes of the same contract. Never average prices or
// present the comparison quote as a wallet quote or the close of a pool candle.
export function comparison(t, now = Date.now()) {
  const ref=t.reference;
  if (!ref || ref.source===t.source || !Number.isFinite(ref.price) || ref.price<=0 ||
      !Number.isSafeInteger(ref.at) || ref.at>now || now-ref.at>120_000 ||
      Math.abs((t.priceAt ?? t.observedAt)-ref.at)>90_000) return null;
  const ratio=t.price/ref.price;
  // Compare ratios directly. (0.9 - 1) * 100 rounds just above -10.
  return {...ref,gap:100*(ratio-1),conflict:ratio<=0.9 || ratio>=1.1};
}

export function reliableQuote(t, now=Date.now()) {
  return isFreshQuote(t,now) && !comparison(t,now)?.conflict;
}
