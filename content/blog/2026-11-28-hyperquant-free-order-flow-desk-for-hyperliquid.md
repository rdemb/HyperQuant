---
title: "HyperQuant: a free order-flow desk for Hyperliquid traders"
description: "What HyperQuant does: footprint charts from the real tape, an order-book heatmap, liquidation maps built from on-chain positions and a forecast ledger anyone can verify. Free, no sign-up."
date: 2026-11-28T22:20:00+01:00
type: article
section: About HyperQuant
language: en
topic: hyperquant
summary:
  - "HyperQuant is a free web app for day trading on Hyperliquid, organised around the trading day: before, during and after the session."
  - "Order flow is computed from Hyperliquid's own trade tape and order book, and liquidation maps from positions read on chain."
  - "Every number is tagged LIVE, MODEL or SIM, missing data is shown as a dash, and the app never gives entry signals."
  - "No account, no API key, no paid tier. The code is open source under the MIT license."
---

HyperQuant is a web app for people who day trade on Hyperliquid. It puts the tools a futures trader expects from a professional platform into one place: footprint charts, an order-book heatmap, delta and CVD, volume profiles, a depth ladder with a live tape, liquidation maps and a record of forecasts that anyone can check. It runs in the browser at [hyperquant.tech](https://hyperquant.tech/), installs as an app on desktop and phone, and works in English and Polish. There is no sign-up and no paid version.

![HyperQuant In session screen: 15-minute BTC chart with the order-book heatmap, aggressor bubbles, maker walls, VWAP and session CVD, next to the live DOM ladder and the trade tape with TWAP slices](chart.webp)

The core markets are Bitcoin, gold and the S&P 500, which get every layer the project has. All other active Hyperliquid perpetuals, 357 at the end of November 2026, can be opened from the market picker or the command palette with live candles, tape, book and footprint.

## Why Hyperliquid changes what a trading desk can show

On most centralized exchanges, the public trade feed tells you little about who traded, and open positions are private. Tools built on that data have to infer order flow from candles and estimate liquidations from volume and assumed leverage.

On Hyperliquid, every trade on the public tape carries the aggressor side and the addresses of both counterparties, and the open positions of any account can be read through the public API, including the liquidation price the exchange calculates. HyperQuant uses this directly: delta, CVD and the footprint come from the real tape, the liquidation maps come from positions the scanner has read, and the panels that describe who is trading work from addresses without ever publishing one.

## The trading day in four screens

The app follows the order in which a day trader works. Each phase has its own screen, and the chart switches to a layout prepared for the question of that phase.

### Today

The first screen gives the day at a glance: a 24-hour dial with the Asia, London and New York sessions and a card for each core market with price, funding, open interest and 24-hour volume. A click on a card opens that market's chart.

### Pre-session

Before the session starts, the screen opens with four numbers about BTC: how readable yesterday's market was, how much liquidation fuel sits within 1% of the price, the typical width of the session's next hour, and the distance from VWAP. Below them sit the day map, the liquidation map with a cascade simulation, the US macro calendar (Fed, BLS, BEA) with a countdown, and funding on Hyperliquid next to Binance and Bybit.

![Pre-session screen: the Four numbers (yesterday's clarity, liquidation fuel within 1%, expected range width, distance from VWAP) above the 4-hour day map](pre-session.webp)

The auction context for the London or New York session compares the current VWAP bands, the initial balance and the previous day's profile with how roughly 200 past BTC sessions behaved, with Wilson intervals around each frequency. A liquidity panel shows book depth by UTC hour and what your order size would cost to execute at each hour.

### In session

This is the chart, built on TradingView's Lightweight Charts engine with live Hyperliquid data. The footprint changes with zoom: a plain candle from far away, a volume profile inside the candle closer in, and numbers on every price row up close. It has Bid × Ask, Delta and Volume styles, the point of control, the 70% value area, diagonal imbalances and stacked zones.

On top of the candles you can turn on the order-book heatmap, bubbles for aggressive orders above a market-adjusted size, maker walls, icebergs (a maker that absorbed more than its level ever showed in the book), large resting orders and whale positions. Whales appear under a pseudonym that changes every UTC day, so no address is shown.

The indicator list covers daily and session VWAP with standard-deviation bands, visible-range and fixed-range volume profiles, a TPO day profile, the initial balance with its 1.5× and 2× extensions, the previous day's high and low, session opens and liquidation clusters. Delta and CVD can reset at each session, at the UTC day or at the week, and optional panels compare Hyperliquid's CVD and open interest with Binance and Bybit.

Layouts set the chart for one question in a single click: Day map and Fuel and hours before the session; Cockpit, Auction and open, and Big hands during it; Day review after it. On wide screens you can split the view into two or four charts, each with its own market and timeframe. The drawing tools work like TradingView's, including anchored VWAP, a fixed-range profile and a measuring tool that reports tape volume and delta.

The last 24 hours of tape and book come from a server recording, so the footprint, CVD and heatmap are full from the first second, and the same recording drives a replay at 1×, 5×, 15× or 60× speed with a link to any moment.

Price alerts can fire on a touch, on one to three candle closes beyond a level or on a reclaim, with an optional delta filter, active hours and linked pairs. A squeeze alert needs no level: it fires when price moves a set percentage within ten minutes while open interest falls. With 24/7 notifications switched on, the server watches up to 30 alerts per device and sends a Web Push even when the page is closed, still without an account.

Next to the chart sits a column built for reading the book and the tape together. The ladder shows size, order count and average order per price level, which separates one large order from a crowd of small ones, with a 15-minute heat strip at each price. When a large level disappears, the column compares book snapshots and says whether it was eaten by trades, moved to nearby prices or pulled. The tape glues the slices of a TWAP order into one row, lists TWAPs still running, and shows who absorbs aggressive orders.

### Post-session

After the session, the Day review layout puts the day's volume profiles, initial balance, the previous day's levels and VWAP on a 30-minute chart. The session review shows the day type, value-area migration, how the initial balance resolved and whether the range matched the expected one.

![Post-session Day review layout: 30-minute BTC chart with daily volume profiles coloured by aggressor side, initial balance, PDH and PDL, VWAP and session boundaries](day-review.webp)

The trade journal keeps setups in a fixed template (context, location, trigger, execution, invalidation) and trades with their result in R, maximum adverse and favourable excursion and the auction context at entry, rebuilt from one-minute candles. Statistics per setup come with uncertainty: hit rate with a Wilson interval, mean R with a bootstrap interval, profit factor. The journal is stored in your browser and can be exported as JSON.

## Order Flow and Markets

The Order Flow screen is a separate workspace for the book: a liquidity heatmap of the last 5, 15 or 60 minutes with the best bid and ask, aggressor bubbles over it, the price ladder with depth and executed volume, and the live tape.

![Order Flow screen: price ladder with bid and ask depth per level next to the live trade tape](order-flow.webp)

The Markets page lists every Hyperliquid market with open interest, volume and funding. Its second tab groups stocks, indices and commodities that several HIP-3 deployers list under the same name, such as NVDA, GOOGL and AAPL, and compares mark price, oracle price, funding and open interest between venues. A market with the same name but a price more than 5% away from the largest venue is kept apart, which keeps STX on the main exchange (Stacks) separate from STX at a HIP-3 deployer (Seagate).

## Data from the scanner

A small server process, the scanner, does the work a browser cannot do alone. It keeps a book of about 50,000 Hyperliquid addresses, reads their positions on a schedule and records 24 hours of tape and book for BTC and a few other markets. From that it publishes:

- liquidation maps for BTC and for any other main market where it sees at least 30% of open interest in fresh readings, which on 28 November meant ETH, SOL, ZEC, NEAR and XMR ([how the maps work](../2026-11-28-liquidation-maps-from-on-chain-positions/));
- a tape of realised liquidations, each confirmed by the account's fills;
- cohort flow, which splits BTC buying and selling between market makers, statistically informed traders, whales and everyone else, hiding any group too small to stay anonymous;
- the whale layer and the 24-hour recording used by replay.

Everything lands in a public [GitHub repository](https://github.com/rdemb/hyperquant-data) as JSON files without addresses. A relay on Cloudflare's free plan pushes each new version to open tabs within seconds, so the page does not wait for the repository and its cache.

## A forecast ledger anyone can check

Every 15 minutes the desk writes down its BTC forecasts before the outcome is known: quantiles of the 1-hour and 4-hour return from a seasonal log-HAR model with filtered historical simulation, and the probability of touching each important level. Each entry is chained to the previous one with SHA-256 and timestamped through OpenTimestamps, so an entry cannot be rewritten after the fact without breaking the chain. An independent check re-verifies the whole ledger every six hours, and the [results page](https://hyperquant.tech/en/results/) scores every forecast, hits and misses alike, with CRPS and Brier scores against simple baselines.

## Learning and research

The Lessons section has six "What would you do?" exercises on real BTC days. The chart stops at a decision point, you answer or mark your invalidation level, the reasoning is scored, and the rest of the day is revealed candle by candle. Next to them sit an atlas of the chart's indicators and the Folklore lab, which tests ten popular day-trading rules, such as round numbers, sweeps of the previous day's high and low, or the initial balance breakout, against recorded data with a pre-registered forward test.

![Lessons screen: six exercises on real BTC days from 20 to 24 October 2026, from basics to the footprint](lessons.webp)

The Research section is for tools outside the flow of the day: Hyperliquid's HIP-4 outcome markets compared with the desk model's probability for the same question, order-book models from the literature (order-flow imbalance, Hawkes processes, the microprice), VPIN, Kyle's lambda and the Hurst exponent.

For AI assistants there is `hyperquant-mcp`, a read-only MCP server on npm that gives Claude Desktop and other MCP clients the same BTC market context (`npx -y hyperquant-mcp`).

## The rules behind every number

Every value in the app carries a tag: LIVE for real data, MODEL for the output of a documented model, SIM for simulations. When data is missing, the app shows a dash and the reason, never a placeholder number. The Sources page lists the source, method and refresh rate of each number.

The app describes the market and does not suggest entries. There are no buy or sell arrows and no automatic long or short calls; models are labelled as models, and historical frequencies come with their uncertainty.

Hyperliquid's public API is the core. Binance, Bybit, OKX and Coinbase data is opt-in and off by default: when you switch it on, your own browser makes the connection. The journal, drawings, alerts and settings stay in your browser. Aggressive buying is shown in azure and aggressive selling in ember, a pair chosen to stay distinguishable for colour-blind readers.

## Free by design

The cost of one more user is close to zero, and that is what keeps HyperQuant free. The site is static, your browser reads Hyperliquid directly, and the scanner and the relay run once for everyone. The header shows how many HyperQuant tabs are open right now, counted without accounts, cookies or stored IP addresses.

The project is open source under the MIT license, with more than 4,000 automated tests in continuous integration. You can open it at [hyperquant.tech](https://hyperquant.tech/), read the code on [GitHub](https://github.com/rdemb/HyperQuant), or run your own copy. If the desk is useful to you, a star on GitHub helps other traders find it, and bug reports and ideas are welcome as issues.
