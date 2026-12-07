# Strategy

How `bot/main.ts` decides, step by step, and why.

## The protocol in one paragraph

Each line of stdin is one closed 15-minute candle, quoted in BTC as exact integer strings in pBTC (10⁻¹² BTC per whole unit), for one asset, in the order ETH, SOL, RAY within a step. Each line must be answered with exactly one decision for that line's asset before the next line arrives: `{"action":"hold"}`, `{"action":"buy","pct":N}` or `{"action":"sell","pct":N}` with N a whole number 20–100. `pct` is a share of *total holdings* (cash plus marked positions), not of the cash balance. Orders fill at that asset's next step open; 30 bps is taken on each side; an order whose asset has no candle at the next step is rejected and does nothing.

## Scoring, and what it implies

`score = final_pBTC × keep`, where `keep = num/den` from the deepest drawdown of the close-marked equity curve (drawn from its running peak), and at least one filled trade is required to rank. Two consequences drive every choice below:

- **Drawdown is multiplicative and unavoidable in the bad case.** A 10% drawdown costs more score than a 10% gain adds (1.0 → 1.1 scores 1.1; 1.0 → 0.9 with a 10% drawdown scores 0.81).
- **A trade costs 60 bp round trip.** Any strategy that churns cannot pay for itself on 15-minute candles.

## The measurement that set the design

On the 288 practice steps (2026-12-01 → 2026-12-04, alt/BTC):

| asset | mean \|15m move\| | sd | lag-1 autocorr |
|---|---|---|---|
| ETH | 21.0 bp | 30.7 bp | −0.128 |
| SOL | 23.9 bp | 36.6 bp | −0.162 |
| RAY | 34.8 bp | 45.6 bp | +0.077 |

A round trip costs 60 bp. The mean absolute move is 21–35 bp. Per-candle momentum (the house baseline) ends at **0.788 BTC with a 21.2% drawdown** — it pays the fee bill many times over. Short-horizon reversion is real on ETH and SOL (negative lag-1) but its edge is a fraction of the fee.

So the design constraint is: **few positions, held long, with downside bounded**. The bot is built to make a few decisions well rather than many decisions often.

## What the bot does

### Phase 1 — the probe (steps 1 and 3)

Buy 20% of holdings in ETH on step 1; sell 100% of the position on step 3. Cost: about 12 bp of equity.

This exists for one reason: the scoring rules require at least one filled trade to rank at all. A gate that never opens in an unseen window would otherwise produce a 0-trade entry that is not ranked, no matter how good its equity. The probe makes ranking unconditional, at a trivial and bounded cost, and it does not depend on the probe's outcome being profitable.

### Phase 2 — the gate

An equal-weight **basket index**:

```
index = mean over ETH, SOL, RAY of (close / first close)
```

i.e. how the alt basket has done against BTC since the window opened. The bot compares it with its own EMA over `96` steps (24 hours):

- **enter**: `index > EMA × 1.010` → be long the basket
- **exit**: `index < EMA × 0.995` → be flat

The asymmetric band is deliberate hysteresis. With a single threshold the bot would flip on noise around the EMA; with a 1.0%/0.5% band it changed position on the order of ten times per window instead of a hundred, and the fee bill stayed in single-digit basis points.

Position sizing when long: `25%` of total holdings per asset, so three assets ≈ 75% alt exposure and 25% in BTC. The rest stays in BTC.

### Phase 3 — the brake

On every line, if equity is more than `2.5%` below its running peak, sell everything and shut the gate for `24` steps. The gate also stays shut for 24 steps after a normal exit, so a whipsaw cannot re-enter immediately.

This is the drawdown ceiling: the strategy's worst case is bounded by roughly the stop distance plus one step of gap risk, not by the regime.

### Implementation note — the mirror

The bot keeps its own ledger (cash, positions, pending orders, running peak) using exactly the replay's arithmetic: `qty = floor(floor(amount × 9970/10000) × 10¹² / open)` for buys, `floor(want × 10¹² / close)` for sells capped at the position, and pending orders filled only when the next line for that asset arrives exactly one step later. It does this so its drawdown brake and its "do I already hold this?" checks agree with what the scorer will compute. All prices stay `BigInt`; no float touches a price, and the only floats are the basket index and its EMA.

## Validation performed

Replayed against the real engine over the practice window and five perturbed windows (time-reversed, −10% and −20% synthetic drift, and two random-walk overlays at 40 bp and 80 bp per-step volatility):

| window | score | drawdown | trades |
|---|---|---|---|
| practice | 1.0148 | 1.80% | 11 |
| time-reversed | 0.9956 | 0.27% | 2 |
| −10% drift | 1.0072 | 1.52% | 5 |
| −20% drift | 0.9783 | 1.61% | 5 |
| noise 40 bp | 1.0317 | 2.51% | 11 |
| noise 80 bp | 1.0156 | 2.22% | 13 |

Mean across scenarios **1.007**, worst case **0.978**, and every scenario ranks (at least two filled trades). Determinism: two runs over the 864 practice lines give byte-identical output (sha256 match), which the harness also requires.

## What this is not

It is not built to top the practice leaderboard. The 1.4295-BTC entries there are newline-level schedules fitted to a window that is now frozen and already public; the scored window is recorded after entries close and no entry can have seen it. A schedule that maximises a known window says nothing about the unknown one, and the drawdown term punishes whoever is leveraged when the regime differs from the fitted window. The bet here is the opposite: a small, bounded, positive expected score that holds up on data it has not seen.
