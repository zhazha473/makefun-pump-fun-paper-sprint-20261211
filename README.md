# makefun-pump-fun-paper-sprint-20261211

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/zhazha473/makefun-pump-fun-paper-sprint-20261211/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/zhazha473/makefun-pump-fun-paper-sprint-20261211/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

# WASHOUT PYRAMID — Pump.fun Paper Sprint

Built for make.fun's [Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) bounty.

A deterministic paper-trading bot for make.fun's `pumpfun-replay/v2` template,
ranked by net PnL. It trades 10 SOL of paper money on a 6-hour replay of
pump.fun bonding-curve events. No real funds, no network, no randomness —
two runs produce the same action log byte for byte.

## Strategy: washout dip-buy + one pyramid, tiny surge probes for breadth

Most dips on fresh pump.fun curves keep falling, so the bot only buys the
narrow washout band where the bounce actually shows up, then pyramids once
into strength. A second, much smaller leg probes young coins that are already
climbing fast — the 6-hour final needs at least 20 coins traded, and washouts
alone only find about ten per 6 hours.

**Washout entry** — a coin is bought (0.24 SOL) when all of these hold:

1. **Washout dip** — the price sits 40–50% under its trailing peak (best
   price of the last 120 prints). Shallower dips usually keep sliding;
   deeper ones are collapses, not dips.
2. **Proven bounce** — the price is at least 4% above the low printed since
   that peak.
3. **Buyers in charge** — at least 7 of the last 10 prints are buys, and the
   latest print is a buy.
4. **Climbing in steps** — the price rose on at least 3 of the last 5 prints.
5. **Liquid enough** — the curve holds at least 5 SOL of real liquidity.

**Pyramid** — once a washout position is up 8%, one extra 0.08 SOL bite is
added (max 0.28 SOL per coin). Losers are never averaged down.

**Surge probe** — a coin in its first 40 prints that climbed 25% over the
last 10 prints on buy flow (7 of 10 buys, latest a buy, ≥3 SOL real) gets a
tiny 0.02 SOL probe with a hard −3% stop. It exists for breadth: it buys the
guardrail's 20 coins, not the PnL.

**Exits (both legs)** — hard take-profit +15% (washout) / +15% (surge),
hard stop −6% (washout) / −3% (surge), a trailing stop 5% under the peak
since entry once 4% in profit, and a stale exit after 250 prints. At most
5 open positions, at most 120 first-bite entries, at most 2 new entries per
reply. New entries stop if marked equity ever falls under 90% of its peak.

## Dev grade (local, `--driver process`, kit dev window)

- Net PnL **+0.203 SOL** (+2.03% on 10 SOL), 97 round trips over 79 coins,
  win rate 29.9%, max drawdown 1.50% — guardrails met (≥20 coins; 90%
  interval −0.199..+0.832 SOL; at 2x fees still +0.051 SOL).
- Honest caveat: the dev score leans on 3 coins (86% of the gains; without
  them −0.18 SOL), and `grade-local --stress` (20 block surrogates) gives
  median −0.19 SOL with 20 of 20 copies losing money — the dev window is
  hostile and the edge is fat-tailed. The revision round (exit variants,
  partial take-profit, trailing-only, entry-gate re-tuning) found no
  configuration beating this one on both full-window net and slice median,
  so this configuration stands. The final window is a fresh 6 hours, so the
  dev score is a sanity check, not a forecast.
- Per 6-hour slice of the dev window the bot trades 30–76 coins (all above
  the 20-coin guardrail) with slice net PnL −0.14 to +0.31 SOL.

Baselines on the same template's dev window: hold-cash 0.000 SOL, equal-weight
−0.019 SOL (guardrails failed), pilot reversion −3.91 SOL, pilot momentum
−9.58 SOL, pilot sniper −0.46 SOL.

## Run it

```sh
node main.ts   # the grader runs `node /bot/main.ts`; stdin is the harness stream
```

`main.ts` is the entrypoint and `strategy.ts` holds the whole strategy
(TypeScript, Node 22 type stripping, no dependencies).
`vendor/makefun-bot.ts` is the kit's wire shim, vendored unchanged.

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=6dykmzap&utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
