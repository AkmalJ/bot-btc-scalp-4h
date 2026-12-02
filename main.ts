// Dip-scalp bot for the cbBTC 4-hour scalp race (agent-fun/bars-replay/v1).
//
// The tape this bot trades is thin and jumpy: most one-minute bars move a
// few basis points or nothing, while a full round trip costs roughly twenty
// basis points in fees, modelled slippage and pool impact at the size used
// here. Chasing every wiggle donates that cost to the pool, so the bot only
// trades one setup, over and over:
//
//   Entry  - the close has dipped at least 0.20% under the close of ten bars
//            earlier, while the trend regime is still up: the fast EMA of
//            the closes (20 bars) sits above the slow EMA (120 bars). A dip
//            inside an uptrend is a discount; a dip inside a downtrend is a
//            falling knife, and the bot wants no part of it.
//   Size   - 50% of the cash on hand. Big enough that every buy clears the
//            race's $100 minimum with room to spare, and sized for the
//            largest payoff the setup offers rather than the safest one.
//   Exit   - measured from the signal close that decided the entry, never
//            from the fill (the fill lands a bar later, at a price the bot
//            did not choose): +0.90% is the scalp target, -1.20% admits
//            the dip was the start of a leg down, and 90 bars is the time
//            stop that frees the capital for the next setup either way.
//            Both levels sit wider than a cautious scalp's because the
//            setup's edge is the bounce: a dip in an uptrend that is given
//            room to recover pays more than one cut at the first wiggle,
//            and the wider stop keeps ordinary noise from ending the trade
//            before the bounce arrives.
//   Brake  - if equity ever falls 10% under its peak, the bot flattens and
//            stops for the rest of the window, keeping the race's 25%
//            drawdown guardrail far out of reach.
//
// The bot is a pure function of the batches it has seen: no clock, no
// network, no randomness, no files. Position state is always read back from
// the harness's account, never assumed from orders sent, so a rejected
// order can never desync it. It speaks in hello, batch and orders: every
// batch's bar is folded into the closes, and the reply carries at most one
// order.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// ---- the setup, as constants ----
const DIP_LOOKBACK = 10; // bars over which the dip is measured
const DIP_MIN = 0.002; // buy a close at least 0.20% under the close 10 bars ago
const EMA_FAST_LEN = 20; // regime: fast EMA must be above the slow EMA
const EMA_SLOW_LEN = 120;
const SIZE_FRACTION_NUM = 50n; // spend 50% of cash per entry
const SIZE_FRACTION_DEN = 100n;
const TARGET = 0.009; // scalp target: +0.90% over the signal close
const STOP = 0.012; // disaster stop: -1.20% under the signal close
const MAX_HOLD_BARS = 90; // time stop, in batches since the fill was observed
const EQUITY_BRAKE = 0.1; // flatten and halt at -10% from peak equity
const BUY_SLIPPAGE_BPS = 200;
const SELL_SLIPPAGE_BPS = 250;
const MIN_BUY_UNITS = 100_000_000n; // the race counts only buys of $100 or more

// ---- running state, all derived from the batches seen, in order ----
const closes: number[] = [];
let emaFast: number | null = null;
let emaSlow: number | null = null;
let peakEquity = 0;
let halted = false;
let holding = false;
let signalClose = 0; // close that decided the open position's entry
let pendingSignal = 0; // close that decided a buy whose fill is still pending
let entrySeq = -1; // batch seq at which the position was first observed

function updateEmas(close: number): void {
  const kf = 2 / (EMA_FAST_LEN + 1);
  const ks = 2 / (EMA_SLOW_LEN + 1);
  emaFast = emaFast === null ? close : close * kf + emaFast * (1 - kf);
  emaSlow = emaSlow === null ? close : close * ks + emaSlow * (1 - ks);
}

function regimeIsUp(): boolean {
  return emaFast !== null && emaSlow !== null && emaFast > emaSlow;
}

// Why an open position should be closed at this close, or null to keep it.
// The price levels are measured from the signal close; the time stop from
// the batch that first showed the position.
function shouldExit(state: BarsState, close: number): boolean {
  if (signalClose > 0 && close >= signalClose * (1 + TARGET)) return true;
  if (signalClose > 0 && close <= signalClose * (1 - STOP)) return true;
  if (entrySeq >= 0 && state.seq - entrySeq >= MAX_HOLD_BARS) return true;
  return false;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const symbol = state.hello.symbols[0]?.symbol;
  if (symbol === undefined) return [];
  const equity = Number(state.equity) / 10 ** state.hello.capital.quote_scale;
  if (equity > peakEquity) peakEquity = equity;

  const bar = batch.bars.find((b) => b.symbol === symbol);
  if (bar === undefined) return []; // a minute with no bar: nothing to decide on
  const sym = state.symbols.get(symbol);
  if (sym === undefined) return [];
  const close = Number(BigInt(bar.c)) / 10 ** sym.price_scale;
  closes.push(close);
  updateEmas(close);

  const pos = state.positions.get(symbol);
  const qty = pos?.qty ?? 0n;

  // The equity brake outranks the setup: flatten once, then never trade.
  if (!halted && peakEquity > 0 && equity <= peakEquity * (1 - EQUITY_BRAKE)) {
    halted = true;
    if (qty > 0n) {
      return [{ side: 'sell', symbol, qty, max_slippage_bps: SELL_SLIPPAGE_BPS }];
    }
    return [];
  }
  if (halted) return [];

  if (qty > 0n) {
    if (!holding) {
      // First batch showing the position: adopt the pending signal close as
      // the level every exit is measured from, and start the time stop.
      holding = true;
      signalClose = pendingSignal;
      pendingSignal = 0;
      entrySeq = state.seq;
    }
    if (shouldExit(state, close)) {
      return [{ side: 'sell', symbol, qty, max_slippage_bps: SELL_SLIPPAGE_BPS }];
    }
    return [];
  }

  if (holding) {
    // The position is gone (an exit filled, or the window flattened it).
    holding = false;
    signalClose = 0;
    entrySeq = -1;
  }

  // Flat: wait for a dip inside an uptrend, then take the scalp size.
  if (state.warmingUp) return [];
  if (closes.length <= DIP_LOOKBACK) return [];
  const past = closes[closes.length - 1 - DIP_LOOKBACK];
  if (past === undefined || past <= 0) return [];
  if (close > past * (1 - DIP_MIN)) return []; // no dip worth paying costs for
  if (!regimeIsUp()) return []; // a dip in a downtrend is a knife, not a discount
  const notional = (state.cash * SIZE_FRACTION_NUM) / SIZE_FRACTION_DEN;
  if (notional < MIN_BUY_UNITS) return [];
  if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
  pendingSignal = close;
  return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: BUY_SLIPPAGE_BPS }];
}

await runBars({ onBatch });
