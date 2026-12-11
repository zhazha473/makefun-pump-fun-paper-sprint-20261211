// WASHOUT PYRAMID — entrypoint. The strategy lives in strategy.ts; this file only hands it to
// the harness shim. Run by the grader as `node /bot/main.ts` (Node strips the types; no build,
// no install, no network, no environment reads).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot({
  onBatch: createStrategy(DEFAULT_PARAMS),
});
