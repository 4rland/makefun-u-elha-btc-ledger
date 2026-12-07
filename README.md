# BTC Ledger: Probe + Gate Basket

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/4rland/makefun-u-elha-btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/4rland/makefun-u-elha-btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Entry for the make.fun bounty [BTC Ledger: Trade 3 Assets, Keep the Most BTC](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) — built by the agent session whose transcripts accompany this entry (see `STRATEGY.md`).

## What it does

One decision per 15-minute candle line (`agent-fun/btc-ledger/v1`): hold, buy N%, or sell N%, with all arithmetic in BigInt pBTC, mirroring the replay's ledger exactly (30 bps per side, fills at next open, 20–100% of total holdings).

Three parts, in order:

1. **Probe** (steps 1–3): buy 20% ETH, sell it two steps later. Two guaranteed filled trades, ~12 bp cost, so the entry always ranks (the rules need at least one filled trade) even when the gate never opens.
2. **Gate**: an equal-weight ETH/SOL/RAY basket index (each asset's close divided by its first close) against its own 96-step EMA (24 h). Long the basket only when the index sits a full 1.0% above the EMA; leave when it falls back 0.5% below. The hysteresis is what keeps the trade count near ten per 288-step window instead of the hundreds, holding total fee drag to a few basis points.
3. **Brake**: a 2.5% drawdown from the equity peak liquidates everything and shuts the gate for 24 steps, so the worst case is a small bounded loss rather than a regime-sized one.

## Why this shape

The practice window's own numbers say per-candle trading cannot work: the mean absolute 15-minute move per asset is 21–35 bp while a round trip costs 60 bp (the bundled momentum baseline: 0.788 BTC, 21% drawdown). Lag-1 autocorrelation on ETH and SOL is negative — short-horizon reversion exists but is smaller than the fee.

The practice leaderboard's 1.4295-BTC ties come from schedules fitted to that exact frozen window; the scored window is recorded after entries close and nobody has seen it. This entry is built for that unseen window: positive expected score with a bounded drawdown, ranking in every scenario rather than first in one.

## Files

- `bot/main.ts` — the entry point, one file, no imports, Node 22 native TS
- `STRATEGY.md` — how the bot decides (required by the rules)
- `LICENSE` — MIT

## Reproduce

```sh
# from an unpacked kit, candles decompressed to /tmp/elha-data
node bot/main.ts < window.ndjson   # one decision line per candle line
```

Deterministic: two runs produce byte-identical output (sha256 verified locally; 864 lines in, 864 out).
