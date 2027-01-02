import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { LabState } from './types.js';
import { assertRevisionIntegrity } from './domain.js';
import { procurementHistory } from './procurement-commands.js';
import { notificationHistory } from './notification-outbox.js';

const APPLICATION_ID = 1398034764;
const MAX_STATE_BYTES = 8 * 1024 * 1024;
const digest = (data: Uint8Array | string) =>
  createHash('sha256').update(data).digest('hex');

/** Dedicated lab database only. Existing files without our marker are never modified. */
export class QuoteLabStore {
  private readonly db: DatabaseSync;
  private inTransaction = false;

  constructor(path: string, initial: () => LabState) {
    if (path !== ':memory:' && !isAbsolute(path))
      throw new Error('LAB_DB_PATH_MUST_BE_ABSOLUTE');
    let fresh = path === ':memory:';
    if (!fresh) {
      path = resolve(path);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      if (existsSync(path)) {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink())
          throw new Error('LAB_DB_NOT_REGULAR');
      } else {
        const fd = openSync(path, 'wx', 0o600);
        closeSync(fd);
        fresh = true;
      }
    }
    this.db = new DatabaseSync(path);
    try {
      if (fresh) {
        this.db.exec(`PRAGMA application_id = ${APPLICATION_ID};
          PRAGMA user_version = 1;
          BEGIN IMMEDIATE;
          CREATE TABLE quote_lab_state (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
          CREATE TABLE quote_lab_pdf (revision_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, content BLOB NOT NULL);
          COMMIT;`);
        this.db
          .prepare('INSERT INTO quote_lab_state(id,body) VALUES(1,?)')
          .run(JSON.stringify(initial()));
      } else {
        const appId = this.db
          .prepare('PRAGMA application_id')
          .get()?.application_id;
        const version = this.db
          .prepare('PRAGMA user_version')
          .get()?.user_version;
        if (
          appId !== APPLICATION_ID ||
          (version !== 1 && version !== 2 && version !== 3)
        )
          throw new Error('LAB_DB_MARKER_MISMATCH');
        this.read();
      }
      this.db.exec('PRAGMA busy_timeout = 2000; PRAGMA foreign_keys = ON;');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  read(): LabState {
    const row = this.db
      .prepare(
        'SELECT body, (SELECT user_version FROM pragma_user_version) AS marker FROM quote_lab_state WHERE id=1',
      )
      .get();
    if (typeof row?.body !== 'string') throw new Error('LAB_DB_INVALID_STATE');
    const state = JSON.parse(row.body) as LabState;
    if (
      (row.marker !== 1 && row.marker !== 2 && row.marker !== 3) ||
      state.schemaVersion !== row.marker ||
      !Array.isArray(state.revisions) ||
      !Array.isArray(state.accesses)
    )
      throw new Error('LAB_DB_INVALID_STATE');
    if (
      !Array.isArray(state.audit) ||
      !Array.isArray(state.drafts) ||
      !Array.isArray(state.replacements) ||
      !Array.isArray(state.feedback)
    )
      throw new Error('LAB_DB_INVALID_STATE');
    const choices = procurementHistory(state);
    const notifications = notificationHistory(state);
    if (notifications.length && !choices.length)
      throw new Error('LAB_DB_INVALID_STATE');
    const expectedMarker = notifications.length ? 3 : choices.length ? 2 : 1;
    if (row.marker !== expectedMarker) throw new Error('LAB_DB_INVALID_STATE');
    for (const revision of state.revisions)
      assertRevisionIntegrity(state, revision);
    return state;
  }

  change<T>(fn: (state: LabState) => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const state = this.read();
      const before = state.schemaVersion;
      const result = fn(state);
      const choices = procurementHistory(state);
      const notifications = notificationHistory(state);
      if (notifications.length && !choices.length)
        throw new Error('LAB_DB_INVALID_STATE');
      const next = notifications.length ? 3 : choices.length ? 2 : 1;
      if (state.schemaVersion !== before || next < before || next > before + 1)
        throw new Error('LAB_DB_INVALID_STATE');
      if (next !== before) {
        // Both markers are transactional. The header blocks old opens, the JSON
        // envelope blocks a previously open old process on its next read/write.
        // Revision snapshots and PDFs remain bit-identical.
        state.schemaVersion = next;
        this.db.exec(
          next === 3 ? 'PRAGMA user_version = 3' : 'PRAGMA user_version = 2',
        );
      }
      const body = JSON.stringify(state);
      if (Buffer.byteLength(body) > MAX_STATE_BYTES)
        throw new Error('LAB_DB_LIMIT');
      this.db.prepare('UPDATE quote_lab_state SET body=? WHERE id=1').run(body);
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  putPdfOnce(revisionId: string, content: Buffer): void {
    if (
      !this.inTransaction ||
      !content.subarray(0, 5).equals(Buffer.from('%PDF-'))
    )
      throw new Error('LAB_PDF_INVALID');
    this.db
      .prepare(
        'INSERT OR IGNORE INTO quote_lab_pdf(revision_id,sha256,content) VALUES(?,?,?)',
      )
      .run(revisionId, digest(content), content);
  }

  getPdf(revisionId: string): Buffer | null {
    const row = this.db
      .prepare('SELECT sha256, content FROM quote_lab_pdf WHERE revision_id=?')
      .get(revisionId);
    if (!row) return null;
    if (!(row.content instanceof Uint8Array) || typeof row.sha256 !== 'string')
      throw new Error('LAB_PDF_INVALID');
    const content = Buffer.from(row.content);
    if (digest(content) !== row.sha256) throw new Error('LAB_PDF_INTEGRITY');
    return content;
  }

  close(): void {
    this.db.close();
  }
}
