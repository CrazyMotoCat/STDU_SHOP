import assert from 'node:assert/strict';
import test from 'node:test';
import { foundationPlan, runFoundation } from '../foundation-check.mjs';

test('foundation modes expose their actual checks and full adds runtime proofs', () => {
  const quick = foundationPlan('quick').map((step) => step.join(' '));
  const full = foundationPlan('full').map((step) => step.join(' '));
  for (const step of [
    'pnpm toolchain:check',
    'pnpm db:validate',
    'pnpm lint',
    'pnpm format:check',
    'pnpm typecheck',
    'pnpm test',
    'node --test scripts/ci/foundation-docs.node.mjs',
  ]) {
    assert.ok(quick.includes(step), step);
  }
  assert.deepEqual(full.slice(0, quick.length), quick);
  for (const step of [
    'pnpm build',
    'pnpm test:r1-002b',
    'pnpm smoke',
    'pnpm smoke:host',
  ]) {
    assert.ok(full.includes(step), step);
    assert.ok(!quick.includes(step), step);
  }
  assert.throws(() => foundationPlan('unknown'));
});

test('a failed check stops the plan and cannot be reported as passed', async () => {
  const calls = [];
  await assert.rejects(
    runFoundation('quick', async (step) => {
      calls.push(step);
      if (calls.length === 2) throw new Error('injected failure');
    }),
    /injected failure/,
  );
  assert.equal(calls.length, 2);
});
