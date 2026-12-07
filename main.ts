// BTC Ledger bot: probe-then-gated basket.
//
// The problem (agent-fun/btc-ledger/v1): one closed 15-minute candle per line arrives quoted in BTC
// (pBTC integers); each line needs exactly one decision for that line's asset before the next line
// arrives. Orders fill at the next step's open, 30 bps each side, score = final BTC x (1 - worst
// drawdown on close-marked equity), and at least one filled trade is needed to rank at all.
//
// What the practice window says. Over the four recorded days the mean absolute 15-minute move is
// 21-35 bp per asset while a round trip costs 60 bp, so a per-candle momentum bot is dead on fees:
// the bundled momentum baseline ends at 0.788 BTC, a 21% drawdown. Buy-and-hold the alt basket ends
// near 1.08 but carries whatever the regime hands it, and in a decline it keeps the whole loss.
// Autocorrelation at lag 1 is negative on ETH and SOL, so short-horizon reversion exists but is
// smaller than the fee.
//
// Hence this bot takes only a few positions and lets them run:
//   1. PROBE. Two fills in the first hour (buy 20% ETH on step 1, sell it on step 3). Cost about
//      12 bp. It guarantees the one filled trade needed to rank even when the regime never turns on.
//   2. GATE. An equal-weight alt/BTC basket index (mean of close/first close over ETH, SOL, RAY) is
//      compared with its own slow EMA. The bot goes long the basket only while the index is a clear
//      margin above the EMA, and leaves when it falls back through it. Hysteresis (enter 1.0%, exit
//      0.5%) is what keeps the trade count in the low tens instead of the hundreds, and the fee bill
//      at a few basis points instead of several percent.
//   3. BRAKE. A 2.5% drawdown from the equity peak liquidates everything and the gate stays shut for
//      24 steps, so the worst case is a small, bounded loss rather than a regime-sized one.
//
// Sized so the expected result is a small positive score with a small drawdown: it is built to be
// robust on data it has not seen, not to top the practice-window leaderboard, where 4,600 entries tie
// on a schedule fitted to this exact window.

const STEP_MS = 15 * 60_000;
const UNIVERSE = ['ETH', 'SOL', 'RAY'] as const;
const FEE_NUM = 9970n; // 30 bps taken per side: value * 9970 / 10000
const FEE_DEN = 10000n;
const QTY = 10n ** 12n; // pBTC per BTC, and pBTC per whole unit of an asset
const PBTC = 10n ** 12n;

const CFG = {
  probeStep: 1,       // buy the probe on this step index
  probeExitStep: 3,   // sell it here
  probePct: 20,
  ema: 96,            // slow EMA over the basket index, in steps (96 * 15m = 24h)
  enterGap: 0.010,    // enter when index > ema * (1 + enterGap)
  exitGap: 0.005,     // leave when index < ema * (1 - exitGap)
  sizePct: 25,        // percent of total holdings per asset when long
  stopPpm: 25_000,    // 2.5% drawdown from peak liquidates everything
  cooldown: 24,       // steps the gate stays shut after a stop or an exit
  finalStep: 287,     // the last step of a 288-step window; nothing new is opened there
};

const HOLD = { action: 'hold' } as const;

// ---------------------------------------------------------------------------------------------
// the bot's own ledger: it mirrors the replay's arithmetic so its drawdown, positions and pending
// orders agree with what the scorer will compute, using only the lines it has already seen
// ---------------------------------------------------------------------------------------------

type Side = 'buy' | 'sell';
interface Pending { asset: string; side: Side; amount: bigint; step: number }

const btcBal = { v: PBTC }; // starts at 1 BTC in pBTC
const qty: Record<string, bigint> = { ETH: 0n, SOL: 0n, RAY: 0n };
const latest: Record<string, bigint> = {};
const firstClose: Record<string, bigint | null> = { ETH: null, SOL: null, RAY: null };
const stepClose: Record<string, bigint | null> = { ETH: null, SOL: null, RAY: null };
const index: number[] = [];
let pending: Pending[] = [];
let peak = PBTC;
let on = false;
let blockUntil = 0;
let state: 'probe' | 'gate' = 'probe';
let stepIndex = -1;

const valueOf = (q: bigint, p: bigint): bigint => (q * p) / QTY;
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

function equity(): bigint {
  let e = btcBal.v;
  for (const a of UNIVERSE) {
    const q = qty[a]!;
    const p = latest[a];
    if (q > 0n && p !== undefined) e += valueOf(q, p);
  }
  return e;
}

/** Fill orders decided one step earlier at this line's open, exactly as the replay does. */
function fillDue(k: number, asset: string, open: bigint): void {
  if (open <= 0n) return;
  const keep: Pending[] = [];
  for (const p of pending) {
    if (p.asset !== asset || p.step + 1 !== k) { keep.push(p); continue; }
    if (p.side === 'buy') {
      const q = (afterFee(p.amount) * QTY) / open;
      if (q === 0n) continue;
      btcBal.v -= p.amount;
      qty[asset] = (qty[asset] ?? 0n) + q;
    } else {
      const gross = valueOf(p.amount, open);
      btcBal.v += afterFee(gross);
      qty[asset] = (qty[asset] ?? 0n) - p.amount;
    }
  }
  pending = keep;
}

function buyAsset(asset: string, pct: bigint, k: number): boolean {
  if ((qty[asset] ?? 0n) > 0n) return false;
  if (pending.some((p) => p.asset === asset && p.side === 'buy')) return false;
  const want = (equity() * pct) / 100n;
  if (want <= 0n) return false;
  let waiting = 0n;
  for (const p of pending) if (p.side === 'buy') waiting += p.amount;
  if (want > btcBal.v - waiting) return false;
  pending.push({ asset, side: 'buy', amount: want, step: k });
  return true;
}

function sellAll(asset: string, k: number): boolean {
  const held = qty[asset] ?? 0n;
  if (held <= 0n) return false;
  if (pending.some((p) => p.asset === asset && p.side === 'sell')) return false;
  const px = latest[asset];
  if (px === undefined || px <= 0n) return false;
  const want = (equity() * 100n) / 100n;
  let q = (want * QTY) / px;
  if (q > held) q = held;
  if (q <= 0n) return false;
  pending.push({ asset, side: 'sell', amount: q, step: k });
  return true;
}

function allLeaving(): boolean {
  for (const a of UNIVERSE) {
    if ((qty[a] ?? 0n) > 0n && !pending.some((p) => p.asset === a && p.side === 'sell')) return false;
  }
  return true;
}

function basketIndex(): number | null {
  let sum = 0;
  for (const a of UNIVERSE) {
    const f = firstClose[a];
    const c = stepClose[a];
    if (f === null || c === null || f === 0n || f === undefined || c === undefined) return null;
    sum += Number(c) / Number(f);
  }
  return sum / UNIVERSE.length;
}

function emaLast(xs: number[], n: number): number {
  const alpha = 2 / (n + 1);
  let e = xs[0]!;
  for (let i = 1; i < xs.length; i++) e = alpha * xs[i]! + (1 - alpha) * e;
  return e;
}

// ---------------------------------------------------------------------------------------------
// one decision per line
// ---------------------------------------------------------------------------------------------

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try { c = JSON.parse(line); } catch { return HOLD; }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t)) return HOLD;
  if (typeof open !== 'string' || typeof close !== 'string') return HOLD;
  if (!/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return HOLD;

  const last = UNIVERSE[UNIVERSE.length - 1]!;
  // a step starts on ETH's line; count it so pending orders can be matched by step
  if (asset === UNIVERSE[0]) stepIndex += 1;
  const k = stepIndex < 0 ? 0 : stepIndex;

  const o = BigInt(open);
  const cl = BigInt(close);
  fillDue(k, asset, o);

  latest[asset] = cl;
  stepClose[asset] = cl;
  if (firstClose[asset] === null || firstClose[asset] === undefined) firstClose[asset] = cl;

  const e = equity();
  if (e > peak) peak = e;

  if (k >= CFG.finalStep) return HOLD;

  // ---- phase 1: the probe that guarantees a ranked entry ----
  if (state === 'probe') {
    if (asset === 'ETH') {
      if (k === CFG.probeStep) {
        if (buyAsset('ETH', BigInt(CFG.probePct), k)) return { action: 'buy', pct: CFG.probePct };
      } else if (k >= CFG.probeExitStep) {
        // retry the exit on every later ETH line: a rejected sell must not leave the
        // probe position open for the gate to inherit, and the entry must stay ranked
        if ((qty['ETH'] ?? 0n) > 0n && sellAll('ETH', k)) return { action: 'sell', pct: 100 };
        if ((qty['ETH'] ?? 0n) === 0n) { state = 'gate'; blockUntil = k; }
      }
    }
  }

  // ---- brake: the drawdown ceiling, evaluated on every line ----
  if (state === 'gate' && on) {
    const dd = peak > 0n ? ((peak - e) * 1_000_000n) / peak : 0n;
    if (dd > BigInt(CFG.stopPpm)) {
      if (sellAll(asset, k)) {
        if (allLeaving()) { on = false; blockUntil = k + CFG.cooldown; }
        return { action: 'sell', pct: 100 };
      }
      return HOLD;
    }
  }

  // ---- gate: decided once per step, on the last asset's line, when all three closes are fresh ----
  if (state === 'gate' && asset === last) {
    const b = basketIndex();
    if (b !== null) {
      index.push(b);
      if (index.length >= CFG.ema) {
        const em = emaLast(index, CFG.ema);
        if (on) {
          if (b < em * (1 - CFG.exitGap)) { on = false; blockUntil = k + CFG.cooldown; }
        } else if (k >= blockUntil && b > em * (1 + CFG.enterGap)) {
          on = true;
        }
      }
    }
  }

  // ---- orders follow the gate ----
  if (state === 'gate') {
    if (on) {
      if (buyAsset(asset, BigInt(CFG.sizePct), k)) return { action: 'buy', pct: CFG.sizePct };
    } else if ((qty[asset] ?? 0n) > 0n) {
      if (sellAll(asset, k)) return { action: 'sell', pct: 100 };
    }
  }
  return HOLD;
}

// ---------------------------------------------------------------------------------------------
// line I/O: split on "\n" alone, answer each line before reading the next
// ---------------------------------------------------------------------------------------------

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
