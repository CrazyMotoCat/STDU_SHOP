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
const targetRun = 'c'.repeat(32);
const project = 'stdu-m46-' + run;
const id = (n) => n.toString(16).padStart(64, '0');
const image = (n) => 'sha256:' + id(n);
const tag = (role) => project + '-' + role + ':trial';
const roles = {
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
const sourceNetworks = [
  'm46-db',
  'm46-cache',
  'm46-stream',
  'm46-scan',
  'm46-signature-egress',
  'm46-pdf-parse',
];
const targetServices = ['m46-api', 'm46-postgres', 'm46-redis'];
const targetNetworks = ['m46-cache', 'm46-db', 'm46-stream'];
const sourceProof = {
  authority: 'SEALED_PDF_TECHNICAL_ONLY',
  evidence: 'GENUINE_SEALED_PDF_PAIRED_RESTORE',
  result: 'PASS_REAL_ISOLATED_SEALED_PDF_PAIRED_RESTORE',
  documents: 3,
  decoded_streams: 36,
  extracted_documents: 3,
  extracted_candidates: 72,
  persisted_runs: 4,
  expired_issued_grants: 1,
  persisted_candidates: 72,
  physical_origins: 72,
  technical_revisions: 3,
  technical_events: 8,
  manual_decisions: 36,
  match_plans: 39,
  technical_handoffs: 2,
  overlap_resolved: 32,
  current_receipts: 1,
  current_qualifications: 0,
  no_duplicate_groups: true,
  overlap_approval_blocked: true,
  assignment_stale_denied: true,
  corpus_reinstate_denied: true,
  monitor_stopped: true,
  fresh_pdf_denied: true,
  retained_after_monitor: true,
  source_quiesced: true,
  l0_denied: true,
  eligibleForQuote: false,
};
const targetProof = {
  documents: 3,
  roles: 22,
  memberships: 7,
  db_logins: 8,
  result: 'PASS_PAIRED_SYNTHETIC_PDF_RESTORE',
  wrong_and_missing_rejected: true,
  source_unchanged: true,
  paired_originals_equal: true,
  source_originals_unchanged: true,
  source_target_credentials_distinct: true,
  no_live_scan_lease: true,
  no_restore_grant: true,
  old_grant_denied: true,
  expired_issued_grant_denied: true,
  revoked_session_denied: true,
  previously_active_cookie_denied: true,
  pre_restore_active_sessions_revoked: true,
  old_db_credentials_denied: true,
  roles_acl_equal: true,
  membership_set_false_preserved: true,
  m46_schema_and_public_inventory_equal: true,
  sequences_equal_before_service: true,
  exact_current_receipt: true,
  exact_physical_origins: true,
  stale_handoff_denied: true,
  overlap_warning_preserved: true,
  fresh_pdf_start_denied: true,
  l0_original_denied: true,
  private_9011_9012_denied: true,
  restored_public_creation_denied: true,
  foreign_scope_denied: true,
  role_approval_denied: true,
  old_session_replay_denied: true,
  no_new_grant_approval_receipt: true,
  immutable_history_equal: true,
  corpus_nonrevival_denied: true,
};
function fixture() {
  const images = Object.fromEntries(
    ['build', 'api', 'clam', 'pdf', 'pdf-positive', 'pdf-parser'].map(
      (role, i) => [tag(role), image(50 + i)],
    ),
  );
  const containers = Object.fromEntries(
    Object.entries(roles).map(([name, role], i) => [
      name,
      {
        id: id(i + 1),
        image_id: role === null ? image(70 + i) : images[tag(role)],
      },
    ]),
  );
  const networks = Object.fromEntries(
    sourceNetworks.map((n, i) => [n, id(40 + i)]),
  );
  const started = '2026-12-29T12:00:00Z';
  return {
    task: 'M4.6',
    run,
    project,
    context: 'default',
    endpoint: 'unix:///var/run/docker.sock',
    daemon: 'invented-test-only',
    started,
    finished: '2026-12-29T12:13:00Z',
    elapsed_seconds: 780,
    creation_intents: [
      ...Object.keys(images).map((identity) => ({
        kind: 'build',
        identity,
        at: started,
      })),
      ...['postgres:18.6-bookworm', 'redis:8.10.1-alpine3.23'].map(
        (identity) => ({ kind: 'pull-shared-image', identity, at: started }),
      ),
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
    observations: ['invented structural test only'],
    source_commit: sha,
    mode: 'genuine',
    cleanup: 'CONFIRMED',
    retained: 'shared images only',
    ...sourceProof,
    restore: {
      run: targetRun,
      project: 'stdu-m46-restore-' + targetRun,
      started: '2026-12-29T12:10:00Z',
      finished: '2026-12-29T12:11:00Z',
      elapsed_seconds: 60,
      containers: Object.fromEntries(
        targetServices.map((name, i) => [
          name,
          { id: id(110 + i), image_id: containers[name].image_id },
        ]),
      ),
      networks: Object.fromEntries(
        targetNetworks.map((n, i) => [n, id(120 + i)]),
      ),
      creation_intent: { services: targetServices, networks: targetNetworks },
      volumes: [],
      residual: [],
      cleanup: 'CONFIRMED',
      table_count: 90,
      row_count: 1500,
      ...targetProof,
    },
  };
}
function verify(root, candidate = sha) {
  const result = spawnSync(
    'python3',
    ['-B', 'scripts/m46-pdf-restore-ledger-check.py', root, candidate],
    { encoding: 'utf8' },
  );
  assert.equal(result.error, undefined);
  return result;
}
test('PDF paired restore exact source and target identities, all proof gates and closed fields are mandatory', () => {
  const root = mkdtempSync(join(tmpdir(), 'm46-pdf-restore-policy-'));
  try {
    const dir = join(root, project + '-owned'),
      file = join(dir, 'ledger.json');
    mkdirSync(dir);
    const v = fixture(),
      save = (x) => writeFileSync(file, JSON.stringify(x));
    const reject = (mutate) => {
      const copy = structuredClone(v);
      mutate(copy);
      save(copy);
      assert.equal(verify(root).status, 1);
    };
    save(v);
    const result = verify(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^PDF_RESTORE_EVIDENCE /);
    assert.equal(verify(root, 'd'.repeat(40)).status, 1);
    for (const key of Object.keys(v)) reject((x) => delete x[key]);
    for (const key of Object.keys(v.restore))
      reject((x) => delete x.restore[key]);
    for (const [key, value] of Object.entries(sourceProof))
      reject((x) => {
        x[key] =
          typeof value === 'boolean'
            ? !value
            : typeof value === 'number'
              ? value + 1
              : 'fake';
      });
    for (const [key, value] of Object.entries(targetProof))
      reject((x) => {
        x.restore[key] =
          typeof value === 'boolean'
            ? !value
            : typeof value === 'number'
              ? value + 1
              : 'fake';
      });
    for (const mutate of [
      (x) => {
        x.mode = 'controlled';
      },
      (x) => {
        x.cleanup = 'BLOCKED';
      },
      (x) => {
        x.restore.cleanup = 'BLOCKED';
      },
      (x) => {
        x.volumes = ['external'];
      },
      (x) => {
        x.restore.residual = ['unknown'];
      },
      (x) => {
        x.restore.table_count = 89;
      },
      (x) => {
        x.restore.table_count = 91;
      },
      (x) => {
        x.extra = true;
      },
      (x) => {
        x.restore.extra = true;
      },
      (x) => {
        x.containers['m46-browser'] = { id: id(190), image_id: image(191) };
      },
      (x) => {
        delete x.networks['m46-stream'];
      },
      (x) => {
        x.restore.networks['m46-scan'] = id(198);
      },
      (x) => {
        x.restore.containers['m46-parser'] = {
          id: id(190),
          image_id: image(191),
        };
      },
      (x) => {
        x.restore.containers['m46-api'].id = x.containers['m46-api'].id;
      },
      (x) => {
        x.restore.networks['m46-db'] = x.networks['m46-db'];
      },
      (x) => {
        x.restore.containers['m46-api'].image_id =
          x.containers['m46-parser'].image_id;
      },
      (x) => {
        x.containers['m46-pdf-raw'].image_id =
          x.containers['m46-pdf-verifier'].image_id;
      },
      (x) => {
        x.restore.run = x.run;
      },
      (x) => {
        x.restore.project = x.project;
      },
      (x) => {
        x.restore.creation_intent.services.pop();
      },
      (x) => {
        x.creation_intents.pop();
      },
      (x) => {
        x.creation_intents[0].identity = 'foreign:trial';
      },
      (x) => {
        x.restore.finished = '2026-12-29T12:14:00Z';
      },
      (x) => {
        x.elapsed_seconds = 1;
      },
      (x) => {
        x.restore.elapsed_seconds = 1;
      },
      (x) => {
        x.restore.table_count = 0;
      },
      (x) => {
        x.restore.row_count = 100001;
      },
      (x) => {
        x.observations = [];
      },
      (x) => {
        x.endpoint = 'tcp://foreign';
      },
    ])
      reject(mutate);
    for (const encoded of [
      JSON.stringify(v).replace('{', '{"mode":"genuine",'),
      JSON.stringify(v).replace('"documents":3', '"documents":3.0'),
      JSON.stringify(v).replace('"documents":3', '"documents":NaN'),
      ' '.repeat(131073),
    ]) {
      writeFileSync(file, encoded);
      assert.equal(verify(root).status, 1);
    }
    save(v);
    const extra = join(root, project + '-extra');
    mkdirSync(extra);
    symlinkSync(file, join(extra, 'ledger.json'));
    assert.equal(verify(root).status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
