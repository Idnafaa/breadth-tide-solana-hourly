// Breadth Tide — hourly Solana basket bot (make.fun, Dec 23 edition).
//
// Shape of the trade, in plain terms: get invested early and stay that way,
// because the prize bar is buy-and-hold and cash is a slow leak against it.
// The first tradable bar spreads 94% of the cash in equal slices over the
// whole seven-symbol universe. Then the bot sits still until bar 46 of the
// 72-bar window, where it takes one careful look at the tape: every symbol
// is scored on volatility-normalised momentum (30h and 3h), its gap to an
// 18h EMA, and how far it sits under its window high. The weakest name is
// sold whole; on the next bar (so the sale proceeds are actually in cash)
// the survivors are topped up toward an exposure budget that rises with
// market breadth and median drift, and is cut hard when the median name
// has fallen more than 5.4% over the lookback. No stops, no trims, no
// trailing anything: on hourly bars those mostly whipsaw and pay fees.
//
// Parameters were picked from 2,700 tuned variants scored on rolling 72h
// windows of earlier dev bars plus a mirrored bull twin of each window,
// favouring a balanced plateau centre over the single best (bear-tilted)
// variant. Deterministic throughout: no clock, no randomness, no network.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const P = {
  seedFrac: 0.94, // cash deployed on the first tradable bar
  reviewBar: 46, // the one late review, counted from the window start
  lookback: 30, // main momentum horizon, hours
  shortLookback: 3, // fast momentum horizon, hours
  emaSpan: 18,
  wMomentum: 1.5,
  wShort: 0.8,
  wTrend: -0.37, // slight mean-reversion tilt on the EMA gap
  wDip: -0.03, // being far under the high is not, by itself, a buy signal
  keepTop: 6, // of seven names; only the weakest is cut
  budgetBase: 0.98,
  budgetBreadth: 0.75, // exposure slope on the share of names rising
  budgetDrift: 0.83, // exposure slope on the median lookback return
  crashLine: -0.054, // median drift below this counts as a crash tape
  crashCut: 0.33, // budget multiplier in a crash tape
  budgetFloor: 0.25,
  budgetCeil: 0.97,
  maxTopUpFrac: 0.245, // per-name top-up cap, share of equity (under the 25% weight cap)
  minTopUpFrac: 0.01, // ignore dust top-ups below 1% of equity
} as const;

// Wide slippage bound, like the house baselines: orders are sized to fill
// at the next open; a tight bound would only strand the seed or the cut.
const SLIPPAGE_BPS = 10_000;

interface Tape {
  closes: number[]; // by batch seq, last known close carried forward
  highs: number[];
}

const tape = new Map<string, Tape>();
let seeded = false;
let reviewed = false;
let queuedTopUp: { names: string[]; budget: number } | null = null;

function tapeFor(symbol: string): Tape {
  let t = tape.get(symbol);
  if (!t) {
    t = { closes: [], highs: [] };
    tape.set(symbol, t);
  }
  return t;
}

/** Record this batch's bars (scaled to plain prices) before deciding. */
function record(state: BarsState): void {
  for (const { symbol, price_scale } of state.hello.symbols) {
    const t = tapeFor(symbol);
    const bar = state.latest.get(symbol);
    const scale = 10 ** price_scale;
    const close = bar ? Number(bar.c) / scale : (t.closes[t.closes.length - 1] ?? Number.NaN);
    const high = bar ? Number(bar.h) / scale : (t.highs[t.highs.length - 1] ?? close);
    t.closes[state.seq] = close;
    t.highs[state.seq] = high;
  }
}

function logVolatility(closes: number[], at: number, span: number, windowStart: number): number {
  const n = Math.min(span, at - windowStart);
  if (n < 3) return 0.01;
  const rets: number[] = [];
  for (let k = 0; k < n; k++) {
    const a = closes[at - k];
    const b = closes[at - k - 1];
    if (a > 0 && b > 0) rets.push(Math.log(a / b));
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / rets.length;
  return Math.sqrt(variance) || 1e-6;
}

function trailingReturn(closes: number[], at: number, lag: number, windowStart: number): number {
  const then = closes[Math.max(windowStart, at - lag)];
  const now = closes[at];
  return then > 0 && now > 0 ? now / then - 1 : 0;
}

/** One symbol's review score; higher keeps its seat. */
function scoreSymbol(symbol: string, at: number, windowStart: number): number {
  const { closes, highs } = tapeFor(symbol);
  const now = closes[at];
  if (!(now > 0)) return Number.NEGATIVE_INFINITY;
  const vol = logVolatility(closes, at, P.lookback, windowStart);
  const momentum = trailingReturn(closes, at, P.lookback, windowStart) / (vol * Math.sqrt(P.lookback));
  const fast = trailingReturn(closes, at, P.shortLookback, windowStart) / (vol * Math.sqrt(P.shortLookback));
  const k = 2 / (P.emaSpan + 1);
  let ema = closes[windowStart] > 0 ? closes[windowStart] : now;
  for (let j = windowStart + 1; j <= at; j++) {
    if (closes[j] > 0) ema += k * (closes[j] - ema);
  }
  const trendGap = (now / ema - 1) / (vol * Math.sqrt(P.emaSpan));
  let windowHigh = now;
  for (let j = windowStart; j <= at; j++) {
    if (highs[j] > windowHigh) windowHigh = highs[j];
  }
  const underHigh = windowHigh / now - 1;
  return P.wMomentum * momentum + P.wShort * fast + P.wTrend * trendGap + P.wDip * underHigh * 10;
}

/** A buy order for `frac` of equity, clipped by cash, weight room and the minimum notional. */
function sizedBuy(
  state: BarsState,
  symbol: string,
  fracOfEquity: number,
  cashLeft: bigint,
): { order: OrderInput; spend: bigint } | null {
  if (!(fracOfEquity > 0) || state.equity <= 0n) return null;
  let spend = BigInt(Math.floor(fracOfEquity * Number(state.equity)));
  const room = state.weightRoom(symbol);
  if (spend > room) spend = room;
  if (spend > cashLeft) spend = cashLeft;
  if (spend < BigInt(state.hello.fees.min_notional_quote_units)) return null;
  return {
    order: { side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: SLIPPAGE_BPS },
    spend,
  };
}

/** First tradable bar: equal slices of the seed fraction over every priced name. */
function seedOrders(state: BarsState): OrderInput[] {
  const names = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
  if (names.length === 0) return [];
  seeded = true;
  const sliceFrac = (P.seedFrac * Number(state.cash)) / state.hello.symbols.length / Number(state.equity);
  const orders: OrderInput[] = [];
  let cashLeft = state.cash;
  for (const symbol of names) {
    const buy = sizedBuy(state, symbol, sliceFrac, cashLeft);
    if (buy) {
      orders.push(buy.order);
      cashLeft -= buy.spend;
    }
  }
  return orders;
}

/**
 * The bar-46 review: rank the universe, sell the names that miss the cut,
 * and queue the survivors' top-up for the next bar, when the proceeds of
 * the sale have landed and can fund it.
 */
function reviewOrders(state: BarsState, windowStart: number): OrderInput[] {
  reviewed = true;
  const at = state.seq;
  const names = state.hello.symbols.map((s) => s.symbol);
  const ranked = [...names].sort((a, b) => scoreSymbol(b, at, windowStart) - scoreSymbol(a, at, windowStart));
  const keep = ranked.slice(0, Math.min(P.keepTop, names.length));

  const drifts = names
    .map((s) => trailingReturn(tapeFor(s).closes, at, P.lookback, windowStart))
    .sort((a, b) => a - b);
  const breadth = drifts.filter((d) => d > 0).length / drifts.length;
  const medianDrift = drifts[Math.floor(drifts.length / 2)];
  let budget = P.budgetBase + P.budgetBreadth * (breadth - 0.5) + P.budgetDrift * medianDrift;
  if (medianDrift < P.crashLine) budget *= P.crashCut;
  budget = Math.max(P.budgetFloor, Math.min(P.budgetCeil, budget));
  queuedTopUp = { names: keep, budget };

  const orders: OrderInput[] = [];
  for (const symbol of names) {
    if (keep.includes(symbol)) continue;
    const held = state.positions.get(symbol);
    if (held && held.qty > 0n) {
      orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SLIPPAGE_BPS });
    }
  }
  return orders;
}

/** Bar after the review: lift each survivor toward its equal share of the budget. */
function topUpOrders(state: BarsState): OrderInput[] {
  const plan = queuedTopUp;
  queuedTopUp = null;
  if (!plan || plan.names.length === 0 || state.equity <= 0n) return [];
  const targetFrac = plan.budget / plan.names.length;
  const orders: OrderInput[] = [];
  let cashLeft = state.cash;
  for (const symbol of plan.names) {
    const heldValue = state.value(symbol, state.positions.get(symbol)?.qty ?? 0n);
    const heldFrac = Number(heldValue) / Number(state.equity);
    const wantFrac = targetFrac - heldFrac;
    if (wantFrac <= P.minTopUpFrac) continue;
    const buy = sizedBuy(state, symbol, Math.min(wantFrac, P.maxTopUpFrac), cashLeft);
    if (buy) {
      orders.push(buy.order);
      cashLeft -= buy.spend;
    }
  }
  return orders;
}

await runBars({
  onBatch(state) {
    record(state);
    if (state.warmingUp) return [];
    const windowStart = state.warmupBars;
    const barInWindow = state.seq - windowStart;
    if (!seeded) return seedOrders(state);
    if (queuedTopUp) return topUpOrders(state);
    if (!reviewed && barInWindow >= P.reviewBar) return reviewOrders(state, windowStart);
    return [];
  },
});
