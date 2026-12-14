# Capflare validation

## Prospective scanner model

The question is whether an eligible token's USD price is at least twice its entry price after modeling a 1% cost on each side. The label uses the first valid quote from 24 hours through 24 hours and 15 minutes after entry. The net multiple is `exit / entry × 0.99²`. These marks do not simulate an order. Liquidity, changing pools, slippage, chain fees, taxes and an inability to exit can make realized returns worse.

The cohort includes quiet tokens and high scores alike. Entry requires the scanner's activity and risk checks, a $10,000–$3 million reported market cap and at least $5,000 of liquidity. Features are frozen when first eligible. A token can re-enter after its current observation settles. Exits remain eligible for measurement after risk or liquidity deteriorates. Each chain and address pair has at most one open entry.

The 17 bounded features describe capitalization, liquidity, age, 5m and 1h returns, volume acceleration, trade count, turnover, buy share, early flow, risk, organic score and availability, concentration, liquidity and holder changes, and promotion. A regularized logistic regression learns from the oldest partition. A later partition fits a sigmoid to its logits for [probability calibration](https://scikit-learn.org/stable/modules/calibration.html). Both fits are frozen for evaluation on the latest partition. Two entire UTC entry days between adjacent partitions separate each forecast from earlier outcomes. The split rolls forward with each retraining and retains up to 60 days of observations. The test results are rolling diagnostics, not a permanent independent test.

Publication requires all of the following conditions.

- At least 30 UTC days of mature entries, 85% endpoint coverage overall and on test, and a labeled exit within 48 hours. Missing outcomes remain counted and are excluded from fitting and return metrics. Disappearing or delisted tokens can bias the measured sample toward survivors.
- At least 800 training, 300 calibration and 400 test observations, including at least 40, 15 and 20 examples respectively of each class.
- Positive calibration slope, test ROC AUC ≥0.60 and top-tenth hit rate ≥1.25 times the test event rate. Ties at the boundary get proportional weight.
- Lower mean squared probability error (Brier score) than a constant probability equal to the calibration event rate. This must hold overall and on at least 60% of a minimum of seven test days. Expected calibration error across ten fixed probability bins must be at most 0.05 and at most 35% of the test event rate.
- The selected network has at least 200 training and 100 test observations. Quotes expire after five minutes and fits after 36 hours. The skill checks apply to the pooled sample. Thresholds are engineering choices, not guarantees.

Published probabilities are conditional on this discovery universe and observed outcomes. An intraday 2× spike that fades before the endpoint does not qualify. The signal ledger separately tracks highs actually seen during a scan. Repeated tokens, shared wallets, promotions, correlated trading days and changes in provider coverage limit generalization.

### Storage

Pass `dueQuotes(active, now)` to the feed as extra watchlist addresses. Pass fresh measured quotes to `splitCohort(updateCohort(active, tokens, now))`. Replace the active state and append the returned archive in one transaction. A row without `end` is open. A closed row with `net: null` missed the endpoint. Train periodically on archived and active rows together. Use the same clock in milliseconds. Keep the rows private and serve the JSON model. For a local store, `updateCohort` also accepts the combined array.

## Separate historical study of pump.fun launches

The [pumpdata.fun daily records](https://pumpdata.fun/record.json?day=2026-12-12) measure peak **market cap** relative to the mark at five minutes after creation, through the following 24 hours. The provider includes launches with a priced trade by minute five, capitalization at or above its floor and coverage of the outcome window. Its convention assigns 1× to launches without a subsequent priced trade. No trading costs are deducted. Of 2,601,729 launches from October 13 through December 12, 2026 UTC, 1,396,946 met the measurement criteria. The scanner and this historical population have different selection rules.

Only the deployer's launch count, prior graduation bucket and first ten seconds' buyer count are used. The study pools over insider share and curve state because the live lookup may provide later values. It also ignores provider match outcomes and retrospective wallet classifications. Each training group gets 100 pseudo-observations at the training-wide event rate. For each threshold, the model ranks holdout launches using the smoothed training frequency. All launches within a bucket receive the same estimate. The constant comparison uses the training event rate and the calibration error is weighted by bucket size.

Training covers 1,025,467 measured launches through November 26. November 27–28 are excluded from evaluation to let the latest labels mature. The November 29–December 12 holdout has 327,640 measured launches. These are retrospective results for a single time period. The top tenth is selected across the entire test period with proportional ties. It does not simulate executable trades.

| Peak | Hits | All holdout launches | Top tenth | AUC |
| --- | ---: | ---: | ---: | ---: |
| ≥2× | 6,357 | 1.940% | 6.334% | 0.727 |
| ≥5× | 1,877 | 0.573% | 2.084% | 0.766 |
| ≥10× | 901 | 0.275% | 0.994% | 0.775 |
| ≥20× | 433 | 0.132% | 0.480% | 0.785 |

For an individual launch, the detail view can show raw reference rates from all 61 days for the same three buckets. The [provider lookup](https://pumpdata.fun/openapi.json) must return a matching mint and a known bucket with at least 500 measured observations. Capflare requires an age of at least five minutes and creation on or after December 14, 2026 at 00:05 UTC, after the last possible study outcome. Rates describe the historical cohort from minute five. They do not imply that the selected token passed the provider's historical floor or that the same gains remain available from its current price.

### Reproduction

- Run `node research/launch-study.mjs` to rebuild the study offline from [aggregate counts](./launch-counts.json). Each group contains the number measured and cumulative counts at 2×, 5×, 10× and 20×, in order. There is no distinct 100× bucket.
- Run `node research/launch-study.mjs --refresh` to reconstruct the counts from daily [pumpdata.fun records](https://pumpdata.fun/record/days.json), using the operating system's temporary `capflare-launch-study` cache. Each day must match the requested date and horizon, and the grouped totals must reconcile to that day's outcomes. The SHA-256 digest covers the original daily JSON responses concatenated in ascending day order. Upstream revisions can change this digest.
- Run `node --test tests/model.test.mjs` for model and cutoff checks. Artificial observations are confined to tests.
