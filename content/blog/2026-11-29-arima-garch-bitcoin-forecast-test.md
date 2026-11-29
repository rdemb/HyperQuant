---
title: "Does ARIMA forecast Bitcoin better? A pre-registered test on our ledger"
description: "A reader asked if ARIMA would beat HyperQuant's BTC forecasts. We scored ARIMA and AR(1)-GARCH(1,1) on 3,640 logged forecasts, with the rules committed to git before the run."
date: 2026-11-29T15:45:00+01:00
type: article
section: Research
language: en
topic: hyperquant
summary:
  - "ARIMA lost to the HyperQuant model on 1-hour BTC returns (p = 0.0002) and did no better than a normal distribution with 30-day volatility."
  - "AR(1)-GARCH(1,1) with Student-t errors came close. Its gap to our model was not significant on either horizon."
  - "On 4-hour returns, 38 days of data could not separate any model from the benchmark or from each other."
  - "The plan, code and results are in the public repository, so anyone can rerun the test."
---

Under our Facebook post about HyperQuant, a reader asked a fair question: would a plain ARIMA model, the textbook tool for time series, forecast Bitcoin better than the model behind our forecast ledger? We could answer it with data rather than opinion. The ledger already holds every BTC return forecast the desk has written since 22 October, each one recorded before the outcome was known, so we fitted ARIMA on the same hours and scored both the same way.

Short answer: no. ARIMA did no better than the simple benchmark the ledger already uses, and on 1-hour returns it lost to our model by a margin that is unlikely to be chance. We also tested ARIMA with a GARCH variance, the usual fix for ARIMA's constant volatility. That one came close to our model, and the difference between them was too small to call.

![Forest plot of CRPS skill against the normal benchmark. 1-hour returns: HyperQuant model +1.7%, ARIMA +0.0%, AR(1)-GARCH(1,1) +1.4%. 4-hour returns: HyperQuant model +1.3%, ARIMA +0.3%, AR(1)-GARCH(1,1) +1.5%. The 4-hour intervals all cross zero.](crps-skill-arima-garch.png)

## The models

Every 15 minutes the desk writes 13 quantiles of the BTC log return over the next hour and the next four hours. Our model is a seasonal log-HAR on hourly Garman-Klass variances, which forecasts volatility from the last hour, day and week, adjusted for the usual shape of the trading day. Filtered historical simulation then turns that volatility into a full distribution using the model's own past 5-minute residuals. Each forecast also carries a benchmark: a normal distribution whose width is the standard deviation of hourly returns over the last 30 days.

The two challengers were fitted fresh every hour on the last 720 hourly returns (30 days), using only candles that had closed before the forecast was written:

- **ARIMA(p,1,q)** on log price with drift. At each fit, the order with the lowest AIC was chosen from p and q between 0 and 2. The forecast distribution is normal, with the variance statsmodels gives for one step (1 hour) and four steps (4 hours).
- **AR(1)-GARCH(1,1) with Student-t errors**, from the Python `arch` package. The 1-hour quantiles are analytic. The 4-hour quantiles come from 4,000 simulated paths, with the random seed fixed to the hour so the result repeats exactly.

ARIMA models the mean of returns and assumes a constant variance. GARCH keeps a simple mean and lets the variance react to recent moves, which is closer to what our model does.

## Rules fixed before the run

The test plan and the code were committed to the repository at 13:03 UTC on 29 November, before any result was computed ([commit 27625c1](https://github.com/rdemb/HyperQuant/commit/27625c1)). The plan fixed the dataset, the models, the score and the decision rule:

- **Data:** every settled 1-hour and 4-hour return forecast in the ledger from 22 October to 29 November 12:00 UTC. That gave 3,640 forecasts for 1 hour and 3,628 for 4 hours. The quantiles and outcomes were taken from the ledger exactly as written.
- **Score:** CRPS computed from the 13 quantiles, the same formula as on the [results page](https://hyperquant.tech/en/results/). Lower is better.
- **Significance:** a Diebold-Mariano test on the CRPS differences, with Newey-West variance because forecasts written 15 minutes apart overlap.
- **Rule:** a model wins if its mean CRPS is lower and p < 0.05, loses in the mirror case, and otherwise it is a tie. No changes to the models or the data after seeing results.

Two commits followed the plan. One added retries after GitHub rate-limited the ledger downloads, and the other added a small plotting script. Neither touched the models or the scoring.

## Results

CRPS is in basis points of log return. Skill is the CRPS improvement over the benchmark. The 80% band runs from the 10th to the 90th percentile of each forecast and the 95% band from the 2.5th to the 97.5th. A well calibrated forecast covers about 80% and 95% of outcomes.

1-hour return, 3,640 forecasts:

| Model | CRPS | Skill | 80% / 95% band |
| --- | --- | --- | --- |
| HyperQuant model | 25.65 | +1.7% | 84.4% / 94.5% |
| AR(1)-GARCH(1,1), t | 25.74 | +1.4% | 77.2% / 93.2% |
| ARIMA(p,1,q) | 26.08 | +0.04% | 81.8% / 91.5% |
| Normal benchmark | 26.09 | 0 | 81.8% / 91.4% |

4-hour return, 3,628 forecasts:

| Model | CRPS | Skill | 80% / 95% band |
| --- | --- | --- | --- |
| HyperQuant model | 52.97 | +1.3% | 84.4% / 93.8% |
| AR(1)-GARCH(1,1), t | 52.86 | +1.5% | 76.6% / 91.4% |
| ARIMA(p,1,q) | 53.48 | +0.3% | 80.0% / 89.4% |
| Normal benchmark | 53.65 | 0 | 80.7% / 90.0% |

The tests, applying the rule above:

| Comparison | 1 hour | 4 hours |
| --- | --- | --- |
| ARIMA against our model | loses, p = 0.0002 | tie, p = 0.33 |
| GARCH against our model | tie, p = 0.47 | tie, p = 0.82 |
| ARIMA against the benchmark | tie, p = 0.87 | tie, p = 0.67 |
| GARCH against the benchmark | wins, p = 0.004 | tie, p = 0.060 |
| Our model against the benchmark | wins, p = 0.00001 | tie, p = 0.078 |

A skill of 1.7% sounds small, and it is. Most of the CRPS on an hourly return is noise that no model can remove, because nobody knows which way the next hour goes. What a model can get right is the width and shape of the distribution, and that is where the gains on this scale come from.

## Why ARIMA added nothing

AIC picked ARIMA(0,1,0), a random walk with drift, in 414 of the 912 hourly fits. ARIMA(1,1,1) came next with 297 and ARIMA(2,1,2) with 182. Even when the AR and MA terms were used, they did not move the forecast enough to matter. With a constant variance estimated over 30 days, ARIMA's forecast is close to the benchmark's: about the same width, with a slightly different centre. The scores match that, at 26.08 against 26.09.

The drift did not help either. BTC fell from about $81,700 to about $59,000 during the test, yet a drift estimated over the previous 30 days did not improve the next hour's forecast.

## Why GARCH came close

GARCH updates its variance every hour from the latest moves, so it captures volatility clustering, the same effect our model forecasts from realised variance. The fitted Student-t had a median of 2.95 degrees of freedom, which means very fat tails: a narrow centre and rare large moves.

The two models are wrong in opposite ways. Our model's 80% band covered 84% of outcomes on both horizons, so it was too wide in the middle, and at 1 hour only 13% of outcomes landed in the top fifth of its distribution instead of 20%. GARCH's 80% band covered 77%, so it was too narrow, and at 1 hour it had too many outcomes in its bottom tenth (13% instead of 10%). Both got the 95% band roughly right at 1 hour. Their average scores ended up almost the same.

For us the useful finding is the width of the centre. A distribution with a narrower middle and fatter tails might score better than the one we publish now, and this test gives us a concrete competitor to measure that against.

## Limits

- **Short sample.** 38 days, mostly in a falling market. Forecasts written 15 minutes apart overlap, so the 4-hour set holds only about 230 non-overlapping windows. That is not enough to separate differences of one or two percent, which is why every 4-hour comparison is a tie.
- **Different information.** The challengers saw only closed hourly candles. Our model also uses 5-minute candles and a time-of-day profile. The plan stated this before the run, and it favours our model, so a tie with GARCH is a good result for GARCH.
- **Fit warnings.** The libraries raised 512 warnings across 912 hourly fits. In a sample of 30 hours they all came from ARIMA, mostly maximum likelihood not fully converging. The plan said to count warnings and keep the fits, and we did.

## Check it yourself

The plan, the code and the full results are in [scripts/research/arima](https://github.com/rdemb/HyperQuant/tree/main/scripts/research/arima) in the HyperQuant repository. The script downloads the ledger from the public [hyperquant-data repository](https://github.com/rdemb/hyperquant-data) and hourly candles from Hyperliquid's public API, then writes `results.json`. A full run takes about an hour and a half on four cores:

```bash
cd scripts/research/arima
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python run.py
```

The ledger keeps growing every 15 minutes, so anyone can repeat the test on later data, with a cutoff the forecasts could not have known about.

Thanks to the reader who asked. Questions like this make the desk better, and they are welcome under any of our posts or as issues on [GitHub](https://github.com/rdemb/HyperQuant). If this kind of open testing is useful to you, a star there helps other traders find the project.
