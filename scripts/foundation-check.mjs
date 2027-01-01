import { pathToFileURL } from 'node:url';
import { reportFailure, run } from './lib.mjs';

// Full is intentionally additive: a runtime failure never becomes a skipped check.
export function foundationPlan(mode) {
  if (mode !== 'quick' && mode !== 'full')
    throw new Error('Use quick or full.');
  const steps = [
    ['pnpm', 'toolchain:check'],
    ['pnpm', 'db:validate'],
    ['pnpm', 'lint'],
    ['pnpm', 'format:check'],
    ['pnpm', 'typecheck'],
    ['pnpm', 'test'],
    ['pnpm', 'contract:check'],
    ['pnpm', 'contract:test'],
    ['node', 'docs/contracts/check-R1-002.mjs'],
    ['node', '--test', 'docs/contracts/check-R1-002.test.mjs'],
    ['node', '--test', 'scripts/ci/foundation-docs.node.mjs'],
  ];
  if (mode === 'full') {
    steps.push(
      ['pnpm', 'build'],
      ['pnpm', 'test:r1-002b'],
      ['pnpm', 'smoke'],
      ['pnpm', 'smoke:host'],
    );
  }
  return steps;
}

export async function runFoundation(
  mode,
  execute = async ([tool, ...args]) => {
    await run(tool === 'node' ? process.execPath : tool, args);
  },
) {
  const steps = foundationPlan(mode);
  for (const [index, step] of steps.entries()) {
    console.log(`[${index + 1}/${steps.length}] ${step.join(' ')}`);
    await execute(step);
  }
  console.log(
    `PASS local foundation ${mode}; all ${steps.length} commands completed.`,
  );
  if (mode === 'full') {
    console.log(
      'NOT_RUN: hosted-only ordinary persistent lifecycle and Windows boundaries; see FULL CI.',
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (
    args.length > 1 ||
    (args.length && !['--quick', '--full'].includes(args[0]))
  ) {
    console.error('Usage: pnpm foundation:check [--quick|--full]');
    process.exitCode = 2;
  } else {
    runFoundation(args[0] === '--full' ? 'full' : 'quick').catch(reportFailure);
  }
}
