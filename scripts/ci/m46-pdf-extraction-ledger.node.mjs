// Invented ledger structures for policy mutation tests only; no scanner evidence.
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
const tag = (role) => project + '-' + role + ':trial';
const image = (n) => 'sha256:' + id(n);
const genuineRoles = {
  'm46-postgres': null,
  'm46-redis': null,
  'm46-init': 'build',
  'm46-api': 'api',
  'm46-signatures': 'clam',
  'm46-clamd': 'clam',
  'm46-pdf-monitor': 'api',
  'm46-pdf-raw': 'api',
  'm46-pdf-verifier': 'pdf-positive',
  'm46-pdf-fixtures': 'pdf',
  'm46-parser': 'pdf-parser',
};
const controlledRoles = {
  'm46-postgres': null,
  'm46-init': 'build',
  'm46-pdf-control': 'pdf-extract-db',
  'm46-pdf-unit': 'pdf-positive-unit',
  'm46-parser-unit': 'pdf-parser-unit',
};
const genuine = {
  authority: 'SEALED_PDF_CANDIDATES_ONLY',
  documents: 2,
  decoded_streams: 34,
  unsupported_documents: 1,
  current_qualifications: 0,
  extracted_documents: 2,
  extracted_candidates: 68,
  persisted_runs: 3,
  persisted_candidates: 132,
  physical_origins: 132,
  no_partial: true,
  scoped_replay: true,
  overlapping_manual_review: true,
  revocation_epoch_denied: true,
  old_generic_admission_denied: true,
  l0_denied: true,
  evidence: 'GENUINE_SEALED_PDF_EXTRACTION_ONLY',
  result: 'PASS_REAL_ISOLATED_SEALED_PDF_EXTRACTION_ONLY',
};
const controlled = {
  authority: 'NONE',
  documents: 0,
  decoded_streams: 0,
  extracted_documents: 0,
  extracted_candidates: 0,
  unit_tests: 18,
  parser_unit_tests: 9,
  unit_networkless: true,
  evidence: 'CONTROLLED_PDF_EXTRACTION_DB_ONLY',
  result: 'PASS_CONTROLLED_PDF_EXTRACTION_DB_CONTRACT_ONLY',
};
function fixture(mode) {
  const real = mode === 'genuine';
  const roles = real ? genuineRoles : controlledRoles;
  const images = Object.fromEntries(
    (real
      ? ['build', 'api', 'clam', 'pdf', 'pdf-positive', 'pdf-parser']
      : [
          'build',
          'pdf',
          'pdf-positive',
          'pdf-positive-unit',
          'pdf-parser-unit',
          'pdf-extract-db',
        ]
    ).map((role, i) => [tag(role), image(50 + i)]),
  );
  const networks = Object.fromEntries(
    (real
      ? [
          'm46-db',
          'm46-cache',
          'm46-stream',
          'm46-scan',
          'm46-signature-egress',
          'm46-pdf-parse',
        ]
      : ['m46-db']
    ).map((n, i) => [n, id(40 + i)]),
  );
  const containers = Object.fromEntries(
    Object.entries(roles).map(([name, role], i) => [
      name,
      {
        id: id(i + 1),
        image_id: role === null ? image(i + 70) : images[tag(role)],
      },
    ]),
  );
  const started = '2026-12-29T12:00:00Z';
  return {
    task: 'M4.6',
    run,
    project,
    context: 'default',
    endpoint: 'unix:///var/run/docker.sock',
    daemon: 'synthetic-ledger-only',
    started,
    finished: '2026-12-29T12:15:00Z',
    creation_intents: [
      ...Object.keys(images).map((identity) => ({
        kind: 'build',
        identity,
        at: started,
      })),
      ...[
        'postgres:18.6-bookworm',
        ...(real ? ['redis:8.10.1-alpine3.23'] : []),
      ].map((identity) => ({
        kind: 'pull-shared-image',
        identity,
        at: started,
      })),
      {
        kind: 'compose-create',
        identity: {
          services: Object.keys(containers).sort(),
          networks: Object.keys(networks).sort(),
          volumes: [],
        },
        at: started,
      },
    ],
    containers,
    networks,
    images,
    volumes: [],
    residual: [],
    observations: ['structural invented test only'],
    source_commit: sha,
    mode,
    cleanup: 'CONFIRMED',
    retained: 'shared images only',
    ...(real ? genuine : controlled),
  };
}
function verify(root, mode, candidate = sha) {
  const r = spawnSync(
    'python3',
    ['-B', 'scripts/m46-pdf-extraction-ledger-check.py', root, mode, candidate],
    { encoding: 'utf8' },
  );
  assert.equal(r.error, undefined);
  return r;
}
for (const mode of ['genuine', 'controlled'])
  test(`extraction PDF ${mode} ledger strictly distinguishes candidates-only from controlled proof, resource ownership and exact SHA`, () => {
    const root = mkdtempSync(join(tmpdir(), 'm46-positive-policy-'));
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
      for (const key of Object.keys(v)) {
        const missing = structuredClone(v);
        delete missing[key];
        save(missing);
        assert.equal(verify(root, mode).status, 1, `missing ${key}`);
      }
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
        { unknown: true },
        { finished: '2026-12-29T14:00:00Z' },
        { creation_intents: [] },
        { observations: [] },
        {
          containers: {
            ...v.containers,
            foreign: { id: id(70), image_id: image(71) },
          },
        },
        {
          containers: {
            ...v.containers,
            'm46-init': { ...v.containers['m46-init'], image_id: image(99) },
          },
        },
        { images: { ...v.images, [tag('build')]: 'not-a-sha' } },
        { images: { ...v.images, [tag('build')]: v.images[tag('pdf')] } },
        { creation_intents: v.creation_intents.slice(1) },
        ...(mode === 'genuine'
          ? [
              { unsupported_documents: 0 },
              { persisted_runs: 2 },
              { current_qualifications: 1 },
              { persisted_candidates: 131 },
              { physical_origins: 131 },
              { extracted_candidates: 67 },
              { overlapping_manual_review: false },
              { scoped_replay: false },
              { revocation_epoch_denied: false },
              { old_generic_admission_denied: false },
              { no_partial: false },
              { l0_denied: false },
              { unit_tests: 18 },
            ]
          : [
              { unit_tests: 17 },
              { parser_unit_tests: 8 },
              { unit_networkless: false },
              { persisted_runs: 3 },
            ]),
      ]) {
        save({ ...v, ...patch });
        assert.equal(verify(root, mode).status, 1, JSON.stringify(patch));
      }
      for (const encoded of [
        JSON.stringify(v).replace('{', '{"authority":"NONE",'),
        JSON.stringify(v).replace(
          '"documents":' + v.documents,
          '"documents":NaN',
        ),
        JSON.stringify(v).replace(
          '"documents":' + v.documents,
          '"documents":' + v.documents + '.0',
        ),
        ' '.repeat(131073),
      ]) {
        writeFileSync(file, encoded);
        assert.equal(verify(root, mode).status, 1);
      }
      save(v);
      const second = join(root, project + '-other');
      mkdirSync(second);
      writeFileSync(join(second, 'ledger.json'), JSON.stringify(v));
      assert.equal(verify(root, mode).status, 1);
      rmSync(second, { recursive: true });
      const local = join(root, 'local.json');
      writeFileSync(local, JSON.stringify(v));
      rmSync(file);
      symlinkSync(local, file);
      assert.equal(verify(root, mode).status, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
