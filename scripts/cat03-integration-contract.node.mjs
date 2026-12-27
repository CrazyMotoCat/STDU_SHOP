import assert from 'node:assert/strict';
import test from 'node:test';
import {
  sourceReaders,
  verifyIntegrationInputs,
} from './cat03-integration-contract.mjs';

const readers = sourceReaders();
// Cache exact immutable objects once; mutations exercise only the pure
// assertion boundary and never alter files or execute a changed checker.
const cached = Object.fromEntries(
  Object.entries(readers).map(([name, read]) => {
    const cache = new Map();
    return [
      name,
      (path) => {
        if (!cache.has(path)) cache.set(path, read(path));
        return cache.get(path);
      },
    ];
  }),
);
const catalog = 'docs/contracts/R1-004-catalog.openapi.json';
const proposal = 'docs/contracts/proposals/M2-CAT-DOCUMENTS-v2.openapi.json';
const frozen = 'docs/contracts/proposals/check-M2-CAT-DOCUMENTS-v2-frozen.mjs';
const prior = 'docs/contracts/R1-002-staff.openapi.json';
const amendment = 'docs/contracts/R1-004-M2-CAT-01-amendment.md';
const changed = (scope, path, transform) => ({
  ...cached,
  [scope]: (key) =>
    key === path ? transform(cached[scope](key)) : cached[scope](key),
});
const append = (bytes) => Buffer.concat([bytes, Buffer.from('\n')]);
test('exact immutable CAT-03 history and approved current 1.1 profile are both required', () => {
  const result = verifyIntegrationInputs(cached);
  assert(result.has(catalog));
  assert(result.has(frozen));
  assert.notDeepEqual(result.get(catalog), cached.current(catalog));
});
for (const [scope, path] of [
  ['historical', catalog],
  ['historical', prior],
  ['historical', frozen],
  ['current', catalog],
  ['current', proposal],
  ['current', frozen],
  ['current', prior],
  ['current', amendment],
  ['approved', amendment],
]) {
  test(`reject raw drift in ${scope} ${path}`, () => {
    assert.throws(() => verifyIntegrationInputs(changed(scope, path, append)));
  });
}
test('historical 1.0 alone does not satisfy the exact current 1.1 profile', () => {
  assert.throws(() =>
    verifyIntegrationInputs(
      changed('current', catalog, () => cached.historical(catalog)),
    ),
  );
});
test('approved 1.1 alone does not satisfy the original historical 1.0 pin', () => {
  assert.throws(() =>
    verifyIntegrationInputs(
      changed('historical', catalog, () => cached.current(catalog)),
    ),
  );
});
test('missing historical object cannot be treated as a successful comparison', () => {
  assert.throws(() =>
    verifyIntegrationInputs(changed('historical', catalog, () => undefined)),
  );
});
