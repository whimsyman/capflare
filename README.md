# Capflare

[Open the live scanner](https://capflare.justloofy.dev/) · [Download for Windows x64](https://github.com/whimsyman/capflare/releases/latest/download/Capflare-Windows-x64.exe) · [Releases and checksums](https://github.com/whimsyman/capflare/releases)

Capflare looks for sudden changes in micro-cap crypto markets. The website and Windows app run the same scanner. Neither requires an account, a wallet or an API key.

## Finding early activity

1. Open **Early movers** to see rising tokens with a reported market cap of $100K or less. The default filters require a cap of at least $10K and liquidity of at least $3K.
2. Use **Volume surges** to find tokens with at least $500 in five-minute volume and at least twice their recent pace. **New pairs** limits results to pools under 24 hours old. Pool age can differ from token age.
3. Open a token for a chart, the point breakdown, risk flags and a link to the underlying market. Compare the chain and contract address before relying on a name or symbol.
4. Star tokens to track them beyond the discovery lists. Use the bell to set a minimum score for alerts across the filtered scanner or your watchlist. A token must newly qualify with a positive five-minute move. The first scan establishes the baseline.
5. Check **Signal log** to review observed changes, including losses. A token that starts below $1M and crosses it in the first 24 hours gets a time-to-$1M marker under its peak cap.

The Windows installer installs for the current user. It is unsigned, so Windows may show a publisher warning. The app keeps scanning while minimized. Closing it stops scanning. In a browser the page needs to be visible for periodic scans. Watchlists, filters, alert history and the signal log stay in local storage, separate for each browser profile and the desktop app.

## What the score measures

The [scoring rules](web/signals.js) award up to 30 points for 5m and 1h price gains, 25 for volume acceleration, 15 for buy share, 15 for trading activity and 15 for liquidity. Recent reversals, low or missing liquidity and a lack of sell transactions can reduce the score. The scanner uses reported market cap, never a fully diluted valuation as a substitute.

Volume acceleration divides the latest five-minute volume by the average five-minute volume in the preceding 55 minutes. For younger pools it shortens the baseline to the available history. It skips the ratio when there are fewer than ten baseline minutes or less than $100 in prior volume.

The log records qualifying scores of 70 or more with a positive five-minute move, both buys and sells, a $10K–$3M cap and at least $3K liquidity. Each record follows one chain and contract. It records the peak **observed** price and cap during the first day. The 24-hour price return uses the first available observation from 24h to 24h05m. Missed observations stay missing. The log keeps up to 400 records for seven days. Price changes exclude fees, slippage and the ability to sell.

**Scores describe recent trading. They have no validated predictive accuracy.** Promotions, wash trading, illiquid pools, holder concentration and malicious contracts can distort rankings. The scanner does not audit contracts. The [CFTC advisory on pump-and-dump schemes](https://www.cftc.gov/LearnAndProtect/AdvisoriesAndArticles/beware_virtual_currency_pump_dump.html) describes risks in thinly traded markets.

## Data and privacy

The client requests live quotes about once a minute from public endpoints. Coverage is selective and varies with provider availability, caching and rate limits. Click the live status to inspect coverage. The scanner keeps previous quotes marked stale during a total outage.

- [DEX Screener](https://docs.dexscreener.com/api/reference) supplies discovery profiles, boosts and pool quotes. The deepest matching pool is preferred.
- [Jupiter](https://jup.ag/) provides trending and actively traded Solana tokens, optional holder metrics and backup quotes.
- [GeckoTerminal](https://www.geckoterminal.com/) supplies trending pools and minute charts. [Powered by CoinGecko](https://www.coingecko.com/en/api).
- [pumpdata.fun](https://pumpdata.fun/) adds Solana launches and backup charts. Backup USD prices use the current SOL conversion rate. Dashed charts estimate historical prices from reported percentage changes when candle history is unavailable.

Public providers receive market requests directly, including addresses for followed tokens. There is no Capflare account database or trade execution.

## Development

Use Node.js 24 or later. The website has no build dependencies.

```sh
node serve.mjs
# Open http://127.0.0.1:4173
node --test tests/*.test.mjs
```

To build the Windows installer from Windows x64, use npm in the desktop directory.

```sh
cd desktop
npm ci
npm start
npm run smoke
npm run dist
```

The smoke test needs internet access. The output is `desktop/dist/Capflare-Windows-x64.exe`. The desktop renderer uses bundled web assets and an isolated Electron origin. Its public market data still requires connectivity.

GitHub Actions runs the tests and publishes only the `web/` directory to Pages on pushes to `main`. The custom domain is configured in GitHub Pages settings. Desktop downloads come from the latest GitHub Release.

Inter is bundled under its [SIL Open Font License](web/Inter-LICENSE.txt).
