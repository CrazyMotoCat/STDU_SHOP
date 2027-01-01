import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  backendWitness,
  publishM1RealReceipt,
  realCases,
  realMarker,
  verifyM1RealImageReceipt,
  verifyM1RealLog,
  verifyM1RealWorkload,
  verifiedRunnerReceiptPath,
} from '../m1-web-real-receipt.mjs';
const sha = 'a'.repeat(40),
  tree = 'b'.repeat(40),
  run = '00000000-0000-4000-8000-000000000001',
  imageRun = '00000000-0000-4000-8000-000000000002',
  daemon = 'fixture-daemon';
function fixture() {
  const l = {
    task: 'R1-002B',
    run,
    target: { daemon, endpoint: 'unix:///var/run/docker.sock' },
    workload: 'PASS',
    cleanup: 'CONFIRMED',
    portEvidence: 'VERIFIED',
    storage: { cleanup: 'EMPTY_REMOVED' },
    quiescent: true,
    processBoundary: {
      method: 'LINUX_SUBREAPER_ECHILD',
      run,
      quiescent: true,
      rootExit: 0,
      interrupted: false,
      signalsSent: 0,
    },
    volumesCreated: [],
    network: { creation: 'CONFIRMED', cleanup: 'ABSENT', id: '1'.repeat(64) },
    resources: [
      {
        role: 'pg',
        creation: 'CONFIRMED',
        cleanup: 'ABSENT',
        portReleased: true,
        storageVerified: true,
        id: '2'.repeat(64),
        port: 12345,
      },
      {
        role: 'redis',
        creation: 'CONFIRMED',
        cleanup: 'ABSENT',
        portReleased: true,
        storageVerified: true,
        id: '3'.repeat(64),
        port: 12346,
      },
    ],
  };
  const image = {
    run: imageRun,
    daemon,
    image: 'sha256:' + '4'.repeat(64),
    container: '5'.repeat(64),
    cleanup: 'CONFIRMED',
    webPort: 12347,
  };
  const receipt = {
    backend: backendWitness(l),
    image,
    workload: {
      sha,
      tree,
      run,
      profile: 'built-image',
      webPort: image.webPort,
      authority: 'NONE',
      cases: structuredClone(realCases),
    },
  };
  const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
  const log =
    [
      'M1_WEB_HTTPS_PROOF PASS built image and synthetic same-origin staff browser flow',
      ...Object.keys(realCases).map((x) => 'M1_WEB_REAL_CASE ' + x + ' PASS'),
      'M1_WEB_REAL_WORKLOAD_PREPARED ' + run,
      'R1_002B_RESOURCE_REPORT ' + JSON.stringify(l),
      'DOCKER_CLEANUP: CONFIRMED',
      'M1_WEB_IMAGE_CLEANUP_CONFIRMED',
      'M1_WEB_IMAGE_LEDGER ' +
        JSON.stringify({ ...image, state: 'CLEANUP_CONFIRMED', commit: sha }),
      realMarker(receipt, bytes),
    ].join('\n') + '\n';
  return { l, receipt, bytes, log };
}

test('closed separate proof rejects invalid revision, mock/native, missing or extra case, authority and wrong status', () => {
  const { receipt } = fixture();
  assert.equal(verifyM1RealImageReceipt(receipt, sha, tree), receipt);
  for (const mutate of [
    (r) => (r.workload.sha = 'c'.repeat(40)),
    (r) => (r.workload.tree = 'c'.repeat(40)),
    (r) => (r.workload.profile = 'native-standalone'),
    (r) => (r.workload.authority = 'PRODUCTION'),
    (r) => delete r.workload.cases['password-rotation'],
    (r) => (r.workload.cases.extra = {}),
    (r) => (r.workload.cases['password-rotation'].oldSession = 200),
    (r) =>
      (r.workload.cases['temporary-password-gate'].navigationHidden = false),
    (r) => (r.image.cleanup = 'BLOCKED'),
    (r) => (r.image.daemon = 'other-daemon'),
    (r) => (r.workload.webPort = 12348),
    (r) => {
      r.image.webPort = 12345;
      r.workload.webPort = 12345;
    },
    (r) => (r.backend.rootExit = 1),
    (r) => (r.backend.resources.pg.id = r.backend.resources.redis.id),
  ]) {
    const changed = structuredClone(receipt);
    mutate(changed);
    assert.throws(() => verifyM1RealImageReceipt(changed, sha, tree));
  }
  const native = structuredClone(receipt.workload);
  native.profile = 'native-standalone';
  assert.equal(
    verifyM1RealWorkload(native, {
      sha,
      tree,
      run,
      profile: 'native-standalone',
      webPort: native.webPort,
    }),
    native,
  );
});
test('backend witness requires actual exact ID, storage, port, absence and uninterrupted subreaper receipt', () => {
  const { l } = fixture();
  for (const mutate of [
    (x) => (x.cleanup = 'BLOCKED'),
    (x) => (x.portEvidence = 'NOT_VERIFIED'),
    (x) => (x.storage.cleanup = 'RETAINED'),
    (x) => (x.processBoundary.interrupted = true),
    (x) => (x.processBoundary.signalsSent = 1),
    (x) => (x.processBoundary.rootExit = 1),
    (x) => (x.processBoundary.run = imageRun),
    (x) => x.resources.pop(),
    (x) => (x.resources[0].cleanup = 'NOT_VERIFIED'),
    (x) => (x.resources[0].creation = 'CID_RECOVERED'),
    (x) => (x.resources[0].portReleased = false),
    (x) => (x.resources[0].storageVerified = false),
    (x) => (x.network.cleanup = 'UNCONFIRMED'),
    (x) => x.volumesCreated.push('unknown'),
  ]) {
    const changed = structuredClone(l);
    mutate(changed);
    assert.throws(() => backendWitness(changed));
  }
});
test('log verification requires single actual digest marker, separately closed backend/image ledgers, all case markers and original mock proof', () => {
  const { receipt, bytes, log } = fixture();
  assert.deepEqual(verifyM1RealLog(log, bytes, sha, tree), receipt);
  const marker = realMarker(receipt, bytes);
  for (const changed of [
    log.replace(marker, ''),
    log + marker + '\n',
    log.replace(marker, marker.replace(sha, 'c'.repeat(40))),
    log.replace(
      marker,
      marker.replace(/receipt=[0-9a-f]{64}/, 'receipt=' + '0'.repeat(64)),
    ),
    log.replace('M1_WEB_IMAGE_CLEANUP_CONFIRMED\n', ''),
    log.replace('DOCKER_CLEANUP: CONFIRMED\n', ''),
    log.replace('M1_WEB_REAL_CASE password-rotation PASS\n', ''),
    log + 'M1_WEB_REAL_CASE fabricated PASS\n',
    log.replace('M1_WEB_REAL_WORKLOAD_PREPARED ' + run, ''),
    log.replace(
      'M1_WEB_HTTPS_PROOF PASS built image and synthetic same-origin staff browser flow',
      '',
    ),
    log.replace('"portReleased":true', '"portReleased":false'),
    log.replace('"state":"CLEANUP_CONFIRMED"', '"state":"CLEANUP_BLOCKED"'),
  ])
    assert.throws(() => verifyM1RealLog(changed, bytes, sha, tree));
  const tampered = Buffer.concat([bytes, Buffer.from(' ')]);
  assert.throws(() => verifyM1RealLog(log, tampered, sha, tree));
});
test('private receipt publication is exclusive, interruption/announce failure never leave positive artifact', () => {
  const root = mkdtempSync(join(tmpdir(), 'm1-real-receipt-unit-'));
  const folder = join(root, 'm1-web-https-proof-fixed');
  try {
    // Use mkdtemp to reproduce the actual private runner directory naming.
    const dir = mkdtempSync(folder);
    const path = join(dir, 'real-proof.json');
    assert.equal(verifiedRunnerReceiptPath(path, root), path);
    const { receipt } = fixture();
    let calls = 0;
    assert.throws(() =>
      publishM1RealReceipt(
        path,
        receipt,
        () => {
          if (++calls === 2) throw Error('interrupted');
        },
        () => assert.fail('never announce'),
      ),
    );
    assert.deepEqual(readdirSync(dir), []);
    assert.throws(() =>
      publishM1RealReceipt(
        path,
        receipt,
        () => {},
        () => {
          throw Error('announce fail');
        },
      ),
    );
    assert.deepEqual(readdirSync(dir), []);
    writeFileSync(path, 'existing');
    assert.throws(() =>
      publishM1RealReceipt(
        path,
        receipt,
        () => {},
        () => assert.fail('never overwrite'),
      ),
    );
    assert.equal(readFileSync(path, 'utf8'), 'existing');
    const other = mkdtempSync(folder),
      target = join(other, 'real-proof.json');
    let marker;
    publishM1RealReceipt(
      target,
      receipt,
      () => {},
      (x) => (marker = x),
    );
    assert.equal(marker, realMarker(receipt, readFileSync(target)));
    assert.equal(verifiedRunnerReceiptPath(target, root, true), target);
    assert.throws(() =>
      verifiedRunnerReceiptPath(join(root, 'real-proof.json'), root),
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});
