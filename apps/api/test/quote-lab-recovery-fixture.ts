/**
 * M5-RECOVERY-01 populated, quiescent synthetic witness only.
 * Deliberately test-only: no real backup service, deployment, production restore
 * authority, snapshot of a live DB, or protection against a DB administrator.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { assertRevisionIntegrity } from '../src/quote-lab/domain.js';
import { procurementHistory } from '../src/quote-lab/procurement-commands.js';
import { notificationHistory } from '../src/quote-lab/notification-outbox.js';
import { notificationPayloadDigest } from '../src/quote-lab/notification-receiver.js';
import type { LabState } from '../src/quote-lab/types.js';

type Role = 'SENDER' | 'RECEIVER';
type PairCode = 'INVALID_INPUT' | 'PAIR_MISMATCH' | 'UNSAFE_TARGET';
export class RecoveryPairError extends Error {
  constructor(readonly code: PairCode) {
    super(code);
    this.name = 'RecoveryPairError';
  }
}
function check(v: unknown, code: PairCode = 'PAIR_MISMATCH'): asserts v {
  if (!v) throw new RecoveryPairError(code);
}
function guard<T>(code: PairCode, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof RecoveryPairError) throw e;
    throw new RecoveryPairError(code);
  }
}
type FileSeal = {
  role: Role;
  bytes: number;
  sha256: string;
  applicationId: number;
  schemaVersion: number;
};
export type RecoveryPairSeal = {
  kind: 'QUOTE_LAB_RECOVERY_PAIR_V1';
  files: [FileSeal, FileSeal];
  coverage: { events: number; receipts: number; delivered: number };
};
const SENDER_ID = 1398034764,
  RECEIVER_ID = 0x53544e52;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_EVENTS = 4096,
  MAX_RECEIPTS = 16384;
const hash = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');
const digest = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 64 && /^[0-9a-f]{64}$/.test(v);
function pathForm(path: unknown, code: PairCode): asserts path is string {
  check(
    typeof path === 'string' &&
      path.length > 0 &&
      path.length <= 4096 &&
      !path.includes('\u0000') &&
      isAbsolute(path) &&
      resolve(path) === path,
    code,
  );
}
function missing(path: string) {
  try {
    lstatSync(path);
    return false;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw e;
  }
}
function noSidecars(path: string, code: PairCode) {
  for (const suffix of ['-wal', '-shm', '-journal'])
    check(missing(path + suffix), code);
}
function safeParent(path: string, code: PairCode) {
  const parent = dirname(path);
  check(
    realpathSync(parent) === parent && lstatSync(parent).isDirectory(),
    code,
  );
}
type FileIdentity = {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
};
function snapshotIdentity(path: string): FileIdentity {
  const stat = lstatSync(path, { bigint: true });
  check(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.nlink === 1n &&
      stat.size > 0n &&
      stat.size <= BigInt(MAX_FILE_BYTES) &&
      realpathSync(path) === path,
  );
  return {
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeNs: stat.mtimeNs,
    ctimeNs: stat.ctimeNs,
  };
}
function bytesAt(path: string, identity: FileIdentity) {
  // Pin a regular no-follow file handle and verify path identity; no writes.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd, { bigint: true });
    check(
      st.isFile() &&
        st.nlink === 1n &&
        isDeepStrictEqual(
          {
            dev: st.dev,
            ino: st.ino,
            size: st.size,
            mtimeNs: st.mtimeNs,
            ctimeNs: st.ctimeNs,
          },
          identity,
        ),
    );
    const b = Buffer.alloc(Number(identity.size));
    let offset = 0;
    while (offset < b.length) {
      const n = readSync(fd, b, offset, b.length - offset, offset);
      check(n > 0);
      offset += n;
    }
    check(
      BigInt(b.byteLength) === identity.size &&
        isDeepStrictEqual(snapshotIdentity(path), identity),
    );
    return b;
  } finally {
    closeSync(fd);
  }
}
function beforeRead(path: string) {
  safeParent(path, 'PAIR_MISMATCH');
  noSidecars(path, 'PAIR_MISMATCH');
  return snapshotIdentity(path);
}
function finishRead(path: string, identity: FileIdentity, bytes: Buffer) {
  noSidecars(path, 'PAIR_MISMATCH');
  check(
    isDeepStrictEqual(snapshotIdentity(path), identity) &&
      bytesAt(path, identity).equals(bytes),
  );
}
const SCHEMAS: Record<Role, Record<string, string>> = {
  SENDER: {
    quote_lab_state:
      'CREATE TABLE quote_lab_state (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)',
    quote_lab_pdf:
      'CREATE TABLE quote_lab_pdf (revision_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, content BLOB NOT NULL)',
  },
  RECEIVER: {
    notification_receipts: `CREATE TABLE notification_receipts (
  event_id TEXT PRIMARY KEY NOT NULL CHECK(length(event_id)=64 AND event_id NOT GLOB '*[^0-9a-f]*'),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*')
) STRICT`,
  },
};
function assertClosedHeader(role: Role, bytes: Buffer) {
  // A closed WAL database may currently have no -wal/-shm files. Never even
  // open it read-only: SQLite could otherwise create such companion files.
  // Validate both header versions and role markers directly from sealed bytes.
  check(
    bytes.length >= 100 &&
      bytes.subarray(0, 16).equals(Buffer.from('SQLite format 3\0')) &&
      bytes[18] === 1 &&
      bytes[19] === 1 &&
      bytes.readUInt32BE(60) === (role === 'SENDER' ? 3 : 1) &&
      bytes.readUInt32BE(68) === (role === 'SENDER' ? SENDER_ID : RECEIVER_ID),
  );
}
function inspectDb<T>(role: Role, path: string, read: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;',
    );
    check(db.prepare('PRAGMA journal_mode').get()?.journal_mode === 'delete');
    const applicationId = role === 'SENDER' ? SENDER_ID : RECEIVER_ID;
    const schemaVersion = role === 'SENDER' ? 3 : 1;
    check(
      db.prepare('PRAGMA application_id').get()?.application_id ===
        applicationId &&
        db.prepare('PRAGMA user_version').get()?.user_version === schemaVersion,
    );
    // The underscore in LIKE 'sqlite_%' is a wildcard, not an escaped
    // underscore. Inspect every object and allow only the known table DDL
    // and SQLite's one implicit TEXT PRIMARY KEY index in each lab file.
    const schema = db
      .prepare('SELECT name,type,tbl_name,sql FROM sqlite_schema')
      .all();
    const expected = SCHEMAS[role];
    const indexedTable =
      role === 'SENDER' ? 'quote_lab_pdf' : 'notification_receipts';
    const implicitIndex = 'sqlite_autoindex_' + indexedTable + '_1';
    check(
      schema.length === Object.keys(expected).length + 1 &&
        new Set(schema.map((row) => row.name)).size === schema.length &&
        schema.every(
          (row) =>
            typeof row.name === 'string' &&
            (row.name === implicitIndex
              ? row.type === 'index' &&
                row.tbl_name === indexedTable &&
                row.sql === null
              : row.type === 'table' &&
                row.tbl_name === row.name &&
                Object.hasOwn(expected, row.name) &&
                expected[row.name] === row.sql),
        ),
    );
    const integrity = db.prepare('PRAGMA integrity_check').all();
    check(integrity.length === 1 && integrity[0]?.integrity_check === 'ok');
    return { value: read(db), applicationId, schemaVersion };
  } finally {
    db.close();
  }
}

function inspectSender(db: DatabaseSync) {
  const rows = db.prepare('SELECT id,body FROM quote_lab_state').all();
  check(
    rows.length === 1 &&
      rows[0]?.id === 1 &&
      typeof rows[0].body === 'string' &&
      Buffer.byteLength(rows[0].body) <= MAX_BODY_BYTES,
  );
  const state = JSON.parse(rows[0].body) as LabState;
  check(
    state &&
      typeof state === 'object' &&
      state.schemaVersion === 3 &&
      [
        state.drafts,
        state.revisions,
        state.accesses,
        state.replacements,
        state.feedback,
        state.audit,
      ].every(Array.isArray),
  );
  check(procurementHistory(state).length > 0);
  for (const revision of state.revisions)
    assertRevisionIntegrity(state, revision);
  const events = notificationHistory(state);
  check(events.length > 0 && events.length <= MAX_EVENTS);
  // One immutable PDF per issued access, including legacy, revoked and expired
  // grants. No PDF from an uncommitted issuance is accepted into this witness.
  const revisions = new Set(state.revisions.map((r) => r.id));
  const accesses = new Set(state.accesses.map((a) => a.revisionId));
  check(
    revisions.size === state.revisions.length &&
      accesses.size === state.accesses.length &&
      [...accesses].every((id) => revisions.has(id)),
  );
  const pdfs = db
    .prepare('SELECT revision_id,sha256,content FROM quote_lab_pdf')
    .all();
  check(pdfs.length === accesses.size);
  for (const p of pdfs) {
    check(
      typeof p.revision_id === 'string' &&
        accesses.delete(p.revision_id) &&
        digest(p.sha256) &&
        p.content instanceof Uint8Array &&
        Buffer.from(p.content.subarray(0, 5)).equals(Buffer.from('%PDF-')) &&
        hash(p.content) === p.sha256,
    );
  }
  check(accesses.size === 0);
  return events;
}
function inspectReceiver(db: DatabaseSync) {
  const count = db
    .prepare('SELECT COUNT(*) AS n FROM notification_receipts')
    .get()?.n;
  // Empty receivers have no lineage anchor and are outside the populated witness.
  check(typeof count === 'number' && count > 0 && count <= MAX_RECEIPTS);
  const rows = db
    .prepare('SELECT event_id,payload_digest FROM notification_receipts')
    .all();
  const receipts = new Map<string, string>();
  for (const r of rows) {
    check(
      digest(r.event_id) &&
        digest(r.payload_digest) &&
        !receipts.has(r.event_id),
    );
    receipts.set(r.event_id, r.payload_digest);
  }
  check(receipts.size === count);
  return receipts;
}

function readPair(senderPath: string, receiverPath: string) {
  pathForm(senderPath, 'INVALID_INPUT');
  pathForm(receiverPath, 'INVALID_INPUT');
  return guard('PAIR_MISMATCH', () => {
    check(senderPath !== receiverPath);
    // Both files must be quiescent before touching SQLite. This is not a
    // concurrent snapshot protocol; callers own and have stopped both runtimes.
    const si = beforeRead(senderPath),
      ri = beforeRead(receiverPath);
    check(si.dev !== ri.dev || si.ino !== ri.ino);
    const senderBytes = bytesAt(senderPath, si),
      receiverBytes = bytesAt(receiverPath, ri);
    assertClosedHeader('SENDER', senderBytes);
    assertClosedHeader('RECEIVER', receiverBytes);
    const sender = inspectDb('SENDER', senderPath, inspectSender);
    const receiver = inspectDb('RECEIVER', receiverPath, inspectReceiver);
    const events = sender.value,
      receipts = receiver.value;
    const byId = new Map(events.map((row) => [row.event.eventId, row]));
    check(byId.size === events.length);
    let delivered = 0;
    for (const row of events) {
      if (row.attempts.at(-1)?.outcome === 'ACCEPTED') {
        check(
          receipts.get(row.event.eventId) ===
            notificationPayloadDigest(row.event),
        );
        delivered++;
      }
    }
    // A real matching delivered receipt is required to anchor this exact pair.
    // Unknown or lease-expired effects are allowed only with an actual attempt;
    // zero attempts or strictly effect-free explicit outage cannot have receipts.
    check(delivered > 0);
    for (const [eventId, payloadDigest] of receipts) {
      const row = byId.get(eventId);
      check(
        row &&
          payloadDigest === notificationPayloadDigest(row.event) &&
          row.attempts.some((a) =>
            ['ACCEPTED', 'ACK_UNKNOWN', 'IN_FLIGHT', 'LEASE_EXPIRED'].includes(
              a.outcome,
            ),
          ),
      );
    }
    finishRead(senderPath, si, senderBytes);
    finishRead(receiverPath, ri, receiverBytes);
    const seal: RecoveryPairSeal = {
      kind: 'QUOTE_LAB_RECOVERY_PAIR_V1',
      files: [
        {
          role: 'SENDER',
          bytes: senderBytes.byteLength,
          sha256: hash(senderBytes),
          applicationId: sender.applicationId,
          schemaVersion: sender.schemaVersion,
        },
        {
          role: 'RECEIVER',
          bytes: receiverBytes.byteLength,
          sha256: hash(receiverBytes),
          applicationId: receiver.applicationId,
          schemaVersion: receiver.schemaVersion,
        },
      ],
      coverage: { events: events.length, receipts: receipts.size, delivered },
    };
    return { seal, senderBytes, receiverBytes };
  });
}
export function sealRecoveryPair(
  senderPath: string,
  receiverPath: string,
): RecoveryPairSeal {
  return readPair(senderPath, receiverPath).seal;
}

function preflightTargets(
  sources: readonly string[],
  targets: readonly string[],
) {
  guard('UNSAFE_TARGET', () => {
    check(new Set([...sources, ...targets]).size === 4, 'UNSAFE_TARGET');
    for (const path of targets) {
      pathForm(path, 'UNSAFE_TARGET');
      safeParent(path, 'UNSAFE_TARGET');
      check(missing(path), 'UNSAFE_TARGET');
      noSidecars(path, 'UNSAFE_TARGET');
      // Paths cannot be members of each other's SQLite sidecar namespace.
      for (const other of [...sources, ...targets]) {
        if (other === path) continue;
        for (const suffix of ['-wal', '-shm', '-journal'])
          check(
            path !== other + suffix && other !== path + suffix,
            'UNSAFE_TARGET',
          );
      }
    }
  });
}
function appendFresh(path: string, bytes: Buffer) {
  // Exclusive file creation; never copy from a now-changing source nor replace
  // an existing path. On an unexpected I/O/race failure, leave any own partial
  // fixture in its test-owned directory for diagnostics; never remove a file.
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function restoreRecoveryPair(
  seal: RecoveryPairSeal,
  sourceSenderPath: string,
  sourceReceiverPath: string,
  targetSenderPath: string,
  targetReceiverPath: string,
): void {
  const sources = [sourceSenderPath, sourceReceiverPath],
    targets = [targetSenderPath, targetReceiverPath];
  // Verify ALL source bytes, both roles, semantics and trusted canonical manifest
  // before performing ANY target creation. A self-declared new digest isn't a
  // license to admit a mismatched receipt or corrupt PDF.
  const verified = readPair(sourceSenderPath, sourceReceiverPath);
  check(isDeepStrictEqual(seal, verified.seal));
  preflightTargets(sources, targets);
  guard('UNSAFE_TARGET', () => {
    appendFresh(targetSenderPath, verified.senderBytes);
    appendFresh(targetReceiverPath, verified.receiverBytes);
    // This is a byte-for-byte fixture restoration, not a database write/migration.
    check(
      readFileSync(targetSenderPath).equals(verified.senderBytes) &&
        readFileSync(targetReceiverPath).equals(verified.receiverBytes),
      'UNSAFE_TARGET',
    );
  });
}
