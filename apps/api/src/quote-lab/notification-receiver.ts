/** M5-17: opt-in local fictional receiver, not an external notification adapter. */
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type LabNotificationChannel = 'TEST_EMAIL' | 'TEST_TELEGRAM';
export type LabNotificationEvent = {
  eventId: string;
  kind: 'QUOTE_REVISION_ISSUED';
  revisionId: string;
  issuedAt: string;
  channel: LabNotificationChannel;
};
export type LabNotificationAcknowledgment = {
  eventId: string;
  payloadDigest: string;
};
export type LabNotificationReceiverMode =
  'UNAVAILABLE' | 'ACK_LOSS_AFTER_COMMIT' | 'OK';
type ReceiverErrorCode =
  | Exclude<LabNotificationReceiverMode, 'OK'>
  | 'ACK_UNKNOWN'
  | 'CONFLICT'
  | 'INVALID_INPUT';
export class LabNotificationReceiverError extends Error {
  readonly code: ReceiverErrorCode;
  constructor(code: ReceiverErrorCode) {
    super(code);
    this.name = 'LabNotificationReceiverError';
    this.code = code;
  }
}
function check(v: unknown, code: ReceiverErrorCode): asserts v {
  if (!v) throw new LabNotificationReceiverError(code);
}

const APP_ID = 0x53544e52;
const MAX_RECEIPTS = 16_384;
const TABLE_SQL = `CREATE TABLE notification_receipts (
  event_id TEXT PRIMARY KEY NOT NULL CHECK(length(event_id)=64 AND event_id NOT GLOB '*[^0-9a-f]*'),
  payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*')
) STRICT`;
const EVENT_KEYS = [
  'eventId',
  'kind',
  'revisionId',
  'issuedAt',
  'channel',
] as const;
const hash = (tuple: readonly string[]) =>
  createHash('sha256').update(JSON.stringify(tuple), 'utf8').digest('hex');
function revision(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
  );
}
function channel(value: unknown): value is LabNotificationChannel {
  return value === 'TEST_EMAIL' || value === 'TEST_TELEGRAM';
}
function time(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length !== 24 ||
    value.startsWith('0000-') ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  )
    return false;
  const n = Date.parse(value);
  return Number.isFinite(n) && new Date(n).toISOString() === value;
}
function validMode(mode: unknown): mode is LabNotificationReceiverMode {
  return (
    mode === 'UNAVAILABLE' || mode === 'ACK_LOSS_AFTER_COMMIT' || mode === 'OK'
  );
}

export function notificationEventId(
  revisionId: string,
  c: LabNotificationChannel,
): string {
  check(revision(revisionId) && channel(c), 'INVALID_INPUT');
  return hash(['quote-lab-notification-v1', revisionId, c]);
}

/** Closed own-data projection; no getters, extensions, addresses or arbitrary text. */
export function validateNotificationEvent(
  input: unknown,
): LabNotificationEvent {
  check(
    input && typeof input === 'object' && !Array.isArray(input),
    'INVALID_INPUT',
  );
  const proto = Object.getPrototypeOf(input);
  check(proto === Object.prototype || proto === null, 'INVALID_INPUT');
  check(Reflect.ownKeys(input).length === EVENT_KEYS.length, 'INVALID_INPUT');
  const vals = EVENT_KEYS.map((key) => {
    const d = Object.getOwnPropertyDescriptor(input, key);
    check(
      d?.enumerable && Object.hasOwn(d, 'value') && typeof d.value === 'string',
      'INVALID_INPUT',
    );
    return d.value as string;
  });
  const [eventId, kind, revisionId, issuedAt, c] = vals;
  check(
    kind === 'QUOTE_REVISION_ISSUED' &&
      revision(revisionId) &&
      channel(c) &&
      time(issuedAt) &&
      eventId === notificationEventId(revisionId, c),
    'INVALID_INPUT',
  );
  return { eventId, kind, revisionId, issuedAt, channel: c };
}

export function notificationPayloadDigest(event: LabNotificationEvent): string {
  const validated = validateNotificationEvent(event);
  return hash([
    validated.eventId,
    validated.kind,
    validated.revisionId,
    validated.issuedAt,
    validated.channel,
  ]);
}

function assertSchema(db: DatabaseSync) {
  check(
    db.prepare('PRAGMA application_id').get()?.application_id === APP_ID &&
      db.prepare('PRAGMA user_version').get()?.user_version === 1,
    'CONFLICT',
  );
  const schema = db
    .prepare('SELECT name,type,tbl_name,sql FROM sqlite_schema ORDER BY name')
    .all();
  check(
    schema.length === 2 &&
      schema[0]?.name === 'notification_receipts' &&
      schema[0]?.type === 'table' &&
      schema[0]?.tbl_name === 'notification_receipts' &&
      schema[0]?.sql === TABLE_SQL &&
      schema[1]?.name === 'sqlite_autoindex_notification_receipts_1' &&
      schema[1]?.type === 'index' &&
      schema[1]?.tbl_name === 'notification_receipts' &&
      schema[1]?.sql === null,
    'CONFLICT',
  );
}

// None of the companion paths may already exist, including dangling links.
function assertNoSidecars(path: string) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      lstatSync(path + suffix);
      throw new LabNotificationReceiverError('CONFLICT');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new LabNotificationReceiverError('CONFLICT');
    }
  }
}

function assertClosedHeader(path: string) {
  // A closed WAL database can have no companion files until a read-only
  // SQLite connection creates them. Reject it (and other roles/markers)
  // using only a bounded, no-follow regular-file read before any SQL opens.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd, { bigint: true });
    const named = lstatSync(path, { bigint: true });
    check(
      stat.isFile() &&
        stat.nlink === 1n &&
        named.isFile() &&
        named.nlink === 1n &&
        stat.dev === named.dev &&
        stat.ino === named.ino &&
        stat.size >= 100n,
      'CONFLICT',
    );
    const header = Buffer.alloc(100);
    let offset = 0;
    while (offset < header.length) {
      const n = readSync(fd, header, offset, header.length - offset, offset);
      check(n > 0, 'CONFLICT');
      offset += n;
    }
    check(
      header.subarray(0, 16).equals(Buffer.from('SQLite format 3\0')) &&
        header[18] === 1 &&
        header[19] === 1 &&
        header.readUInt32BE(60) === 1 &&
        header.readUInt32BE(68) === APP_ID,
      'CONFLICT',
    );
  } finally {
    closeSync(fd);
  }
}

/**
 * The transaction is the simulated external effect. An acknowledgment is returned
 * only after it commits. The receiver DB contains two digests/receipt identifiers,
 * never the document, a price, contact information, a link or a credential.
 *
 * Path and failure mode are explicitly supplied by the isolated test owner. An
 * existing file must be a closed rollback-format database in this exact schema;
 * never truncate, migrate, or adopt someone else's DB. All writes are append-only.
 * Existing connections can contend transactionally; a newly opened handle will
 * fail closed if a live or abandoned journal is already visible at admission.
 */
export class LabNotificationReceiver {
  private readonly db: DatabaseSync;
  private mode: LabNotificationReceiverMode;
  private closed = false;

  constructor(storagePath: string, mode: LabNotificationReceiverMode = 'OK') {
    check(
      validMode(mode) &&
        typeof storagePath === 'string' &&
        isAbsolute(storagePath),
      'INVALID_INPUT',
    );
    const path = resolve(storagePath);
    assertNoSidecars(path);
    // Exclusive create only. Existing files are read-only validated before opening
    // them as writers, even when they are empty or belong to another lab.
    let fresh = false;
    try {
      if (!existsSync(path)) {
        const fd = openSync(path, 'wx', 0o600);
        closeSync(fd);
        fresh = true;
      }
    } catch (error) {
      // Another initializer may have claimed this file; never treat it as ours
      // unless its committed marker and exact schema are present.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        throw new LabNotificationReceiverError('CONFLICT');
    }
    const stat = lstatSync(path);
    check(
      stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1,
      'CONFLICT',
    );
    if (!fresh) {
      let reader: DatabaseSync | undefined;
      try {
        assertClosedHeader(path);
        assertNoSidecars(path);
        reader = new DatabaseSync(path, { readOnly: true });
        reader.exec('PRAGMA busy_timeout=2000; PRAGMA trusted_schema=OFF;');
        assertSchema(reader);
      } catch {
        throw new LabNotificationReceiverError('CONFLICT');
      } finally {
        reader?.close();
      }
    }

    this.db = new DatabaseSync(path);
    this.mode = mode;
    try {
      // Default SQLite rollback journal and FULL durability. No WAL/schema
      // conversion on an existing DB; bounded lock waits across real processes.
      this.db.exec(
        'PRAGMA busy_timeout=2000; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;',
      );
      if (fresh) {
        this.db.exec(`BEGIN IMMEDIATE;
          PRAGMA application_id = ${APP_ID};
          PRAGMA user_version = 1;
          ${TABLE_SQL};
          COMMIT;`);
      }
      assertSchema(this.db);
    } catch (error) {
      this.db.close();
      throw error instanceof LabNotificationReceiverError
        ? error
        : new LabNotificationReceiverError('CONFLICT');
    }
  }

  setMode(mode: LabNotificationReceiverMode): void {
    check(validMode(mode), 'INVALID_INPUT');
    check(!this.closed, 'UNAVAILABLE');
    this.mode = mode;
  }

  receive(input: unknown): LabNotificationAcknowledgment {
    const event = validateNotificationEvent(input);
    const payloadDigest = notificationPayloadDigest(event);
    check(!this.closed && this.mode !== 'UNAVAILABLE', 'UNAVAILABLE');
    let begun = false;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      begun = true;
      assertSchema(this.db);
      const old = this.db
        .prepare(
          'SELECT payload_digest FROM notification_receipts WHERE event_id=?',
        )
        .get(event.eventId);
      if (old) {
        check(old.payload_digest === payloadDigest, 'CONFLICT');
      } else {
        check(this.count() < MAX_RECEIPTS, 'UNAVAILABLE');
        // BEGIN IMMEDIATE serializes the check/append even across independent
        // connections/processes; the PRIMARY KEY is the final dedupe authority.
        this.db
          .prepare(
            'INSERT INTO notification_receipts(event_id,payload_digest) VALUES(?,?)',
          )
          .run(event.eventId, payloadDigest);
      }
      this.db.exec('COMMIT');
      begun = false;
    } catch (error) {
      if (begun) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          /* No acknowledgment without commit. */
        }
      }
      throw error instanceof LabNotificationReceiverError
        ? error
        : // A storage error can leave the commit outcome uncertain. Only explicit
          // pre-send faults are reported as known unavailability.
          new LabNotificationReceiverError('ACK_UNKNOWN');
    }
    // Simulates losing the response after the effect survives a receiver restart.
    if (this.mode === 'ACK_LOSS_AFTER_COMMIT')
      throw new LabNotificationReceiverError('ACK_LOSS_AFTER_COMMIT');
    return { eventId: event.eventId, payloadDigest };
  }

  count(): number {
    check(!this.closed, 'UNAVAILABLE');
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM notification_receipts')
      .get();
    check(
      typeof row?.n === 'number' && Number.isSafeInteger(row.n) && row.n >= 0,
      'CONFLICT',
    );
    return row.n;
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }
}
