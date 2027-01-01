import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

// Closed witness vocabulary. Each case is emitted only after its actual
// browser/server/database assertion; no fixture/mock result can be promoted.
export const realCases = Object.freeze({
  'same-origin-tls': {
    secureContext: true,
    tls: true,
    crossOriginRequests: 0,
    corsHeaders: 0,
  },
  'login-cookie-redis-challenge': {
    status: 200,
    hostOnly: true,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    challengeActive: true,
    challengeConsumed: true,
    replay: 403,
  },
  'temporary-password-gate': {
    forced: true,
    navigationHidden: true,
    permissionCount: 0,
    protectedRead: 403,
  },
  'origin-session-csrf': {
    missingOrigin: 403,
    nullOrigin: 403,
    mismatchedOrigin: 403,
    wrongSessionCsrf: 403,
    passwordUnchanged: true,
    successAuditUnchanged: true,
  },
  'stale-form-session-switch': {
    deniedBeforeCommand: true,
    commandCount: 0,
    formCleared: true,
    bothPasswordsUnchanged: true,
    successAuditUnchanged: true,
  },
  'password-rotation': {
    status: 200,
    cookieRotated: true,
    oldSession: 401,
    oldCsrf: 403,
    authVersionIncrement: true,
    passwordChanged: true,
    revocationReason: 'PASSWORD_CHANGED',
    auditSuccess: true,
  },
  'role-navigation-server-authority': {
    catalogAllowed: 200,
    otherRoleDenied: 403,
    adminReadDenied: 403,
    narrowLinks: true,
    otherRoleLinks: true,
  },
  'denied-cross-role-revocation': {
    status: 403,
    targetUnchanged: true,
    successAuditUnchanged: true,
  },
  'logout-revocation': {
    status: 200,
    loginVisible: true,
    cookieCleared: true,
    oldSession: 401,
    revocationReason: 'LOGOUT',
    auditSuccess: true,
  },
  'admin-session-revocation': {
    status: 200,
    oldSession: 401,
    staleUiCleared: true,
    authVersionIncrement: true,
    revocationReason: 'ADMIN_REVOKE',
    auditSuccess: true,
  },
  'dependency-failed-closed': {
    dependency: 'Nest Redis client',
    csrfStatus: 503,
    noLoginCommand: true,
    noSession: true,
    navigationHidden: true,
    successAuditUnchanged: true,
    reconnected: true,
    explicitRecoveryMe: 200,
    exactlyOneRecoverySuccess: true,
  },
  'immutable-synthetic-sentinels': {
    postgresUnchanged: true,
    redisUnchanged: true,
    restrictedRuntimeRole: true,
    allMigrationsApplied: true,
  },
});
export const realCaseCount = Object.keys(realCases).length;
const digest = /^[0-9a-f]{64}$/;
const revision = /^[0-9a-f]{40}$/;
const id = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const sha256 = (bytes) =>
  createHash('sha256').update(bytes).digest('hex');
export function verifyM1RealWorkload(
  receipt,
  { sha, tree, run, profile, webPort },
) {
  assert.ok(revision.test(sha) && revision.test(tree) && id.test(run));
  assert.deepEqual(
    Object.keys(receipt).sort(),
    ['authority', 'cases', 'profile', 'run', 'sha', 'tree', 'webPort'].sort(),
  );
  assert.equal(receipt.sha, sha);
  assert.equal(receipt.tree, tree);
  assert.equal(receipt.run, run);
  assert.equal(receipt.profile, profile);
  assert.ok(Number.isInteger(webPort) && webPort > 0 && webPort <= 65535);
  assert.equal(receipt.webPort, webPort);
  assert.ok(['built-image', 'native-standalone'].includes(profile));
  assert.equal(receipt.authority, 'NONE');
  assert.deepEqual(receipt.cases, realCases);
  return receipt;
}
export function backendWitness(ledger) {
  assert.ok(id.test(ledger.run));
  assert.ok(/^[\w:-]{8,160}$/.test(ledger.target?.daemon));
  assert.equal(ledger.target.endpoint, 'unix:///var/run/docker.sock');
  assert.equal(ledger.workload, 'PASS');
  assert.equal(ledger.cleanup, 'CONFIRMED');
  assert.equal(ledger.portEvidence, 'VERIFIED');
  assert.equal(ledger.storage.cleanup, 'EMPTY_REMOVED');
  assert.equal(ledger.quiescent, true);
  assert.equal(ledger.processBoundary?.method, 'LINUX_SUBREAPER_ECHILD');
  assert.equal(ledger.processBoundary.run, ledger.run);
  assert.equal(ledger.processBoundary.quiescent, true);
  assert.equal(ledger.processBoundary.rootExit, 0);
  assert.equal(ledger.processBoundary.interrupted, false);
  assert.equal(ledger.processBoundary.signalsSent, 0);
  assert.deepEqual(ledger.volumesCreated, []);
  assert.equal(ledger.network.creation, 'CONFIRMED');
  assert.equal(ledger.network.cleanup, 'ABSENT');
  assert.ok(digest.test(ledger.network.id));
  assert.equal(ledger.resources.length, 2);
  const resources = {};
  for (const r of ledger.resources) {
    assert.ok(
      ['pg', 'redis'].includes(r.role) && !Object.hasOwn(resources, r.role),
    );
    assert.equal(r.creation, 'CONFIRMED');
    assert.equal(r.cleanup, 'ABSENT');
    assert.equal(r.portReleased, true);
    assert.equal(r.storageVerified, true);
    assert.ok(
      digest.test(r.id) &&
        Number.isInteger(r.port) &&
        r.port > 0 &&
        r.port <= 65535,
    );
    resources[r.role] = { id: r.id, port: r.port };
  }
  assert.notEqual(resources.pg.id, resources.redis.id);
  assert.notEqual(resources.pg.port, resources.redis.port);
  return {
    run: ledger.run,
    daemon: ledger.target.daemon,
    endpoint: ledger.target.endpoint,
    workload: ledger.workload,
    cleanup: ledger.cleanup,
    portEvidence: ledger.portEvidence,
    storage: ledger.storage.cleanup,
    quiescent: ledger.quiescent,
    rootExit: ledger.processBoundary.rootExit,
    network: ledger.network.id,
    resources,
  };
}
function verifyBackend(value) {
  assert.deepEqual(
    Object.keys(value).sort(),
    [
      'cleanup',
      'daemon',
      'endpoint',
      'network',
      'portEvidence',
      'quiescent',
      'resources',
      'rootExit',
      'run',
      'storage',
      'workload',
    ].sort(),
  );
  assert.ok(id.test(value.run));
  assert.ok(/^[\w:-]{8,160}$/.test(value.daemon));
  assert.equal(value.endpoint, 'unix:///var/run/docker.sock');
  assert.equal(value.workload, 'PASS');
  assert.equal(value.cleanup, 'CONFIRMED');
  assert.equal(value.portEvidence, 'VERIFIED');
  assert.equal(value.storage, 'EMPTY_REMOVED');
  assert.equal(value.quiescent, true);
  assert.equal(value.rootExit, 0);
  assert.ok(digest.test(value.network));
  assert.deepEqual(Object.keys(value.resources).sort(), ['pg', 'redis']);
  for (const r of Object.values(value.resources)) {
    assert.deepEqual(Object.keys(r).sort(), ['id', 'port']);
    assert.ok(
      digest.test(r.id) &&
        Number.isInteger(r.port) &&
        r.port > 0 &&
        r.port <= 65535,
    );
  }
  assert.notEqual(value.resources.pg.id, value.resources.redis.id);
  assert.notEqual(value.resources.pg.port, value.resources.redis.port);
}
export function verifyM1RealImageReceipt(receipt, sha, tree) {
  assert.deepEqual(
    Object.keys(receipt).sort(),
    ['backend', 'image', 'workload'].sort(),
  );
  verifyBackend(receipt.backend);
  verifyM1RealWorkload(receipt.workload, {
    sha,
    tree,
    run: receipt.backend.run,
    profile: 'built-image',
    webPort: receipt.image.webPort,
  });
  assert.deepEqual(
    Object.keys(receipt.image).sort(),
    ['cleanup', 'container', 'daemon', 'image', 'run', 'webPort'].sort(),
  );
  assert.equal(receipt.image.cleanup, 'CONFIRMED');
  assert.equal(receipt.image.daemon, receipt.backend.daemon);
  assert.ok(
    Number.isInteger(receipt.image.webPort) &&
      receipt.image.webPort > 0 &&
      receipt.image.webPort <= 65535,
  );
  assert.ok(
    !Object.values(receipt.backend.resources).some(
      (r) => r.port === receipt.image.webPort,
    ),
  );
  assert.ok(
    id.test(receipt.image.run) &&
      digest.test(receipt.image.container) &&
      /^sha256:[0-9a-f]{64}$/.test(receipt.image.image),
  );
  return receipt;
}
export function realMarker(receipt, bytes) {
  return (
    'M1_WEB_HTTPS_REAL_PROOF PASS sha=' +
    receipt.workload.sha +
    ' tree=' +
    receipt.workload.tree +
    ' receipt=' +
    sha256(bytes) +
    ' cases=' +
    realCaseCount +
    ' authority=NONE'
  );
}
// Caller provides an exclusive, verified path in its private runner directory.
// A positive final filename is created only after both ownership cleanups and
// the interrupt guard are checked. Link is exclusive; no overwrite/adoption.
export function publishM1RealReceipt(path, receipt, check, announce) {
  const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
  const temp = join(dirname(path), '.m1-real-' + randomUUID());
  let identity,
    linked = false,
    committed = false,
    pendingRemoved = false;
  const sameFile = (name) => {
    const actual = lstatSync(name, { bigint: true });
    assert.ok(
      actual.isFile() &&
        actual.dev === identity.dev &&
        actual.ino === identity.ino,
      'Receipt ownership changed',
    );
  };
  const removeOwned = (name) => {
    try {
      sameFile(name);
      unlinkSync(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  };
  try {
    check();
    const fd = openSync(temp, 'wx', 0o600);
    try {
      identity = fstatSync(fd, { bigint: true });
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    check();
    sameFile(temp);
    linkSync(temp, path);
    linked = true;
    sameFile(path);
    removeOwned(temp);
    pendingRemoved = true;
    announce(realMarker(receipt, bytes));
    committed = true;
  } finally {
    if (identity)
      try {
        if (linked && !committed) removeOwned(path);
      } finally {
        if (!pendingRemoved) removeOwned(temp);
      }
  }
}
export function verifyM1RealLog(log, bytes, sha, tree) {
  assert.ok(revision.test(sha) && revision.test(tree));
  const receipt = verifyM1RealImageReceipt(
    JSON.parse(bytes.toString('utf8')),
    sha,
    tree,
  );
  const rows = log.split(/\r?\n/);
  const markers = rows.filter((x) => x.startsWith('M1_WEB_HTTPS_REAL_PROOF'));
  assert.deepEqual(markers, [realMarker(receipt, bytes)]);
  assert.equal(
    rows.filter((x) => x.startsWith('M1_WEB_HTTPS_PROOF PASS ')).length,
    1,
  );
  assert.equal(
    rows.filter((x) => x === 'M1_WEB_IMAGE_CLEANUP_CONFIRMED').length,
    1,
  );
  assert.equal(rows.filter((x) => x === 'DOCKER_CLEANUP: CONFIRMED').length, 1);
  const ledgers = rows.filter((x) => x.startsWith('R1_002B_RESOURCE_REPORT '));
  assert.equal(ledgers.length, 1);
  assert.deepEqual(
    receipt.backend,
    backendWitness(
      JSON.parse(ledgers[0].slice('R1_002B_RESOURCE_REPORT '.length)),
    ),
  );
  const images = rows.filter((x) => x.startsWith('M1_WEB_IMAGE_LEDGER '));
  assert.equal(images.length, 1);
  const image = JSON.parse(images[0].slice('M1_WEB_IMAGE_LEDGER '.length));
  assert.equal(image.state, 'CLEANUP_CONFIRMED');
  assert.equal(image.commit, sha);
  assert.deepEqual(receipt.image, {
    run: image.run,
    daemon: image.daemon,
    image: image.image,
    container: image.container,
    webPort: image.webPort,
    cleanup: 'CONFIRMED',
  });
  assert.deepEqual(
    rows.filter((x) => x.startsWith('M1_WEB_REAL_WORKLOAD_PREPARED ')),
    ['M1_WEB_REAL_WORKLOAD_PREPARED ' + receipt.backend.run],
  );
  const caseMarkers = rows.filter((x) => x.startsWith('M1_WEB_REAL_CASE '));
  assert.deepEqual(
    [...caseMarkers].sort(),
    Object.keys(realCases)
      .map((x) => 'M1_WEB_REAL_CASE ' + x + ' PASS')
      .sort(),
  );
  assert.ok(
    rows.indexOf('M1_WEB_IMAGE_CLEANUP_CONFIRMED') < rows.indexOf(markers[0]),
  );
  assert.ok(
    rows.indexOf('DOCKER_CLEANUP: CONFIRMED') < rows.indexOf(markers[0]),
  );
  return receipt;
}
export function verifiedRunnerReceiptPath(path, runnerTemp, created = false) {
  const root = realpathSync(runnerTemp);
  const parent = realpathSync(dirname(path));
  assert.equal(basename(path), 'real-proof.json');
  const rel = relative(root, parent);
  assert.match(rel, /^m1-web-https-proof-[A-Za-z0-9]+$/);
  assert.equal(join(parent, basename(path)), path);
  assert.equal(lstatSync(parent).isDirectory(), true);
  if (created) {
    assert.ok(lstatSync(path).isFile());
    assert.ok(lstatSync(path).size < 64 * 1024);
  } else assert.equal(existsSync(path), false);
  return path;
}
if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const [mode, logFile, receiptPath, sha, tree] = process.argv.slice(2);
  assert.equal(mode, '--verify');
  assert.ok(process.env.RUNNER_TEMP);
  verifiedRunnerReceiptPath(receiptPath, process.env.RUNNER_TEMP, true);
  assert.equal(dirname(logFile), dirname(receiptPath));
  assert.ok(lstatSync(logFile).isFile());
  verifyM1RealLog(
    readFileSync(logFile, 'utf8'),
    readFileSync(receiptPath),
    sha,
    tree,
  );
  console.log('M1_WEB_HTTPS_REAL_RECEIPT_VERIFIED ' + sha);
}
