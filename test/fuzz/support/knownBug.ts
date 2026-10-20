/**
 * Regression pins for confirmed defects ("[B-xx]" tests).
 *
 * By default a known-bug test is `it.failing`: it PASSES while the defect
 * exists and turns RED the moment someone fixes it, which is the cue to
 * promote it to a plain `it`. With FUZZ_SHOW_KNOWN_BUGS=1 they run as normal
 * tests so the raw failure (counterexample, seed, assertion) is visible.
 */
export const knownBug: typeof it = (
  process.env.FUZZ_SHOW_KNOWN_BUGS ? it : it.failing
) as typeof it;
