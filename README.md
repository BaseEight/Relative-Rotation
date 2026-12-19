# Relative Rotation Graph

An interactive Relative Rotation Graph (RRG) for sectors, stocks, ETFs and global indexes. It shows which names are leading, weakening, lagging or improving against a benchmark, and how they have moved over time.

Needs [Node.js](https://nodejs.org) 18 or newer. There is nothing to install.

## Run it

```
node rrg.js --serve
```

Then open http://localhost:8765. This version can search for and chart any ticker Yahoo Finance has.

To write a single page you can open without a server:

```
node rrg.js
```

This creates `rrg.html` with every preset built in.

## Website

https://baseeight.github.io/Relative-Rotation/

GitHub Actions rebuilds it with fresh prices on weekdays after the US market closes. To update it at any other time, open the **Actions** tab, choose **Update website**, and click **Run workflow**. If a download fails, the last good version stays up.

## Features

- Presets: S&P 500 sectors, the top holdings of each sector, Magnificent 7, global markets and indexes, space stocks, and homebuilders
- Custom lists: search by ticker or company name and pick any benchmark
- Weekly bars (3 years) and daily bars (1 year)
- Playback, adjustable tails, and light and dark mode

## Options

| Option | What it does |
|---|---|
| `--list` | Print the presets and exit |
| `--preset tech,energy` | Only include these presets |
| `--tickers AAPL,MSFT --bench QQQ` | Chart your own list against a benchmark |
| `--window 14` | Lookback, in bars |
| `--tail 10` | Default tail length |
| `--smooth 3` | Smoothing, in bars (1 turns it off) |
| `--out file.html` | Output file name |
| `--port 8765` | Port for `--serve` |
| `--artifact [dir]` | Write a folder of files for publishing as a claude.ai artifact, including prices for every US-listed stock and ETF |
| `--site [dir]` | Write the same files as a normal website, for GitHub Pages |
| `--presets-only` | With `--artifact` or `--site`, skip the full US symbol list |

## Files

- `rrg.js`: presets, price downloads, page builder and local server
- `universe.js`: symbol list and prices for every US stock and ETF (used by `--artifact` and `--site`)
- `rrg-template.html`: the page itself, including the chart and the RRG math
- `.github/workflows/pages.yml`: rebuilds the website with fresh prices after each US market close

To add or change a preset, edit `PRESETS` in `rrg.js`.

## Method

The original JdK RS-Ratio and RS-Momentum formulas are proprietary. This is an open approximation, so values won't match StockCharts or Bloomberg exactly:

```
RS          = EMA(100 * price / benchmark, smooth)
RS-Ratio    = EMA(100 + zscore(RS, window), smooth)
RS-Momentum = EMA(100 + zscore(1-bar change of RS-Ratio, window), smooth)
```

## Data

Prices come from Yahoo Finance's unofficial endpoints, which can change or limit requests at any time. The US symbol list comes from Nasdaq Trader. Downloaded prices are not stored in this repository; the website carries its own copy.

Preset holdings are fixed lists and drift from the real funds over time.

For information only. Not investment advice.
