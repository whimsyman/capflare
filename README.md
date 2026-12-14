# Capflare 3.0

[Live scanner](https://capflare.justloofy.dev/) · [Early setups](https://capflare.justloofy.dev/#setups) · [Wallet radar](https://capflare.justloofy.dev/#wallets) · [Performance](https://capflare.justloofy.dev/#signals) · [Desktop builds and SHA-256 checksums](https://github.com/whimsyman/capflare/releases/tag/v3.0.0)

Capflare watches small crypto markets for unusually broad buying, increasing volume and changes in liquidity. The website and desktop scanner work without a login. Connecting a wallet is optional.

## Desktop downloads

Choose **Desktop app** on the [scanner](https://capflare.justloofy.dev/). The browser recommends a download locally and leaves every version available. On macOS, a browser that reports the processor type gets the matching Apple silicon or Intel build. If those details are hidden, Universal includes both processors and macOS chooses at launch. A browser that identifies as “MacIntel” alone can be running on either processor.

- **Mac** · Open the DMG and drag Capflare to Applications. The app is ad hoc signed without Apple notarization. macOS may block it.
- **Linux** · Download the x86_64 or ARM64 AppImage, allow execution in the file properties and open it. Some distributions restrict sandboxed apps.
- **Windows** · The x64 installer installs for the current user. It is unsigned and Windows may show an unknown-publisher warning.

Check your file against `SHA256SUMS.txt` in the release. The web scanner is available if your system blocks an app.

## Compare a token with Phantom

The web Scanner and Setups start with **Phantom Explore · US**. The collector samples the first two [Solana directory](https://phantom.com/explore/solana) pages and the first Ethereum, Base and BNB Chain pages roughly every nine minutes. Only a matching network and contract qualify. The directory expires after 45 minutes if updates fail. **All markets** opens the wider scanner. The watchlist, exact-contract lookup, wallet activity and historical performance remain independent of this display filter.

The US view excludes known Solana xStocks and Ondo equity mints under [Phantom’s published regional rules](https://help.phantom.com/articles/feature-availability-by-region-36291719105299). The [reviewed contract snapshot](web/us-exclusions.js) comes from [Bitquery](https://github.com/bitquery/tokenized-stocks-api/tree/61d5601b57fe9ad865f3517e4795cc782b954dfc). Run `node scripts/update-us-exclusions.mjs --check` to verify the pinned data. New issuances and additional restrictions may be missing. Phantom [keeps wallet visibility criteria private](https://help.phantom.com/articles/51665009279251), so search results can differ from the extension.

Paste a public Phantom token link or full address into Search. Name searches include all market sizes. For identical names and tickers on the same network, compare the mints and prices in public directory order. **Show only this contract in scanner & setups** saves a local choice for that name, ticker and network. Clear it in the token view or **Data sources**. A missing quote never causes a saved choice to switch to a different token. Exact links of the form `#token/solana/<mint>` open the 24h chart.

For pools younger than a day, the 24h price view uses the first completed five-minute close in the pool’s launch interval when available. The label **since first close** distinguishes this return from a full day. Candlesticks retain the actual launch wick. The collector reserves one of its three historical price requests for an eligible new same-name listing when available. Those prices are used only for the matching pool’s chart.

Check the full address in token details and use **Open in Phantom** to compare the same network and contract. [Phantom can group assets by ticker](https://help.phantom.com/articles/understand-asset-pages-in-phantom-52633747656211). A public listing does not ensure identity verification, [a wallet price](https://help.phantom.com/articles/why-some-tokens-in-phantom-don-t-show-a-price-or-can-t-be-swapped-4406389241107) or the ability to swap.

Capflare uses USD quotes from the deepest matching DEX Screener pool returned, with Jupiter and GeckoTerminal fallbacks. The time shown is the sampled quote time, which can differ from the last trade. Provider timestamps and cache ages take precedence where available. Quotes expire after two minutes. When a recent comparison is available, a discrepancy of at least 10% relative to that second price excludes the quote from rankings, alerts and new performance measurements. Priority scans check Solana prices with [Jupiter](https://developers.jup.ag/docs/price) when available. Token details show both sources separately.

## Start with Setups

[Early setups](https://capflare.justloofy.dev/#setups) checks $10K–$1M market caps, at least $5K in liquidity, two-sided trading, price extension, recent drawdowns, and available risk flags. The list can be empty. Use **Under $100K** to narrow the cap range or **Tight range** to require a measured price range of 12% or less. These display filters are separate from alert settings.

- **Building** means the screen found some demand but still needs confirmation. Each card explains what to check.
- **Early** requires at least 60 evidence points, volume at least 1.25 times its comparison pace, sustained buying, and growth in participation, holders or liquidity. When enough prices exist, the current quote must sit inside a prior range no wider than 18%. The cold-start path requires additional participation and buying-volume evidence with limited price movement.
- **Filtered out** explains failed checks on other tokens within the cap range. Missing audit information can still leave risks undetected.

The [screening rules](web/setups.js) score buy demand (25), volume pace (20), participation (20), liquidity (15) and price compression (20), with deductions for risk. These points have no validated success rate. Levels use previous observations of the same pool over up to 30 minutes. The latest price is excluded from the prior high and low. A gap longer than 5¼ minutes breaks the history. Growth in rolling totals is distinct from actual net money flow.

**Track record** opens the signal log. **My setups** saves signals observed while this device is scanning. **Cloud setups** tracks the independent three-minute scanner and displays its 50 most recent entries. Each version records one qualifying Early observation per token per 24-hour window plus a five-minute grace period. They can see different tokens or record different entry prices. The summaries include failed moves and missing outcomes. The device keeps up to 300 setup entries and the collector keeps up to 600, for at most 14 days.

## Find early activity

1. Select **Building up** to see accumulation and acceleration. For the smallest assets, set **Filters → Maximum cap** to 100000. The web scanner starts at $10K with $3K or more in liquidity. Phantom Explore has no default upper cap. All markets starts with a $3M maximum.
2. Compare **Early** with **Momentum**. Early gives weight to growth in participation and liquidity, unusual volume and buy pressure while the price can still be flat. Momentum rewards strength already visible in the price. Both scores are rule-based rankings. Neither is a probability.
3. Open a token to inspect the [score components](web/flow.js), risk deductions, trading activity, chain and address. Risk checks include thin or falling liquidity, concentrated holdings, authority settings, suspicious turnover, a lack of sells, sampled developer sales and closely timed wallet activity where data is available.
4. Select a highlight or a row’s chart icon to change the scanner chart. Open a row for a larger chart, pool activity and risk checks. Use **5m**, **1h**, **6h** or **24h** to change the period. The chart fits the available history. Move the pointer, touch the plot or use the arrow keys to inspect a recorded value. Zoom with + and −, then move through time with the arrows or reset the zoom.
5. Search by name or paste a full Solana or EVM token contract for a direct pool lookup. Star a token to keep tracking it. Use the bell for early signals, breakouts or both. A saved token can also trigger a danger warning. **Setups → Setup alerts** selects the Early rule and uses your chosen scanner or watchlist scope. The first scan sets a baseline and repeat alerts for the same token and stage are limited to one per hour.
6. **Set a price alert** creates a one-time crossing alert above or below the current USD price. It checks consecutive observations from the same pool and source. After a restart or a gap over two minutes, it starts a new baseline. Manage these alerts from the bell. System notifications require opt-in.

### Reading a chart

- **Line** plots recorded closes and quotes. A dashed guide spans an interval with missing data. The cursor snaps to a recorded time. A confirmed quiet interval can carry a prior close without creating a new trade. The color follows the visible price move. Provider changes next to the period buttons may cover a longer window when the chart says “Partial range”.
- **Candles** needs at least two completed bars. The five-minute view groups swaps from the selected pool into five-second bars. Busy pools can exhaust the public trade history, in which case completed minute bars can give a longer view. When available, volume below the plot uses the same data. The final candle can predate the current quote.
- **Market cap** uses reported caps for the same pool and provider. A change requires a baseline within 65 seconds of the five-minute boundary or two minutes of a longer boundary. Price history alone cannot establish an earlier market cap.
- **≈ USD** indicates a converted trade series. It appears separately from the current USD quote. Unverified archive points and quotes from other pools are excluded from the chart. No trading activity, limited history or provider rate limits can leave a period with too few samples.

| Stage | Meaning |
| --- | --- |
| Accumulating | Multiple signs of buying or participation while the five-minute price move is between −3% and +8%, excluding +8% |
| Accelerating | Positive price momentum with increasing activity and demand |
| Breakout | Strong recent price and momentum readings |
| Overextended | Price has already moved sharply |
| Danger | Risk checks reached at least 60 points |
| Quiet | No other stage applies, including when the data is too thin |

A promoted token, high score or group of wallets is no assurance of real demand. Activity can be manipulated and the ability to sell is unverified. Even distinct wallets can have the same owner. See the [CFTC advisory on pump and dump schemes](https://www.cftc.gov/LearnAndProtect/AdvisoriesAndArticles/beware_virtual_currency_pump_dump.html).

## Phantom and wallet activity

Open [Wallets → Connect Phantom](https://capflare.justloofy.dev/#phantom) in a supported browser to share a public Solana address. On mobile, open the scanner in Phantom’s browser. The desktop app uses a browser handoff for connection. To follow an address in the desktop app, paste its public address into Wallets. Follow lists are local to each app or browser. Disconnecting keeps addresses you chose to follow until you unfollow them.

Capflare never requests recovery phrases, private keys, signatures or trade execution. **Open in Phantom** opens the token on supported networks. Check both the network and contract address independently.

Wallet radar samples pump.fun activity including large buys, sells and creator sales. Historical SOL received minus SOL spent omits unsold inventory and can differ from actual profits. Classification and early entry coverage depend on the provider. The trade list shows the current sample, separately from lifetime totals and the selected wallet’s recorded history. Converted dollar amounts are estimates.

## What runs when

- Full market discovery runs roughly once per minute in a visible browser tab or while the desktop app is running, including minimized. Capflare requests up to 24 priority quotes every ten seconds, including the open market, highlight cards, watched levels, saved tokens and developing setups. Providers can cache or throttle requests. The feed badge shows the last scan and coverage limits.
- The independent cloud collector runs every three minutes. It keeps recording public signals, chart observations and training data while your PC is off. No personal alert settings or followed wallet list are uploaded to the collector.
- Personal alerts require a visible browser tab or the running desktop app. The desktop app can forward new alerts to a Discord channel when you provide a webhook and enable forwarding. The URL is encrypted with the OS credential store. Delivery depends on channel permissions, connectivity and Discord rate limits.

## Validate the signals

**Signal log → Performance** shows the cloud study and current validation status. **Cloud log** contains recent shared observations. **Device log** contains locally observed signals including temporary gains and losses. An eligible stage starts a 24-hour watch. Price changes at 15m, 1h, 6h and 24h use the first observation within five minutes of each mark. Repeated observations cannot complete a checkpoint. Missing checkpoints remain missing. Older entries keep the values originally recorded. Peak and low values reflect available scans. The ledger tracks 2×, 5×, 10× and 100× moves plus the first observed crossing of $1M market cap. Results exclude costs and execution risk.

The Performance view also reports how many entries closed higher at each checkpoint, median changes, the middle half of outcomes and missing data. Each window must finish its five-minute grace period first. Token details show past cloud observations for the same network and first signal stage when at least 20 exits and 85% coverage are available. These results describe past signals before costs.

A separate forward model records qualifying tokens including quiet ones and evaluates a 2× price at the 24h endpoint under assumed costs of 1% per side. It withholds forecasts until at least 30 mature cohort days, sufficient examples, adequate coverage and independent time-split performance checks. Each network must independently meet the coverage, ranking, calibration and baseline comparison checks with at least 200 training, 75 calibration and 100 holdout entries. There is no guarantee it will pass. The historical launch chart is a separate pump.fun comparison measured from minute five using intraday peak market caps. It cannot establish live scanner performance. See [study design, missing data and limitations](research/README.md).

## Providers and storage

[DEX Screener](https://docs.dexscreener.com/api/reference) supplies discovery and trading data. [Jupiter](https://jup.ag/) provides Solana coverage, holder and activity metrics. [GeckoTerminal](https://www.geckoterminal.com/) supplies pool discovery and chart closes. [Powered by CoinGecko](https://www.coingecko.com/en/api). [pumpdata.fun](https://pumpdata.fun/) adds launches, wallet classifications, trade samples and backup Solana candles priced in SOL. [Meteora DAMM v2](https://damm-v2.datapi.meteora.ag/api-docs/openapi.json) supplies fallback five-minute candles for eligible pools. [Kraken](https://docs.kraken.com/api-reference/market-data/get-ohlc-data) supplies completed BTC, ETH and SOL benchmarks and historical SOL/USD rates matched to the close of each fallback bar. If rates are incomplete, the entire series uses one provider conversion rate. Converted bars carry an ≈ USD label and stay out of forecasts and return baselines. The benchmarks expire after ten minutes.

The collector records reliable Phantom directory quotes and other markets above $1,000 cap every three minutes with their source and pool when known. Older observations lack this information and expire as the archive rolls forward. The scanner chart and token detail view share a history cache. Only visible charts request additional candles from the browser.

The client sends market and wallet queries directly to the relevant providers. Chart requests can include the selected token address. Alert settings, watchlists, preferences and local observations are stored on this device. Active data and research state live in a private database schema. The public endpoint returns a limited market report and token chart observations.

## Development

Use Node.js 24. The website has no build dependencies.

```sh
node serve.mjs
# Open http://127.0.0.1:4173
node scripts/build-pages.mjs
node scripts/build-pages.mjs --check
node --test tests/*.test.mjs desktop/*.test.cjs
```

After editing the web source, run the release generator above before tests or packaging. Commit the updated web/index.html, web/style.css and web/release.json. The versioned asset URLs and import map keep modules and styles on one build. The desktop app reads the matching import map hash from the manifest. A published web session can offer a reload when a new build arrives.

Run the appropriate packaging command from the desktop directory. The macOS build requires a Mac.

```sh
cd desktop
npm ci
npm run dist:mac     # Intel, Apple silicon and Universal DMGs
npm run dist:linux   # x86_64 and ARM64 AppImages
npm run dist         # Windows x64 NSIS installer
```

Packages are written to `desktop/dist/`. The optional `npm run smoke` check uses live markets, OS-backed secure storage and a simulated Discord transport. GitHub Actions tests pushes to main and publishes only `web/` to Pages. The custom domain is managed in Pages settings. Releasing a desktop build and deploying the collector are separate operations.

The [collector](supabase/functions/capflare-scan/index.ts) uses a private schema, row-level security, Postgres Cron, pg_net and short-lived single-use invocation tickets. For an independent installation set the project URL in the SQL, web/cloud.js and the web CSP to your own deployment. Apply the migrations in order, deploy the function with its catalog module and shared web modules and platform JWT checks off because POST authenticates via a DB ticket, then test `select capflare.run_scan()` before applying [the schedule](supabase/schedule.sql). The public GET is read-only. To stop background runs, unschedule only the job named `capflare-scan-v2`.

Inter is bundled under its [SIL Open Font License](web/Inter-LICENSE.txt).
