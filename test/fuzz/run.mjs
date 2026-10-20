#!/usr/bin/env node
// Cross-platform launcher for the fuzz suite (sets the FUZZ_* environment
// without shell-specific syntax).
//
//   npm run test:fuzz                    default (seed 20260503, 60 runs)
//   npm run test:fuzz -- --seed 42       a specific seed
//   npm run test:fuzz -- --runs 500      deeper search
//   npm run test:fuzz:heavy              1000 runs
//   npm run test:fuzz -- --seed 42 --replay "4:1:0"   replay a fast-check path
//   npm run test:fuzz:known-bugs         run [B-xx] pins as plain tests (they FAIL, showing each defect)
//   npm run test:fuzz:unit | :integration
//   anything after `--` that is not recognised is passed straight to jest
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
// jest does not export its bin script, so locate it through package.json.
const jest = path.join(path.dirname(require.resolve('jest/package.json')), 'bin', 'jest.js');

const env = { ...process.env };
const passthrough = [];
const args = process.argv.slice(2);

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  switch (arg) {
    case '--seed':
      env.FUZZ_SEED = args[++i];
      break;
    case '--runs':
      env.FUZZ_NUM_RUNS = args[++i];
      break;
    case '--heavy':
      env.FUZZ_NUM_RUNS ??= '1000';
      break;
    case '--replay':
      env.FUZZ_REPLAY_PATH = args[++i];
      break;
    case '--known-bugs':
      env.FUZZ_SHOW_KNOWN_BUGS = '1';
      break;
    case '--unit':
      passthrough.push('-t', '\\[unit fuzz\\]');
      break;
    case '--integration':
      passthrough.push('-t', '\\[integration fuzz\\]');
      break;
    default:
      passthrough.push(arg);
  }
}

console.log(
  `[fuzz] FUZZ_SEED=${env.FUZZ_SEED ?? '(default 20260503)'} FUZZ_NUM_RUNS=${env.FUZZ_NUM_RUNS ?? '(default 60)'}` +
    (env.FUZZ_REPLAY_PATH ? ` FUZZ_REPLAY_PATH=${env.FUZZ_REPLAY_PATH}` : '') +
    (env.FUZZ_SHOW_KNOWN_BUGS ? ' FUZZ_SHOW_KNOWN_BUGS=1' : ''),
);

const result = spawnSync(
  process.execPath,
  [jest, '--config', 'test/jest-fuzz.json', ...passthrough],
  { stdio: 'inherit', env },
);
process.exit(result.status ?? 1);
