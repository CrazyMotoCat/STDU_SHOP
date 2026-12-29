// Invented structural ledger values only. These tests are not runtime evidence.
// Execute the separate exact private storage negative-control regression in the
// existing pinned Node CI policy glob as well as the actual hosted restore.
import '../m46-restore-storage.node.mjs';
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
const targetRun = 'c'.repeat(32);
const id = (n) => n.toString(16).padStart(64, '0');
const image = (n) => 'sha256:' + id(n);
const roleIds = { api: 51, build: 52, clam: 53, parser: 54, browser: 55 };
const services = {
  'm46-signatures': 'clam',
  'm46-clamd': 'clam',
  'm46-scanner-smoke': 'api',
  'm46-postgres': 70,
  'm46-redis': 71,
  'm46-init': 'build',
  'm46-db-proof': 'build',
  'm46-api': 'api',
  'm46-parser': 'parser',
  'm46-browser': 'browser',
  'm46-verifier': 'api',
  'm46-worker': 'api',
  'm46-readiness': 'api',
};
const nets = [
  'm46-scan',
  'm46-signature-egress',
  'm46-stream',
  'm46-db',
  'm46-cache',
  'm46-parse',
  'm46-web',
];
const targetServices = ['m46-api', 'm46-postgres', 'm46-redis'];
const targetNets = ['m46-cache', 'm46-db', 'm46-stream'];
const restoreChecks = [
  'no_restore_grant',
  'wrong_and_missing_rejected',
  'source_unchanged',
  'no_live_scan_lease',
  'expired_issued_grant_denied',
  'revoked_session_denied',
  'l0_original_denied',
  'exact_current_receipt',
  'roles_acl_equal',
  'm46_schema_and_public_inventory_equal',
  'sequences_equal_before_service',
  'old_db_credentials_denied',
  'pre_restore_active_sessions_revoked',
  'previously_active_cookie_denied',
  'restored_public_creation_denied',
];
function fixture() {
  const containers = Object.fromEntries(
    Object.entries(services).map(([name, role], i) => [
      name,
      {
        id: id(i + 1),
        image_id: image(typeof role === 'number' ? role : roleIds[role]),
      },
    ]),
  );
  return {
    task: 'M4.6',
    context: 'default',
    endpoint: 'unix:///var/run/docker.sock',
    daemon: 'synthetic-daemon',
    creation_intents: [
      { kind: 'build', identity: 'test', at: '2026-07-01T10:00:00Z' },
    ],
    observations: ['synthetic ledger policy only'],
    retained: 'shared fixture images only',
    source_commit: sha,
    run,
    project,
    result: 'PASS_M46_ISOLATED_FINAL',
    cleanup: 'CONFIRMED',
    volumes: [],
    residual: [],
    started: '2026-07-01T10:00:00Z',
    finished: '2026-07-01T10:20:00Z',
    elapsed_seconds: 1200,
    containers,
    networks: Object.fromEntries(nets.map((n, i) => [n, id(i + 20)])),
    images: Object.fromEntries(
      Object.entries(roleIds).map(([name, n]) => [
        project + '-' + name + ':trial',
        image(n),
      ]),
    ),
    public_final: {
      result: 'PASS_REAL_PUBLIC_TO_TECHNICAL_ONLY',
      documents: 2,
      rejected_uploads: 2,
      pdf_processing: 'DENIED',
      pdf_scan_state: 'SCAN_ERROR',
      pdf_failure_code: 'ENCRYPTED_OR_UNSCANNABLE',
      account_created: false,
      eligibleForQuote: false,
    },
    restore: {
      run: targetRun,
      project: 'stdu-m46-restore-' + targetRun,
      result: 'PASS_PAIRED_SYNTHETIC_RESTORE',
      documents: 5,
      table_count: 79,
      row_count: 142,
      cleanup: 'CONFIRMED',
      residual: [],
      volumes: [],
      started: '2026-07-01T10:14:00Z',
      finished: '2026-07-01T10:18:00Z',
      elapsed_seconds: 240,
      creation_intent: {
        services: targetServices,
        networks: targetNets,
      },
      containers: Object.fromEntries(
        targetServices.map((key, i) => [
          key,
          { id: id(i + 90), image_id: containers[key].image_id },
        ]),
      ),
      networks: Object.fromEntries(targetNets.map((n, i) => [n, id(i + 100)])),
      ...Object.fromEntries(restoreChecks.map((k) => [k, true])),
    },
  };
}
function verify(root, candidate = sha) {
  const r = spawnSync(
    'python3',
    ['-B', 'scripts/m46-final-ledger-check.py', root, candidate],
    { encoding: 'utf8' },
  );
  assert.equal(r.error, undefined);
  return r;
}

test('final ledger requires exact public, restore, ownership and cleanup proof', () => {
  const root = mkdtempSync(join(tmpdir(), 'm46-final-ledger-policy-'));
  try {
    const dir = join(root, project + '-owned');
    mkdirSync(dir);
    const file = join(dir, 'ledger.json');
    const save = (v) => writeFileSync(file, JSON.stringify(v));
    const v = fixture();
    save(v);
    const ok = verify(root);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^M46_FINAL_EVIDENCE /);
    assert.equal(verify(root, 'd'.repeat(40)).status, 1);
    const mutate = (f) => {
      const bad = fixture();
      f(bad);
      save(bad);
      assert.equal(verify(root).status, 1, JSON.stringify(bad));
    };
    for (const [k, value] of [
      ['source_commit', 'main'],
      ['task', 'test'],
      ['result', 'PASS'],
      ['cleanup', 'BLOCKED'],
      ['volumes', ['unknown']],
      ['residual', [id(1)]],
      ['containers', {}],
      ['networks', {}],
      ['images', {}],
      ['elapsed_seconds', true],
      ['elapsed_seconds', 1],
      ['endpoint', 'tcp://another-host'],
      ['creation_intents', []],
      ['extra', 'unclosed'],
      ['finished', '2026-07-01T11:10:00Z'],
      ['public_final', {}],
      ['restore', {}],
    ])
      mutate((x) => (x[k] = value));
    for (const [k, value] of [
      ['result', 'PASS'],
      ['documents', true],
      ['rejected_uploads', 1],
      ['pdf_processing', 'CLEAN'],
      ['pdf_scan_state', 'QUARANTINED'],
      ['pdf_failure_code', 'NONE'],
      ['account_created', true],
      ['eligibleForQuote', true],
      ['extra', 'unclosed'],
    ])
      mutate((x) => (x.public_final[k] = value));
    for (const [k, value] of [
      ['result', 'PASS'],
      ['run', run],
      ['project', project],
      ['documents', 4],
      ['documents', 6],
      ['documents', 33],
      ['table_count', 0],
      ['row_count', true],
      ['cleanup', 'BLOCKED'],
      ['residual', [id(90)]],
      ['volumes', ['unknown']],
      ['elapsed_seconds', 0],
      ['elapsed_seconds', 1],
      ['started', '2026-07-01T09:00:00Z'],
      ['creation_intent', {}],
    ])
      mutate((x) => (x.restore[k] = value));
    for (const k of restoreChecks) mutate((x) => delete x.restore[k]);
    mutate((x) => (x.restore.eligibleForQuote = true)); // see closed restore proof
    mutate((x) => (x.containers['m46-api'].image_id = image(52)));
    mutate((x) => (x.restore.containers['m46-api'].image_id = image(53)));
    mutate(
      (x) => (x.restore.containers['m46-api'].id = x.containers['m46-api'].id),
    );
    mutate((x) => (x.restore.networks['m46-db'] = x.networks['m46-db']));
    mutate((x) => (x.restore.networks.foreign = id(1010)));
    mutate(
      (x) => (x.restore.networks['m46-db'] = x.restore.networks['m46-cache']),
    );
    mutate((x) => (x.restore.containers['m46-worker'] = { id: id(300) }));

    writeFileSync(file, JSON.stringify(v).replace('{', '{"task":"M4.6",'));
    assert.equal(verify(root).status, 1, 'duplicate keys');
    writeFileSync(
      file,
      JSON.stringify(v).replace(
        '"elapsed_seconds":1200',
        '"elapsed_seconds":NaN',
      ),
    );
    assert.equal(verify(root).status, 1, 'nonfinite number');
    writeFileSync(
      file,
      JSON.stringify(v).replace(
        '"elapsed_seconds":1200',
        '"elapsed_seconds":1200.0',
      ),
    );
    assert.equal(verify(root).status, 1, 'noninteger syntax');
    writeFileSync(file, ' '.repeat(131073));
    assert.equal(verify(root).status, 1, 'oversized ledger');
    save(v);
    const second = join(root, project + '-second');
    mkdirSync(second);
    writeFileSync(join(second, 'ledger.json'), JSON.stringify(v));
    assert.equal(verify(root).status, 1, 'multiple ledgers');
    rmSync(second, { recursive: true });
    const detached = join(root, 'detached.json');
    writeFileSync(detached, JSON.stringify(v));
    rmSync(file);
    symlinkSync(detached, file);
    assert.equal(verify(root).status, 1, 'symlink ledger');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
