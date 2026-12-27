import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verifyFrozen } from './check-M2-CAT-DOCUMENTS-v2-frozen.mjs';

test('exact approved package and evidence supplement', () => {
  const manifest = verifyFrozen();
  assert.equal(manifest.supplement.exploratoryProtocolOnly, true);
});

for (const path of [
  'M2-CAT-DOCUMENTS-v2-frozen-manifest.json',
  'M2-CAT-DOCUMENTS-v2-candidate-manifest.json',
  'M2-CAT-DOCUMENTS-draft.2.md',
  'M2-CAT-DOCUMENTS-v2.openapi.json',
  'M2-CAT-DOCUMENTS-v2-freeze.md',
]) {
  test(`cannot silently change pinned ${path}`, () => {
    assert.throws(() =>
      verifyFrozen((file) =>
        file.endsWith(path)
          ? Buffer.concat([readFileSync(file), Buffer.from('\n')])
          : readFileSync(file),
      ),
    );
  });
}
