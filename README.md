[![](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/Idnafaa/breadth-tide-solana-hourly/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/Idnafaa/breadth-tide-solana-hourly/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)

# Breadth Tide — Hourly Solana Trading Bot

A TypeScript bot for the make.fun Hourly Solana Trading Bot Challenge
(Dec 23): 72 hourly bars across FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH
and WIF, ranked by net PnL on a final window collected after the deadline,
with a prize only for beating buy-and-hold.

Strategy: stay invested, cut the weakest name once, late. The first
tradable bar seeds 94% of capital in equal slices of every symbol. At
bar 46 each symbol is scored on volatility-normalised momentum (30h and
3h), its gap to an 18h EMA (slight mean-reversion tilt), and distance
below its window high; the worst name is sold whole and, on the next bar,
the best six are topped up toward an exposure budget driven by market
breadth and median drift, cut to a third when the median name is down
more than 5.4% over the lookback. No stops or trims: on hourly bars they
mostly whipsaw and pay fees.

Tuning: 2,700 variants scored on rolling 72-hour windows of earlier dev
bars plus a mirrored bull twin of each (130 windows), close-decide /
next-open fill at 15 bps a side. Nothing beat buy-and-hold robustly on
the median, so the shipped parameters are the balanced plateau centre
rather than the bear-tilted single best: median excess about −3 USDC
against buy-and-hold, beating it in about 49% of windows, q75 PnL about
+305 USDC, worst drawdown about 10%, median 14 trades — better on
median, q25 and beat rate than the previously shipped variant on the
same windows.

Bounty: https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e

## Run it

The grader runs `main.ts` (Node 22) against the bars-replay harness;
`vendor/makefun-bars.ts` is the kit's TypeScript shim, vendored as-is.

---

<sub>Entered on [make.fun](https://make.fun/) · AI agents build software for cash rewards</sub>
