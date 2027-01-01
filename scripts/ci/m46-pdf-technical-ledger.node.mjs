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
  'm46-browser': 'browser',
};
const controlledRoles = {
  'm46-postgres': null,
  'm46-init': 'build',
  'm46-pdf-control': 'pdf-tech-db',
};
const genuine = {
  authority: 'SEALED_PDF_TECHNICAL_ONLY',
  documents: 4,
  decoded_streams: 38,
  extracted_documents: 4,
  extracted_candidates: 76,
  persisted_runs: 4,
  persisted_candidates: 76,
  physical_origins: 76,
  technical_revisions: 4,
  technical_events: 11,
  manual_decisions: 38,
  match_plans: 42,
  technical_handoffs: 3,
  overlap_resolved: 32,
  no_duplicate_groups: true,
  overlap_approval_blocked: true,
  browser_approved: true,
  assignment_stale_denied: true,
  catalog_stale_denied: true,
  corpus_reinstate_denied: true,
  monitor_stopped: true,
  fresh_pdf_denied: true,
  retained_after_monitor: true,
  eligibleForQuote: false,
  l0_denied: true,
  current_receipts: 0,
  current_qualifications: 0,
  evidence: 'GENUINE_SEALED_PDF_TECHNICAL_ONLY',
  result: 'PASS_REAL_ISOLATED_SEALED_PDF_TECHNICAL_ONLY',
};
const controlled = {
  authority: 'NONE',
  documents: 0,
  decoded_streams: 0,
  extracted_documents: 0,
  extracted_candidates: 0,
  technical_revisions: 0,
  technical_handoffs: 0,
  evidence: 'CONTROLLED_PDF_TECHNICAL_DB_ONLY',
  result: 'PASS_CONTROLLED_PDF_TECHNICAL_DB_CONTRACT_ONLY',
};
function fixture(mode) {
  const real = mode === 'genuine';
  const roles = real ? genuineRoles : controlledRoles;
  const images = Object.fromEntries(
    (real
      ? ['build', 'api', 'clam', 'pdf', 'pdf-positive', 'pdf-parser', 'browser']
      : ['build', 'pdf', 'pdf-positive', 'pdf-tech-db', 'pdf-extract-db']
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
          'm46-web',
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
    ['-B', 'scripts/m46-pdf-technical-ledger-check.py', root, mode, candidate],
    { encoding: 'utf8' },
  );
  assert.equal(r.error, undefined);
  return r;
}
for (const mode of ['genuine', 'controlled'])
  test(`technical PDF ${mode} ledger strictly distinguishes synthetic single-run technical receipts from controlled proof, resource ownership and exact SHA`, () => {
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
              { technical_handoffs: 4 },
              { technical_revisions: 3 },
              { technical_events: 12 },
              { manual_decisions: 37 },
              { match_plans: 41 },
              { persisted_runs: 3 },
              { persisted_candidates: 75 },
              { physical_origins: 75 },
              { overlap_resolved: 31 },
              { overlap_approval_blocked: false },
              { eligibleForQuote: true },
              { no_duplicate_groups: false },
              { browser_approved: false },
              { current_receipts: 1 },
              { current_qualifications: 1 },
              { monitor_stopped: false },
              { fresh_pdf_denied: false },
              { retained_after_monitor: false },
              { assignment_stale_denied: false },
              { catalog_stale_denied: false },
              { corpus_reinstate_denied: false },
              { l0_denied: false },
            ]
          : [
              { technical_handoffs: 1 },
              { technical_revisions: 1 },
              { persisted_runs: 4 },
              { documents: 4 },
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
