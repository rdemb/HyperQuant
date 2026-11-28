---
title: "Free ETH and SOL liquidation maps from real Hyperliquid positions"
description: "HyperQuant now maps liquidations for ETH, SOL, ZEC, NEAR and XMR from positions read on Hyperliquid, with coverage and data age on the chart. No account, no fee."
date: 2026-11-28T22:15:00+01:00
type: article
section: Liquidation maps
language: en
topic: hyperquant
summary:
  - "Besides BTC, HyperQuant now publishes liquidation maps for ETH, SOL, ZEC, NEAR and XMR. HYPE gets one whenever its data is fresh enough."
  - "Every bucket is built from positions read on Hyperliquid, using the liquidation price the exchange itself reports for each position."
  - "A market only gets a map when the scanner sees at least 30% of its open interest, in readings with a median age of 30 minutes or less."
  - "The maps are free, need no account, and the data sits in a public repository you can check."
---

At 21:11 UTC on 28 November, with ETH at $1,646, the scanner counted $15.2 million of long positions that Hyperliquid would liquidate around $1,582, 3.9% below the price. Above the price, the largest group was $23.5 million of shorts around $1,817. Until today HyperQuant drew this kind of map for BTC only. From now on it does the same for every main Hyperliquid market where the data is good enough, which on 28 November meant ETH, SOL, ZEC, NEAR and XMR.

![ETH 4-hour chart on HyperQuant with the liquidation clusters layer: shorts of $23.5M and $3.2M near $1,815, $5.2M near $1,737, longs of $15.2M near $1,582](eth-liquidation-clusters.jpg)

## Where the numbers come from

Hyperliquid runs its order book on its own chain, and its public API returns the open positions of any account: size, entry price and the liquidation price the exchange calculates for that position. HyperQuant's scanner keeps a book of about 50,000 addresses, taken from the public leaderboard and from accounts that appear on the BTC trade tape. It reads those accounts on a schedule, drops each position's liquidation price into a price bucket and publishes the sum of each bucket.

Most liquidation heatmaps for centralized exchanges have to be estimated, because those exchanges do not publish positions. They work from volume, open interest and an assumed spread of leverage. On Hyperliquid the positions can be read directly, so this map is a measurement of the accounts the scanner has seen. It has a different weakness: it can only show those accounts, and it says how many it sees.

No address leaves the server. The published file holds bucket totals, and a bucket with fewer than three positions has its total rounded so that a single trader cannot be picked out.

## Coverage and age are part of the map

Two numbers decide how much a map is worth, and the layer description on the chart shows both.

Coverage is the size of all positions the scanner has read divided by twice the open interest, since Hyperliquid counts open interest on one side of the market while the scanner sees both. Age is the median time since each position was last read, weighted by its dollar size, so a large position counts for more than a small one. At 21:11 UTC the BTC map covered almost half of open interest with readings under three minutes old, while the newer maps covered about 40% with readings 14 to 20 minutes old:

| Market (price) | Coverage | Age | Top long cluster | Top short cluster |
| --- | --- | --- | --- | --- |
| BTC ($59,293) | 48.8% | 2.7 min | $23.3M at 57,100 (-3.7%) | $68.9M at 61,500 (+3.7%) |
| ETH ($1,646) | 42.3% | 20.3 min | $15.2M at 1,582 (-3.9%) | $23.5M at 1,817 (+10.4%) |
| SOL ($70.39) | 40.4% | 13.7 min | $3.2M at 65.1 (-7.5%) | $4.3M at 80.7 (+14.6%) |
| ZEC ($719.06) | 40.4% | 13.6 min | $12.3M at 683 (-5.0%) | none above $1M |
| NEAR ($2.945) | 43.0% | 13.9 min | $10.4M at 2.775 (-5.8%) | none above $1M |
| XMR ($419.22) | 41.4% | 13.9 min | none above $1M | none above $1M |

Roughly 40% coverage means the other 60% of positions exist but are not on the map, so a map shows where the part the scanner has read is concentrated, not the whole market.

Some markets were lopsided. ZEC had $16.2 million of long liquidations within 15% of the price against $1 million of shorts, and NEAR had $10.7 million against $0.1 million. On BTC the two sides were close: $264 million of longs and $238 million of shorts.

## Why HYPE comes and goes

A market only gets a map when three conditions hold: at least 30% of open interest is covered, the size-weighted median age of the readings is 30 minutes or less, and there are at least 50 positions. When one of them fails, the market has no map and the chart explains which condition is missing. HYPE is the current example. At 21:10 UTC its coverage was 37.6%, but its readings were 34 minutes old, so it had no map at that moment. The map returns on its own once the readings are fresh enough.

Getting the other markets over these limits took a change in the scanner. Its reading schedule was built around BTC, so an account holding only ETH or HYPE was read about once a day, which was too slow for a map made from fresh readings. A second queue now reads around 60 accounts a minute for the other markets. An account moves up that queue the longer it has gone unread and the larger its share of a market's positions. After the same time without a read, a tenth of NEAR's positions ranks the same as a tenth of ETH's, even though the ETH position is worth far more. Within ten minutes of the change, coverage of these maps went from between 19 and 27% to between 35 and 39%. All of this runs on Hyperliquid's free public API, well inside its request limits.

## How to read a cluster

Long liquidations sit below the price and short liquidations above it. A cluster is the dollar value of positions whose liquidation price falls in that range. If the price reaches it, Hyperliquid closes those positions at market, which means forced selling for longs and forced buying for shorts.

A cluster is not a forecast that the price will go there. Traders add margin or close positions before they are liquidated, the readings are minutes old, and around 60% of positions are not counted at all. It tells you where forced orders would appear if the price moves that far, based on what the scanner has read.

Buckets are about 0.1% of the price wide: $50 on BTC, $2 on ETH, $0.05 on SOL and $0.0025 on NEAR. On the chart, neighbouring buckets are merged into ranges of about 0.25% of the price, and the layer labels the three largest ranges on each side that hold at least $1 million.

![SOL 4-hour chart on HyperQuant with the liquidation clusters layer: shorts of $1.3M near $74.7 and longs of $3.2M near $65.1](sol-liquidation-clusters.jpg)

## Using it

Open the [chart](https://hyperquant.tech/#charts?m=ETH), pick ETH, SOL, ZEC, NEAR or XMR, then switch on "Liquidation clusters" in the Layers menu (in the Cockpit layout it sits under "All layers and indicators"). The layer description shows the coverage and age of the current map. If the market has no map, the description says why and lists the markets that have one.

The scanner rebuilds the maps every minute, and an open tab receives the new version within seconds through the live channel, without reloading the page. The same data is public in the [hyperquant-data repository](https://github.com/rdemb/hyperquant-data): one file per market in `liq-map/`, and `status.json` lists the markets that currently have a map (`liqMaps`). Its `liqMapWhy` field gives every main market's coverage and age, and the reason when it has no map.

## Stocks and commodities are next

Hyperliquid also lists stocks and commodities, such as gold, NVDA and S&P 500 contracts, run by HIP-3 deployers. Reading those positions takes separate requests for each deployer, so before promising maps for them we are measuring how many reads it would take to reach the same 30% coverage.

HyperQuant is free and open source under the MIT license. If the liquidation maps are useful to you, a star on [GitHub](https://github.com/rdemb/HyperQuant) helps other traders find the project, and issues with ideas or errors you spot are welcome there.
