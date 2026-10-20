import type fc from 'fast-check';

const int = (name: string, fallback: number): number => {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

/**
 * All fuzz knobs. Every one is overridable from the environment so CI can run
 * a small deterministic suite on pull requests and a larger one on a schedule.
 */
export const FUZZ = {
  /** Fixed by default => a plain `npm run test:fuzz` is reproducible. */
  seed: int('FUZZ_SEED', 20260503),
  numRuns: int('FUZZ_NUM_RUNS', 60),
  maxStringLength: int('FUZZ_MAX_STRING_LENGTH', 256),
  maxOperations: int('FUZZ_MAX_OPERATIONS', 14),
  concurrency: int('FUZZ_CONCURRENCY', 8),
  /** Upper bound for generated upload / body sizes, in bytes. */
  maxPayloadBytes: int('FUZZ_MAX_PAYLOAD_BYTES', 64 * 1024),
  /** Optional fast-check replay path, printed in every failure report. */
  replayPath: process.env.FUZZ_REPLAY_PATH || undefined,
};

/**
 * fast-check parameters shared by every property. On failure fast-check prints
 * `seed`, `path` and the shrunk counterexample; feeding them back through
 * FUZZ_SEED / FUZZ_REPLAY_PATH replays exactly that case.
 */
export function fcParams<T>(
  overrides: Partial<fc.Parameters<T>> = {},
): fc.Parameters<T> {
  return {
    seed: FUZZ.seed,
    numRuns: FUZZ.numRuns,
    path: FUZZ.replayPath,
    ...overrides,
  };
}

// Echoed once per worker so a CI log always carries the seed.
// eslint-disable-next-line no-console
console.log(
  `[fuzz] seed=${FUZZ.seed} numRuns=${FUZZ.numRuns} maxOps=${FUZZ.maxOperations} replayPath=${FUZZ.replayPath ?? '-'}`,
);

/**
 * Scales a property's hand-tuned run count by FUZZ_NUM_RUNS, using the default
 * (60) as the baseline: `scaled(80)` is 80 runs by default and 1333 runs when
 * FUZZ_NUM_RUNS=1000. Keeps cheap properties cheap and heavy ones heavy.
 */
export const scaled = (baseline: number): number =>
  Math.max(1, Math.round((baseline * FUZZ.numRuns) / 60));
