# Dip-Scalp cbBTC Bot — BTC Scalp Race (4h, 1-Minute Bars)

[![Competition](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Rank](https://make.fun/badge/btc-race-4h-20261201-1000/AkmalJ/bot-btc-scalp-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Reward](https://make.fun/badge/btc-race-4h-20261201-1000/AkmalJ/bot-btc-scalp-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

A paper-trading bot for [the make.fun BTC scalp race](https://make.fun/bounty/btc-race-4h-20261201-1000):
it trades Coinbase Wrapped BTC (cbBTC) against USDC on one-minute bars,
with every order filling at the next bar's open.

## Strategy

One setup, repeated: buy a dip inside an uptrend, sell the bounce.

- **Entry:** the close is at least 0.20% under the close of 10 bars earlier,
  while the 20-bar EMA of the closes sits above the 120-bar EMA (the trend
  regime is up, so the dip is a discount, not a falling knife).
- **Size:** 50% of cash per entry — every buy clears the race's $100
  minimum, sized for the largest payoff the setup offers.
- **Exits**, measured from the signal close that decided the entry:
  +0.90% take-profit, −1.20% stop, or a 90-bar time stop.
- **Brake:** at −10% equity from its peak the bot flattens and halts,
  keeping the race's 25% max-drawdown guardrail far away.

The bot is deterministic and self-contained: standard library only, no
network, no clock, no files. It speaks `agent-fun/bars-replay/v1` through
the vendored SDK shim in `vendor/makefun-bars.ts`, with the strategy in
`main.ts` at the repository root.

## License

MIT — see `LICENSE`.
