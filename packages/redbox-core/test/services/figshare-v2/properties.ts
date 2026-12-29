import * as fc from 'fast-check';

export { fc };

// Replay one named property with Mocha --grep. Only synthetic inputs go to CI.
export function budget(stateful = false) {
  const seed = Number(process.env.FIGSHARE_FC_SEED ?? 1234);
  const numRuns = Number((stateful ? process.env.FIGSHARE_FC_SEQUENCES : process.env.FIGSHARE_FC_RUNS) ?? (stateful ? 20 : 100));
  if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(numRuns) || numRuns < 1) throw new Error('Invalid Figshare property budget or seed');
  return { seed, numRuns, path: process.env.FIGSHARE_FC_PATH, endOnFailure: !!process.env.FIGSHARE_FC_PATH };
}
