import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadCandidate,
  verify,
  verifyPrior,
} from './check-M2-CAT-DOCUMENTS-v2.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifestPath = join(here, 'M2-CAT-DOCUMENTS-v2-frozen-manifest.json');
const manifestDigest =
  '295015c94132e5b090d31e7c5fedd5ada305fd5b7c90cf80e1049d0347522995';

export function verifyFrozen(read = readFileSync) {
  const bytes = read(manifestPath);
  assert.equal(digest(bytes), manifestDigest, 'frozen manifest bytes');
  const manifest = JSON.parse(bytes.toString('utf8'));
  assert.equal(manifest.status, 'FROZEN');
  assert.equal(
    manifest.approvedSourceHead,
    '9c64be2ea0405783ab16c7f5e5729af6a6e4e8c1',
  );
  assert.equal(
    manifest.approvedSourceTree,
    '21b4141f87ee2a629076def92b5c6280805a582c',
  );
  assert.equal(manifest.runtimeGate, 'NOT_EXECUTED');
  assert.equal(manifest.supplement.fullWorkerGatePassed, false);
  assert.equal(Object.keys(manifest.approvedFiles).length, 11);
  for (const [path, expected] of Object.entries(manifest.approvedFiles)) {
    assert.equal(digest(read(join(root, path))), expected, path);
  }
  assert.equal(
    digest(read(join(root, manifest.supplement.file))),
    manifest.supplement.sha256,
  );
  return manifest;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  verifyFrozen();
  verify(loadCandidate());
  verifyPrior();
  console.log(
    'PASS FROZEN 0.2.0 exact owner-approved eleven paths and exploratory TCP evidence; runtime NOT_EXECUTED',
  );
}
