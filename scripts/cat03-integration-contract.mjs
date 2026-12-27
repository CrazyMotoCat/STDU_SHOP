import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Integration-only proof: the immutable historical CAT-03 checker still
// verifies its original R1-004 1.0 bytes and runs its original tests. The
// current candidate must instead match the exact owner-approved additive 1.1
// profile already pinned in R1-018. Neither historical contract is edited.
const root = fileURLToPath(new URL('../', import.meta.url));
const historicalHead = '5408eb8d05080d86e6aa8bf5513f9bbcb4f87ac6';
const historicalTree = '4e797df7ec6ee451f8a90741073f618790be43db';
const approvedHead = 'ff7fc4afdb9459d489cbef13752ad1ac53cef391';
const approvedTree = '1d3f251a0f4719e5bac3e0331bc73d3247f4c852';
const proposals = 'docs/contracts/proposals/';
const catalogPath = 'docs/contracts/R1-004-catalog.openapi.json';
const frozenManifest = proposals + 'M2-CAT-DOCUMENTS-v2-frozen-manifest.json';
const frozenChecker = proposals + 'check-M2-CAT-DOCUMENTS-v2-frozen.mjs';
const frozenTest = proposals + 'check-M2-CAT-DOCUMENTS-v2-frozen.test.mjs';
const candidateChecker = proposals + 'check-M2-CAT-DOCUMENTS-v2.mjs';
const candidateTest = proposals + 'check-M2-CAT-DOCUMENTS-v2.test.mjs';
const immutablePrior = Object.freeze({
  'docs/contracts/R1-002-staff.openapi.json':
    '1667f77e46c28de2a5f088a688fd10178e07e6895c409a3e0d3a9f93f0798f94',
  [catalogPath]:
    '3ce7148acbb15008f3d8ae23242bcb1c8ffa863d115d3eac6252219c02d51639',
  'docs/contracts/R1-010D-malware-scan-contract.md':
    '38c038a7b978b2dcaec95cef697cd4a763e4eb70b598304510d2ba921d071815',
  [proposals + 'M2-CAT-DOCUMENTS-draft.1.md']:
    '322f0389a207d329af9daaac1e49ad4bf52b11cc93cc6136171a6cfb1a11b52e',
});
const frozenEntrypoints = Object.freeze({
  [frozenManifest]:
    '295015c94132e5b090d31e7c5fedd5ada305fd5b7c90cf80e1049d0347522995',
  [frozenChecker]:
    '8a989d77d9c59cc711f8bbfc3e85feced860f6c62f388bf9b200574d76f6f2cb',
  [frozenTest]:
    'affe751622cf0eac22a61a71982ec854ba63ac6ec395d320cc2a7f25b81c2079',
});
// Exact raw pins, not permissive normalization, from approved source ff7fc4af
// and the R1-018 frozen manifest's six overrides plus one amendment document.
const approvedProfile = Object.freeze({
  '.agent/tasks/R1-004B/contract-lock.json':
    'eab799ce33af50790ab075971e5207df95e8b3deb1552bd75e3fc924a1f5feca',
  '.agent/tasks/R1-004B/verify-contract-lock.mjs':
    '7cf75bca5cf154ae4d044e251027853dea6e8d1485149c90b90721bcb0b86782',
  [catalogPath]:
    '5b5e919ef70596800e02bca6cbb36cc117c0f40f8bd0e15ef52461486511135e',
  'docs/contracts/check-R1-004.mjs':
    'ce17575fefeb377b05548d348fb01035685b9cc757fa9a7d823ab2d9991382f9',
  'docs/contracts/check-R1-004.test.mjs':
    '85611c6803d8c8cfabb7268d2849d64568fb20daaa557a42aec50fa81c7cd057',
  'docs/contracts/generate-R1-004-openapi.mjs':
    'fa576bfbc151b118db06bf053567dffb3eb04a235a5795272479998f7e743499',
  'docs/contracts/R1-004-M2-CAT-01-amendment.md':
    '0018de5426db728ec0cd6b120226e54f7822ae7562444ac0a10fba14696f555f',
});
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const exact = (bytes, hash, path) => {
  assert(Buffer.isBuffer(bytes), `${path}: missing bytes`);
  assert.equal(sha(bytes), hash, `${path}: raw bytes`);
  return bytes;
};
const git = (...args) =>
  execFileSync('git', args, {
    cwd: root,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    maxBuffer: 8 * 1024 * 1024,
  });
export function sourceReaders() {
  assert.equal(
    git('rev-parse', `${historicalHead}^{tree}`).toString().trim(),
    historicalTree,
  );
  assert.equal(
    git('rev-parse', `${approvedHead}^{tree}`).toString().trim(),
    approvedTree,
  );
  return {
    current: (path) => readFileSync(join(root, path)),
    historical: (path) => git('show', `${historicalHead}:${path}`),
    approved: (path) => git('show', `${approvedHead}:${path}`),
  };
}

// Returns exact historical bytes for the isolated historical checker. The
// dependency injection here is only for pure regression tests; the command
// entrypoint always calls sourceReaders() with immutable Git commit IDs.
export function verifyIntegrationInputs({ current, historical, approved }) {
  const historicalBytes = new Map();
  const checkHistorical = (path, hash) => {
    const bytes = exact(historical(path), hash, `historical ${path}`);
    historicalBytes.set(path, bytes);
    return bytes;
  };
  for (const [path, hash] of Object.entries(frozenEntrypoints)) {
    exact(current(path), hash, `current ${path}`);
    checkHistorical(path, hash);
  }
  const manifest = JSON.parse(
    historicalBytes.get(frozenManifest).toString('utf8'),
  );
  assert.equal(manifest.status, 'FROZEN');
  assert.equal(manifest.version, '0.2.0');
  assert.equal(manifest.runtimeGate, 'NOT_EXECUTED');
  assert.equal(Object.keys(manifest.approvedFiles).length, 11);
  for (const [path, hash] of Object.entries({
    ...manifest.approvedFiles,
    [manifest.supplement.file]: manifest.supplement.sha256,
  })) {
    exact(current(path), hash, `current ${path}`);
    checkHistorical(path, hash);
  }
  for (const [path, hash] of Object.entries(immutablePrior)) {
    checkHistorical(path, hash);
    if (path !== catalogPath) exact(current(path), hash, `current ${path}`);
  }
  assert.equal(Object.keys(approvedProfile).length, 7);
  for (const [path, hash] of Object.entries(approvedProfile)) {
    const original = exact(approved(path), hash, `approved ${path}`);
    assert.deepEqual(
      exact(current(path), hash, `current ${path}`),
      original,
      `${path}: exact approved blob`,
    );
  }
  return historicalBytes;
}

function runNode(cwd, ...args) {
  execFileSync(process.execPath, args, { cwd, stdio: 'inherit' });
}

export async function checkIntegration() {
  const historicalBytes = verifyIntegrationInputs(sourceReaders());
  const snapshot = mkdtempSync(join(tmpdir(), 'stdu-cat03-history-'));
  try {
    for (const [path, bytes] of historicalBytes) {
      const target = join(snapshot, path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, bytes, { mode: 0o600, flag: 'wx' });
    }
    // Run the untouched historical CLI and both original test files. This is
    // the real verifyPrior() on the exact immutable 1.0 baseline, not a bypass.
    runNode(snapshot, frozenChecker);
    runNode(snapshot, '--test', candidateTest, frozenTest);
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
  // The checked current candidate files are byte-identical to the historical
  // frozen package; independently run its current frozen and semantic checks.
  const { verifyFrozen } =
    await import('../docs/contracts/proposals/check-M2-CAT-DOCUMENTS-v2-frozen.mjs');
  const { verify, loadCandidate } =
    await import('../docs/contracts/proposals/check-M2-CAT-DOCUMENTS-v2.mjs');
  verifyFrozen();
  verify(loadCandidate());
  // The current exact approved profile must also reverse-project to the
  // original 1.0 semantics, while verifying all 19 historical locks.
  runNode(root, '.agent/tasks/R1-004B/verify-contract-lock.mjs');
  console.log(
    'PASS CAT-03 integration: immutable historical 1.0 checks and tests, exact current frozen 0.2.0 semantics, seven approved catalog 1.1 pins and reverse projection. No runtime gate asserted.',
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await checkIntegration();
}
