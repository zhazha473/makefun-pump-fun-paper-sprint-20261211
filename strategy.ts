// WASHOUT PYRAMID — a pump.fun paper-trading bot for the agent-fun/replay/v2 harness.
//
// The idea, in one paragraph: most pump.fun curves bleed out after their first run-up, and
// chasing every green print pays the curve fee on every loser. So this bot only steps in after a
// washout — a coin that fell 40-50% off its recent high and is already being bought back — and
// then it pyramids once into strength when the bounce keeps going. A second, smaller leg probes
// young coins that are already climbing fast (a 25% rise on buy flow in their first 40 prints),
// with a tiny 0.02 SOL bite and a hard -3% stop, because the 6-hour final needs at least 20
// coins traded and washouts alone only find about ten. Losers are cut hard, winners are trailed,
// and nothing is ever averaged down. When no coin shows a clean signal the bot simply holds cash:
// a missed trade costs nothing, a bad trade costs fees.
//
// Everything below is a pure function of the batches the harness sends. No clock, no randomness,
// no I/O, no environment reads — the two graded executions must produce byte-identical logs.
// The word "hello" here refers to the harness hello message the shim delivers before the first
// batch; the bot needs nothing from it beyond the caps, fees and capital it carries.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Dip band (fraction below the trailing high) that counts as a washout. */
  dipLo: number;
  dipHi: number;
  /** Price must have bounced this far above the low printed since the high. */
  bouncePct: number;
  /** Buy-flow window: of the last N prints, at least M must be buys. */
  flowWindow: number;
  flowMinBuys: number;
  /** The most recent print must be a buy. */
  lastMustBeBuy: boolean;
  /** Price must be up on at least M of the last N prints. */
  riseWindow: number;
  riseMin: number;
  /** The trailing high must sit within the last N prints. */
  highPrints: number;
  /** Prints of tape kept per coin. */
  tapePrints: number;
  /** Minimum real SOL in the curve at entry (lamports). */
  minRealSol: bigint;
  /** First bite per coin (lamports). */
  stake: bigint;
  /** Second bite, added only while the bounce is working (lamports). */
  pyramidStake: bigint;
  /** Add the pyramid bite once the position is up this much (fraction). */
  pyramidAt: number;
  /** Most lamports ever committed to one coin. */
  maxPerCoin: bigint;
  /** Smallest buy worth sending (a tx costs 105k lamports before it trades). */
  minBuy: bigint;
  /** Hard take-profit on cost (fraction). */
  takeProfit: number;
  /** Hard stop on cost (fraction). */
  stopLoss: number;
  /** Arm the trailing stop once the position is up this much (fraction). */
  trailArm: number;
  /** Sell when price falls this far below the peak since entry (fraction). */
  trailPct: number;
  /** Exit a position that has not closed after this many prints. */
  stalePrints: number;
  /** Ignore a coin for this many slots after an exit. */
  cooldownSlots: number;
  /** Stop opening new positions while equity sits below this share of its peak. */
  equityGuard: number;
  /** Most new entries per reply. */
  maxEntriesPerBatch: number;
  /** Most first-bite entries in the whole run (a brake on overtrading). */
  maxEntries: number;
  /** Slippage tolerance on buys / sells (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
  /** Second leg — early surge: a young coin already climbing on buy flow. */
  surgeRisePct: number;
  surgeWindow: number;
  surgeMinPrints: number;
  surgeMaxPrints: number;
  surgeMinRealSol: bigint;
  surgeStake: bigint;
  surgeFlowMinBuys: number;
  /** Hard take-profit for surge entries (999 = none, trailing stop only). */
  surgeTakeProfit: number;
  /** Hard stop for surge entries (fraction of cost). */
  surgeStopLoss: number;
}

export const DEFAULT_PARAMS: Params = {
  dipLo: 0.4,
  dipHi: 0.5,
  bouncePct: 0.04,
  flowWindow: 10,
  flowMinBuys: 7,
  lastMustBeBuy: true,
  riseWindow: 5,
  riseMin: 3,
  highPrints: 120,
  tapePrints: 150,
  minRealSol: 5_000_000_000n,
  stake: 240_000_000n,
  pyramidStake: 80_000_000n,
  pyramidAt: 0.08,
  maxPerCoin: 280_000_000n,
  minBuy: 8_000_000n,
  takeProfit: 0.15,
  stopLoss: 0.06,
  trailArm: 0.04,
  trailPct: 0.05,
  stalePrints: 250,
  cooldownSlots: 300,
  equityGuard: 0.9,
  maxEntriesPerBatch: 2,
  maxEntries: 120,
  buySlippageBps: 500,
  sellSlippageBps: 3000,
  surgeRisePct: 0.25,
  surgeWindow: 10,
  surgeMinPrints: 8,
  surgeMaxPrints: 40,
  surgeMinRealSol: 3_000_000_000n,
  surgeStake: 20_000_000n,
  surgeFlowMinBuys: 7,
  surgeTakeProfit: 0.15,
  surgeStopLoss: 0.03,
};

interface Print {
  slot: number;
  price: number;
  realSol: bigint;
  buy: boolean;
}

interface CoinBook {
  tape: Print[];
  /** Slot the last exit resolved; the coin is ignored until slot passes coolUntil. */
  coolUntil: number;
  /** First-bite fill price, or 0 when flat. */
  entryPrice: number;
  /** Prints counted since the first bite. */
  entryPrints: number;
  /** Highest price seen since the first bite. */
  peakSinceEntry: number;
  /** Lamports committed to buys on this coin (sent, filled or not). */
  committed: bigint;
  /** Whether the pyramid bite has already been sent. */
  pyramided: boolean;
  /** Entered on the surge leg (different take-profit, never pyramids). */
  surge: boolean;
  /** A sell is in flight: do not send another. */
  exiting: boolean;
}

/** Curve fee: 95 bps protocol + 30 bps creator, rounded up. */
const FEE_BPS = 125n;
const BPS = 10_000n;

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

/** What selling `tokens` would pay against a curve's latest reserves, curve fees deducted. */
function exitValue(vq: bigint, vt: bigint, rq: bigint, tokens: bigint): bigint {
  if (tokens <= 0n || vt + tokens === 0n) return 0n;
  let q = (tokens * vq) / (vt + tokens);
  if (q > rq) q = rq;
  return q - ceilDiv(q * FEE_BPS, BPS);
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const books = new Map<Pubkey, CoinBook>();
  const book = (mint: Pubkey): CoinBook => {
    let b = books.get(mint);
    if (b === undefined) {
      b = {
        tape: [],
        coolUntil: -1,
        entryPrice: 0,
        entryPrints: 0,
        peakSinceEntry: 0,
        committed: 0n,
        pyramided: false,
        surge: false,
        exiting: false,
      };
      books.set(mint, b);
    }
    return b;
  };

  let entriesSent = 0;
  let peakEquity = 10_000_000_000n; // the 10 SOL the harness starts every bot with
  let equity = 10_000_000_000n;

  return function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    const tx = state.txFeeLamports();
    const cap = state.hello.caps.max_orders_per_batch;

    // --- 1. Fold this batch's trades into each coin's tape. ---
    const touched: Pubkey[] = [];
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      const b = book(e.mint);
      const vt = BigInt(e.virtual_token_reserves);
      const price = vt === 0n ? 0 : Number(BigInt(e.virtual_quote_reserves)) / Number(vt);
      b.tape.push({ slot, price, realSol: BigInt(e.real_quote_reserves), buy: e.is_buy });
      if (b.tape.length > p.tapePrints) b.tape.splice(0, b.tape.length - p.tapePrints);
      if (state.positions.has(e.mint)) {
        b.entryPrints += 1;
        if (price > b.peakSinceEntry) b.peakSinceEntry = price;
      }
      if (touched[touched.length - 1] !== e.mint && !touched.includes(e.mint)) touched.push(e.mint);
    }

    // --- 2. Settle fills: a resolved sell frees the coin; a failed first buy forgets the entry. ---
    for (const f of batch.fills) {
      const b = books.get(f.mint);
      if (b === undefined) continue;
      if (f.side === 'sell') {
        b.exiting = false;
        if (!state.positions.has(f.mint)) {
          b.committed = 0n;
          b.entryPrice = 0;
          b.entryPrints = 0;
          b.peakSinceEntry = 0;
          b.pyramided = false;
          b.surge = false;
          b.coolUntil = slot + p.cooldownSlots;
        }
      } else if (f.status !== 'filled' && !state.positions.has(f.mint)) {
        let stillPending = false;
        for (const o of state.pending.values()) if (o.order.mint === f.mint) stillPending = true;
        if (!stillPending) {
          b.committed = 0n;
          b.entryPrice = 0;
          b.entryPrints = 0;
          b.peakSinceEntry = 0;
          b.pyramided = false;
          b.surge = false;
        }
      }
    }

    // --- 3. Mark the book to market: equity, and the peak it is guarded against. ---
    equity = state.cash;
    for (const [mint, h] of state.positions) {
      const c = state.curves.get(mint);
      if (c === undefined) continue;
      equity += exitValue(c.virtual_quote_reserves, c.virtual_token_reserves, c.real_quote_reserves, h.token_amount);
    }
    if (equity > peakEquity) peakEquity = equity;
    const guardTripped = equity < (peakEquity * BigInt(Math.round(p.equityGuard * 1000))) / 1000n;

    const orders: OrderInput[] = [];
    const pendingMints = new Set<Pubkey>();
    for (const o of state.pending.values()) pendingMints.add(o.order.mint);

    // --- 4. Exits first: every held coin is judged on its own tape. ---
    const held = [...state.positions.keys()].sort();
    for (const mint of held) {
      if (orders.length >= cap) break;
      const h = state.positions.get(mint)!;
      const b = book(mint);
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete || b.exiting || pendingMints.has(mint)) continue;
      const value = exitValue(
        curve.virtual_quote_reserves,
        curve.virtual_token_reserves,
        curve.real_quote_reserves,
        h.token_amount,
      );
      const gain = h.cost_lamports > 0n ? Number(value - h.cost_lamports) / Number(h.cost_lamports) : 0;
      const tape = b.tape;
      const price = tape.length > 0 ? tape[tape.length - 1]!.price : 0;
      const trailed =
        gain >= p.trailArm && b.peakSinceEntry > 0 && price <= b.peakSinceEntry * (1 - p.trailPct);
      const stale = b.entryPrints >= p.stalePrints;
      const tp = b.surge ? p.surgeTakeProfit : p.takeProfit;
      const sl = b.surge ? p.surgeStopLoss : p.stopLoss;
      if (gain >= tp || gain <= -sl || trailed || stale) {
        orders.push({ side: 'sell', mint, token_amount: h.token_amount, max_slippage_bps: p.sellSlippageBps });
        b.exiting = true;
        continue;
      }
      // Pyramid once, into strength only: the bounce is working and buyers are still there.
      if (!b.pyramided && gain >= p.pyramidAt && b.committed < p.maxPerCoin) {
        const last = tape[tape.length - 1];
        if (last !== undefined && last.buy && orders.length < cap) {
          let amount = p.pyramidStake;
          if (b.committed + amount > p.maxPerCoin) amount = p.maxPerCoin - b.committed;
          const sizeCap = (state.maxBuyLamports(mint) * 97n) / 100n;
          if (amount > sizeCap) amount = sizeCap;
          if (amount >= p.minBuy && state.freeCashLamports() - amount - tx >= 0n) {
            orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
            b.committed += amount;
            b.pyramided = true;
            pendingMints.add(mint);
          }
        }
      }
    }

    // --- 5. New entries: only washouts that are already bouncing back. ---
    if (!guardTripped && entriesSent < p.maxEntries) {
      let entered = 0;
      let open = state.committedPositionCount();
      for (const mint of touched) {
        if (orders.length >= cap || entered >= p.maxEntriesPerBatch) break;
        if (open >= state.hello.caps.max_open_positions) break;
        if (state.positions.has(mint) || pendingMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const b = book(mint);
        if (slot < b.coolUntil) continue;
        const tape = b.tape;
        if (tape.length < p.flowWindow) continue;
        const last = tape[tape.length - 1]!;
        if (last.realSol < p.minRealSol) continue;
        // Trailing high inside the window, and the low printed since that high.
        let hi = 0;
        let hiAt = -1;
        for (let i = tape.length - 1; i >= 0; i--) {
          const t = tape[i]!;
          if (tape.length - 1 - i >= p.highPrints) break;
          if (t.price > hi) {
            hi = t.price;
            hiAt = i;
          }
        }
        if (hi <= 0 || hiAt < 0) continue;
        let low = Infinity;
        for (let i = hiAt; i < tape.length; i++) if (tape[i]!.price < low) low = tape[i]!.price;
        if (low === Infinity || low <= 0) continue;
        const dip = 1 - last.price / hi;
        if (dip < p.dipLo || dip > p.dipHi) continue;
        if (last.price < low * (1 + p.bouncePct)) continue;
        // Buyers stepping in: most of the recent prints are buys, the latest is one,
        // and the price is rising on most of the last few prints.
        let buys = 0;
        for (let i = tape.length - p.flowWindow; i < tape.length; i++) if (tape[i]!.buy) buys++;
        if (buys < p.flowMinBuys) continue;
        if (p.lastMustBeBuy && !last.buy) continue;
        let ups = 0;
        for (let i = tape.length - p.riseWindow; i < tape.length; i++) {
          if (i > 0 && tape[i]!.price > tape[i - 1]!.price) ups++;
        }
        if (ups < p.riseMin) continue;
        // Size the bite: the full stake, or the per-reply cap if that is smaller.
        let amount = p.stake;
        const sizeCap = (state.maxBuyLamports(mint) * 97n) / 100n;
        if (amount > sizeCap) amount = sizeCap;
        if (amount < p.minBuy) continue;
        if (state.freeCashLamports() - amount - tx < 0n) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        b.entryPrice = last.price;
        b.entryPrints = 0;
        b.peakSinceEntry = last.price;
        b.committed = amount;
        b.pyramided = false;
        b.surge = false;
        b.exiting = false;
        pendingMints.add(mint);
        entered++;
        open++;
        entriesSent++;
      }

      // Second leg — early surge: a young coin climbing fast on buy flow, before any washout
      // exists to buy. Small probe, no pyramid, same hard stop and trailing exit.
      for (const mint of touched) {
        if (orders.length >= cap || entered >= p.maxEntriesPerBatch) break;
        if (open >= state.hello.caps.max_open_positions) break;
        if (entriesSent >= p.maxEntries) break;
        if (state.positions.has(mint) || pendingMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const b = book(mint);
        if (slot < b.coolUntil) continue;
        const tape = b.tape;
        if (tape.length < p.surgeMinPrints || tape.length > p.surgeMaxPrints) continue;
        if (tape.length < p.surgeWindow) continue;
        const last = tape[tape.length - 1]!;
        if (last.realSol < p.surgeMinRealSol) continue;
        const ago = tape[tape.length - p.surgeWindow]!;
        if (ago.price <= 0 || last.price < ago.price * (1 + p.surgeRisePct)) continue;
        let buys = 0;
        for (let i = tape.length - p.surgeWindow; i < tape.length; i++) if (tape[i]!.buy) buys++;
        if (buys < p.surgeFlowMinBuys) continue;
        if (!last.buy) continue;
        let amount = p.surgeStake;
        const sizeCap = (state.maxBuyLamports(mint) * 97n) / 100n;
        if (amount > sizeCap) amount = sizeCap;
        if (amount < p.minBuy) continue;
        if (state.freeCashLamports() - amount - tx < 0n) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        b.entryPrice = last.price;
        b.entryPrints = 0;
        b.peakSinceEntry = last.price;
        b.committed = amount;
        b.pyramided = true;
        b.surge = true;
        b.exiting = false;
        pendingMints.add(mint);
        entered++;
        open++;
        entriesSent++;
      }
    }
    return orders;
  };
}
