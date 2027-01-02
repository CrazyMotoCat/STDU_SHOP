import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { approveTechnical, createEmptyState } from '../src/quote-lab/domain.js';
import { createLabFixture } from '../src/quote-lab/fixture.js';
import {
  approveSelectedDraft,
  issueSelectedAccess,
  recordProcurementSelection,
  saveSelectedDraft,
} from '../src/quote-lab/procurement-commands.js';
import {
  claimNotification,
  completeNotification,
  enqueueIssuedNotifications,
  notificationHistory,
} from '../src/quote-lab/notification-outbox.js';
import {
  LabNotificationReceiver,
  notificationPayloadDigest,
} from '../src/quote-lab/notification-receiver.js';
import { QuoteLabStore } from '../src/quote-lab/store.js';
import type { LabActor, LabDraftInput } from '../src/quote-lab/types.js';
import {
  RecoveryPairError,
  restoreRecoveryPair,
  sealRecoveryPair,
  type RecoveryPairSeal,
} from './quote-lab-recovery-fixture.js';

const manager: LabActor = { id: 'recovery-unit-manager', role: 'MANAGER' };
const engineer: LabActor = { id: 'recovery-unit-engineer', role: 'ENGINEER' };
const at = '2028-07-03T12:00:00.000Z';
const plus = (n: number) => new Date(Date.parse(at) + n).toISOString();
const input: LabDraftInput = {
  sellerId: 'seller-a',
  expiresAt: '2029-01-01T00:00:00.000Z',
  presentation: 'LINE',
  detailSectionIds: [],
  parts: [{ id: 'package', sectionIds: ['equipment', 'services', 'delivery'] }],
  terms: 'SYNTHETIC UNIT ONLY',
  predecessorRevisionId: null,
};
const sha = (b: Uint8Array | string) =>
  createHash('sha256').update(b).digest('hex');
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stdu-m5-recovery-unit-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function paths(name: string) {
  const d = join(root, name);
  mkdirSync(d);
  return [join(d, 'sender.sqlite'), join(d, 'receiver.sqlite')] as const;
}
type SeedMode =
  | 'PAIRED'
  | 'PENDING_WITH_RECEIPT'
  | 'UNAVAILABLE_WITH_RECEIPT'
  | 'PENDING'
  | 'MISSING_DELIVERED'
  | 'ORPHAN_WITH_RECEIPT';
function seed(pair: readonly [string, string], mode: SeedMode = 'PAIRED') {
  const fixture = createLabFixture();
  const sender = new QuoteLabStore(pair[0], createEmptyState);
  const receiver = new LabNotificationReceiver(pair[1]);
  try {
    sender.change((s) => {
      approveTechnical(s, fixture, engineer, at);
      recordProcurementSelection(
        s,
        fixture,
        'seller-a',
        0,
        {
          offerRevisionId: 'lab-offer-a-50-r1',
          reason: 'Synthetic recovery fixture.',
        },
        manager,
        at,
      );
    });
    sender.change((s) => {
      const basis = s.procurementSelections![0]!;
      const draft = saveSelectedDraft(s, fixture, input, basis.id, manager, at);
      const rev = approveSelectedDraft(s, fixture, draft.id, 1, manager, at);
      const access = issueSelectedAccess(
        s,
        rev.id,
        sha('synthetic ' + rev.id),
        ['package'],
        manager,
        at,
      );
      // The helper-unit witness only exercises PDF identity and signature; the
      // independent actual HTTP recovery suite uses a genuine rendered PDF.
      sender.putPdfOnce(
        rev.id,
        Buffer.from('%PDF-1.7\nSynthetic unit bytes\n%%EOF\n'),
      );
      enqueueIssuedNotifications(s, access, manager);
    });
    const [email, telegram] = notificationHistory(sender.read()).map(
      (r) => r.event,
    );
    if (!email || !telegram) throw Error('unit fixture missing events');
    sender.change((s) => claimNotification(s, email.eventId, manager, plus(1)));
    // A forged sender ack with no actual effect is invalid as a recovery pair.
    const ack =
      mode === 'MISSING_DELIVERED'
        ? {
            eventId: email.eventId,
            payloadDigest: notificationPayloadDigest(email),
          }
        : receiver.receive(email);
    sender.change((s) =>
      completeNotification(s, email.eventId, 1, manager, plus(2), {
        outcome: 'ACCEPTED',
        ack,
      }),
    );
    if (mode === 'PENDING_WITH_RECEIPT') receiver.receive(telegram);
    else if (mode === 'UNAVAILABLE_WITH_RECEIPT') {
      sender.change((s) =>
        claimNotification(s, telegram.eventId, manager, plus(3)),
      );
      sender.change((s) =>
        completeNotification(s, telegram.eventId, 1, manager, plus(4), {
          outcome: 'UNAVAILABLE',
        }),
      );
      receiver.receive(telegram);
    } else if (mode !== 'PENDING') {
      sender.change((s) =>
        claimNotification(s, telegram.eventId, manager, plus(3)),
      );
      receiver.setMode('ACK_LOSS_AFTER_COMMIT');
      expect(() => receiver.receive(telegram)).toThrow('ACK_LOSS_AFTER_COMMIT');
      if (mode !== 'ORPHAN_WITH_RECEIPT')
        sender.change((s) =>
          completeNotification(s, telegram.eventId, 1, manager, plus(4), {
            outcome: 'ACK_UNKNOWN',
          }),
        );
    }
    return { email, telegram };
  } finally {
    receiver.close();
    sender.close();
  }
}
function denied(code: RecoveryPairError['code'], fn: () => unknown) {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(RecoveryPairError);
  expect(error).toMatchObject({
    name: 'RecoveryPairError',
    message: code,
    code,
  });
}
function untouched(target: readonly [string, string]) {
  expect(target.map((p) => existsSync(p))).toEqual([false, false]);
}
function writeDb(path: string, command: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec(command);
  } finally {
    db.close();
  }
}

describe('M5-RECOVERY-01 test-only populated pair preflight', () => {
  it('pins two role identities, exact bytes and semantic coverage; restore does not change originals', () => {
    const source = paths('source'),
      target = paths('restored');
    seed(source);
    const before = source.map((p) => readFileSync(p));
    const seal = sealRecoveryPair(...source);
    expect(seal).toEqual({
      kind: 'QUOTE_LAB_RECOVERY_PAIR_V1',
      files: [
        {
          role: 'SENDER',
          applicationId: 1398034764,
          schemaVersion: 3,
          bytes: before[0]!.byteLength,
          sha256: sha(before[0]!),
        },
        {
          role: 'RECEIVER',
          applicationId: 0x53544e52,
          schemaVersion: 1,
          bytes: before[1]!.byteLength,
          sha256: sha(before[1]!),
        },
      ],
      coverage: { events: 2, receipts: 2, delivered: 1 },
    });
    expect(JSON.stringify(seal)).not.toContain(root);
    restoreRecoveryPair(JSON.parse(JSON.stringify(seal)), ...source, ...target);
    expect(target.map((p) => readFileSync(p))).toEqual(before);
    expect(source.map((p) => readFileSync(p))).toEqual(before);
    expect(sealRecoveryPair(...target)).toEqual(seal);
  });
  it('admits a matched orphan in-flight attempt and a pending event with no effect', () => {
    const a = paths('orphan'),
      b = paths('pending');
    seed(a, 'ORPHAN_WITH_RECEIPT');
    seed(b, 'PENDING');
    expect(sealRecoveryPair(...a).coverage).toEqual({
      events: 2,
      receipts: 2,
      delivered: 1,
    });
    expect(sealRecoveryPair(...b).coverage).toEqual({
      events: 2,
      receipts: 1,
      delivered: 1,
    });
  });
  it.each([
    'PENDING_WITH_RECEIPT',
    'UNAVAILABLE_WITH_RECEIPT',
    'MISSING_DELIVERED',
  ] as const)(
    'denies an unmatched or impossible effect even for freshly recomputed bytes (%s)',
    (mode) => {
      const source = paths('source'),
        good = paths('good'),
        target = paths('target');
      seed(good);
      seed(source, mode);
      const seal = sealRecoveryPair(...good);
      denied('PAIR_MISMATCH', () => sealRecoveryPair(...source));
      denied('PAIR_MISMATCH', () =>
        restoreRecoveryPair(seal, ...source, ...target),
      );
      untouched(target);
    },
  );
  it('denies mixed pairs, reversed roles, missing file, or source alias before writing a target', () => {
    const source = paths('source'),
      other = paths('other'),
      target = paths('target');
    seed(source);
    seed(other);
    const seal = sealRecoveryPair(...source);
    for (const invalid of [
      [source[0], other[1]],
      [source[1], source[0]],
      [source[0], source[0]],
      [source[0], join(root, 'does-not-exist')],
    ] as const) {
      denied('PAIR_MISMATCH', () => sealRecoveryPair(...invalid));
      denied('PAIR_MISMATCH', () =>
        restoreRecoveryPair(seal, ...invalid, ...target),
      );
      untouched(target);
    }
  });
  it('rejects empty durable receiver even when schema and role are correct', () => {
    const source = paths('source'),
      empty = paths('empty'),
      target = paths('target');
    seed(source);
    new LabNotificationReceiver(empty[1]).close();
    const seal = sealRecoveryPair(...source);
    denied('PAIR_MISMATCH', () => sealRecoveryPair(source[0], empty[1]));
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(seal, source[0], empty[1], ...target),
    );
    untouched(target);
  });
  it('rejects incorrect receiver digest after genuine attempt and prevents resealing it', () => {
    const source = paths('source'),
      target = paths('target');
    seed(source);
    const seal = sealRecoveryPair(...source);
    writeDb(
      source[1],
      "UPDATE notification_receipts SET payload_digest='" +
        '0'.repeat(64) +
        "'",
    );
    denied('PAIR_MISMATCH', () => sealRecoveryPair(...source));
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(seal, ...source, ...target),
    );
    untouched(target);
  });
  it('rejects wrong sender/receiver markers and corrupt PDF bytes; target remain absent', () => {
    const source = paths('source'),
      target = paths('target');
    seed(source);
    const seal = sealRecoveryPair(...source);
    writeDb(source[0], "UPDATE quote_lab_pdf SET content=x'255044462d7878'");
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(seal, ...source, ...target),
    );
    untouched(target);
    const other = paths('other');
    seed(other);
    const otherSeal = sealRecoveryPair(...other);
    writeDb(other[1], 'PRAGMA user_version=2');
    denied('PAIR_MISMATCH', () => sealRecoveryPair(...other));
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(otherSeal, ...other, ...target),
    );
    untouched(target);
    const third = paths('third');
    seed(third);
    const thirdSeal = sealRecoveryPair(...third);
    writeDb(third[0], 'PRAGMA application_id=42');
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(thirdSeal, ...third, ...target),
    );
    untouched(target);
  });
  it('rejects changed source bytes even if roles, event matching, and schema still pass', () => {
    const source = paths('source'),
      target = paths('target');
    seed(source);
    const before = sealRecoveryPair(...source);
    // Repack this disposable SQLite file; leave the application schema and
    // receipt data completely unchanged. The prior seal must still reject.
    writeDb(source[1], 'VACUUM');
    const changed = sealRecoveryPair(...source);
    expect(changed.coverage).toEqual(before.coverage);
    expect(changed.files[1].sha256).not.toBe(before.files[1].sha256);
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(before, ...source, ...target),
    );
    untouched(target);
  });
  it('rejects noncanonical manifest, changed roles or coverage, even when source bytes are unchanged', () => {
    const source = paths('source'),
      target = paths('target');
    seed(source);
    const seal = sealRecoveryPair(...source);
    const altered = [
      { ...seal, coverage: { ...seal.coverage, receipts: 1 } },
      { ...seal, files: [seal.files[1], seal.files[0]] },
      {
        ...seal,
        files: [
          { ...seal.files[0], bytes: seal.files[0].bytes + 1 },
          seal.files[1],
        ],
      },
      { ...seal, extra: true },
    ];
    for (const v of altered) {
      denied('PAIR_MISMATCH', () =>
        restoreRecoveryPair(v as RecoveryPairSeal, ...source, ...target),
      );
      untouched(target);
    }
  });
  it('rejects source symlinks, hardlinks, lexical alias and any sidecars, before target creation', () => {
    const source = paths('source'),
      target = paths('target');
    seed(source);
    const seal = sealRecoveryPair(...source);
    const alias = join(root, 'alias.sqlite');
    symlinkSync(source[0], alias);
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(seal, alias, source[1], ...target),
    );
    untouched(target);
    denied('INVALID_INPUT', () =>
      sealRecoveryPair(
        dirname(source[0]) + '/../source/sender.sqlite',
        source[1],
      ),
    );
    writeFileSync(source[0] + '-wal', 'test sidecar');
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(seal, ...source, ...target),
    );
    untouched(target);
    const other = paths('hardlink-source');
    seed(other);
    const otherSeal = sealRecoveryPair(...other);
    linkSync(other[1], join(root, 'hardlink.sqlite'));
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(otherSeal, ...other, ...target),
    );
    untouched(target);
  });
  it.each([0, 1] as const)(
    'rejects unexpected SQLite schema object even with sqlite-like name (role %s) before all target writes',
    (index) => {
      const source = paths('source'),
        target = paths('target');
      seed(source);
      const seal = sealRecoveryPair(...source);
      // Legal ordinary user object: the underscore wildcard in an earlier
      // NOT LIKE predicate incorrectly omitted names beginning with sqlitex.
      writeDb(
        source[index],
        'CREATE TABLE sqlitex_recovery_unexpected (test_value TEXT)',
      );
      const before = source.map((p) => readFileSync(p));
      denied('PAIR_MISMATCH', () => sealRecoveryPair(...source));
      denied('PAIR_MISMATCH', () =>
        restoreRecoveryPair(seal, ...source, ...target),
      );
      untouched(target);
      expect(source.map((p) => readFileSync(p))).toEqual(before);
    },
  );
  it('rejects closed WAL-format source before creating SQLite sidecars or any target', () => {
    const source = paths('source'),
      target = paths('target');
    seed(source);
    const seal = sealRecoveryPair(...source);
    writeDb(source[1], 'PRAGMA journal_mode=WAL');
    expect(existsSync(source[1] + '-wal')).toBe(false);
    expect(existsSync(source[1] + '-shm')).toBe(false);
    const before = readFileSync(source[1]);
    expect(Array.from(before.subarray(18, 20))).toEqual([2, 2]);
    denied('PAIR_MISMATCH', () => sealRecoveryPair(...source));
    denied('PAIR_MISMATCH', () =>
      restoreRecoveryPair(seal, ...source, ...target),
    );
    untouched(target);
    expect(existsSync(source[1] + '-wal')).toBe(false);
    expect(existsSync(source[1] + '-shm')).toBe(false);
    expect(readFileSync(source[1])).toEqual(before);
  });
  it('preflights both targets including an occupied second path, sidecar or target directory alias; never changes the source', () => {
    const source = paths('source'),
      target = paths('target');
    seed(source);
    const before = source.map((p) => readFileSync(p)),
      seal = sealRecoveryPair(...source);
    const occupied = join(root, 'foreign-file');
    writeFileSync(occupied, 'untouched');
    denied('UNSAFE_TARGET', () =>
      restoreRecoveryPair(seal, ...source, target[0], occupied),
    );
    untouched(target);
    expect(readFileSync(occupied, 'utf8')).toBe('untouched');
    denied('UNSAFE_TARGET', () =>
      restoreRecoveryPair(seal, ...source, target[0], source[1]),
    );
    untouched(target);
    denied('UNSAFE_TARGET', () =>
      restoreRecoveryPair(seal, ...source, target[0], target[0]),
    );
    untouched(target);
    denied('UNSAFE_TARGET', () =>
      restoreRecoveryPair(seal, ...source, target[0], target[0] + '-journal'),
    );
    untouched(target);
    denied('UNSAFE_TARGET', () =>
      restoreRecoveryPair(
        seal,
        ...source,
        target[0],
        join(root, 'missing-parent', 'db'),
      ),
    );
    untouched(target);
    const linkedDir = join(root, 'linked-parent');
    symlinkSync(dirname(target[1]), linkedDir);
    denied('UNSAFE_TARGET', () =>
      restoreRecoveryPair(
        seal,
        ...source,
        target[0],
        join(linkedDir, 'new.sqlite'),
      ),
    );
    untouched(target);
    // A dangling sidecar is still an occupied path, not a removable fixture.
    symlinkSync(join(root, 'nonexistent'), target[1] + '-shm');
    denied('UNSAFE_TARGET', () =>
      restoreRecoveryPair(seal, ...source, ...target),
    );
    untouched(target);
    expect(source.map((p) => readFileSync(p))).toEqual(before);
  });
});
