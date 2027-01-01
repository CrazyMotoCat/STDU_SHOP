// Structural policy tests only. These invented ledger values are not scanner
// evidence and cannot substitute for either actual mandatory hosted job.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const sha = 'a'.repeat(40);
const run = 'b'.repeat(32);
const project = 'stdu-m46-' + run;
const id = (n) => n.toString(16).padStart(64, '0');
const resourceSets = {
  genuine: {
    containers: [
      'm46-postgres',
      'm46-redis',
      'm46-init',
      'm46-api',
      'm46-signatures',
      'm46-clamd',
      'm46-pdf-monitor',
      'm46-pdf-raw',
      'm46-pdf-verifier',
      'm46-pdf-fixtures',
    ],
    networks: [
      'm46-db',
      'm46-cache',
      'm46-stream',
      'm46-scan',
      'm46-signature-egress',
    ],
    images: ['build', 'api', 'clam', 'pdf', 'pdf-db'],
  },
  controlled: {
    containers: ['m46-postgres', 'm46-init', 'm46-pdf-control'],
    networks: ['m46-db'],
    images: ['build', 'pdf', 'pdf-db'],
  },
};
function fixture(mode) {
  const sets = resourceSets[mode];
  return {
    source_commit: sha,
    run,
    project,
    mode,
    authority: 'NONE',
    cleanup: 'CONFIRMED',
    residual: [],
    volumes: [],
    documents: mode === 'genuine' ? 2 : 0,
    decoded_streams: mode === 'genuine' ? 34 : 0,
    evidence:
      mode === 'genuine' ? 'GENUINE_PDF_DRY_ONLY' : 'CONTROLLED_DB_ONLY',
    result:
      mode === 'genuine'
        ? 'PASS_REAL_ISOLATED_DB_DRY_ONLY'
        : 'PASS_CONTROLLED_DB_CONTRACT_ONLY',
    containers: Object.fromEntries(
      sets.containers.map((name, i) => [
        name,
        { id: id(i + 1), image_id: 'sha256:' + id(i + 20) },
      ]),
    ),
    networks: Object.fromEntries(
      sets.networks.map((name, i) => [name, id(i + 40)]),
    ),
    images: Object.fromEntries(
      sets.images.map((name, i) => [
        project + '-' + name + ':trial',
        'sha256:' + id(i + 50),
      ]),
    ),
  };
}
function verify(root, mode, candidate = sha) {
  const r = spawnSync(
    'python3',
    ['-B', 'scripts/m46-pdf-db-ledger-check.py', root, mode, candidate],
    { encoding: 'utf8' },
  );
  assert.equal(r.error, undefined);
  return r;
}
for (const mode of ['genuine', 'controlled'])
  test(`PDF DB ledger ${mode} validation refuses any missing or crossed evidence`, () => {
    const root = mkdtempSync(join(tmpdir(), 'm46-ledger-policy-'));
    try {
      const dir = join(root, project + '-owned');
      mkdirSync(dir);
      const file = join(dir, 'ledger.json');
      const v = fixture(mode);
      const save = (value) => writeFileSync(file, JSON.stringify(value));
      save(v);
      assert.equal(verify(root, mode).status, 0);
      assert.equal(verify(root, mode, 'c'.repeat(40)).status, 1);
      assert.equal(
        verify(root, mode === 'genuine' ? 'controlled' : 'genuine').status,
        1,
      );
      for (const patch of [
        { source_commit: 'main' },
        { cleanup: 'BLOCKED' },
        { residual: [id(1)] },
        { volumes: ['unknown'] },
        { authority: 'CLEAN' },
        { documents: true },
        { decoded_streams: 33 },
        { result: 'PASS' },
        { evidence: 'CONTROLLED_OR_GENUINE' },
        { project: 'stdu-m46-other' },
        { containers: {} },
        { networks: {} },
        { images: {} },
        {
          containers: {
            ...v.containers,
            foreign: { id: id(70), image_id: 'sha256:' + id(71) },
          },
        },
        { images: { ...v.images, [project + '-build:trial']: 'not-a-sha' } },
      ]) {
        save({ ...v, ...patch });
        assert.equal(verify(root, mode).status, 1, JSON.stringify(patch));
      }
      writeFileSync(
        file,
        JSON.stringify(v).replace('{', '{"authority":"NONE",'),
      );
      assert.equal(verify(root, mode).status, 1, 'duplicate JSON fields');
      writeFileSync(file, ' '.repeat(131073));
      assert.equal(verify(root, mode).status, 1, 'unbounded ledger');
      save(v);
      const second = join(root, project + '-second');
      mkdirSync(second);
      writeFileSync(join(second, 'ledger.json'), JSON.stringify(v));
      assert.equal(verify(root, mode).status, 1, 'multiple matching ledgers');
      rmSync(second, { recursive: true });
      const local = join(root, 'untrusted.json');
      writeFileSync(local, JSON.stringify(v));
      rmSync(file);
      symlinkSync(local, file);
      assert.equal(verify(root, mode).status, 1, 'symlink');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
