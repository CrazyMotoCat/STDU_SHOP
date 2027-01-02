import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  approveDraft,
  approveTechnical,
  createDraft,
  createEmptyState,
  getPublicRevision,
  issueAccess,
} from '../src/quote-lab/domain.js';
import { createLabFixture } from '../src/quote-lab/fixture.js';
import {
  approveSelectedDraft,
  issueSelectedAccess,
  recordProcurementSelection,
  saveSelectedDraft,
} from '../src/quote-lab/procurement-commands.js';
import { QuoteLabStore } from '../src/quote-lab/store.js';
import type { LabActor, LabDraftInput } from '../src/quote-lab/types.js';

const at = '2028-07-03T12:00:00.000Z';
const engineer: LabActor = { id: 'test-engineer', role: 'ENGINEER' },
  manager: LabActor = { id: 'test-manager', role: 'MANAGER' };
const input: LabDraftInput = {
  sellerId: 'seller-a',
  expiresAt: '2100-02-01T04:30:00.000Z',
  presentation: 'MIXED',
  detailSectionIds: ['equipment'],
  parts: [
    { id: 'p-equipment', sectionIds: ['equipment'] },
    { id: 'p-services', sectionIds: ['services', 'delivery'] },
  ],
  terms: 'Учебный пример QA, не для оплаты',
  predecessorRevisionId: null,
};
const parts = input.parts.map((p) => p.id);
const hash = (v: Buffer | string) =>
  createHash('sha256').update(v).digest('hex');
// From the public response returned by exact #147 (57a3c12); only its generated revision ID normalized.
const v1PublicHash =
  '3cbb8fdf9fbaf1ab3563bd019b84779894080eac098ac2fc3785f23c38c84507';
// Static, syntactically valid one-page archival fixture. The test only checks byte preservation;
// the separate localhost runtime suite exercises the actual Chromium renderer and pypdf.
function oldPdf() {
  const chunks = ['%PDF-1.4\n'],
    offsets = [0];
  for (const [i, obj] of [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>',
  ].entries()) {
    offsets.push(Buffer.byteLength(chunks.join('')));
    chunks.push(i + 1 + ' 0 obj\n' + obj + '\nendobj\n');
  }
  const start = Buffer.byteLength(chunks.join(''));
  chunks.push('xref\n0 4\n0000000000 65535 f \n');
  for (const off of offsets.slice(1))
    chunks.push(String(off).padStart(10, '0') + ' 00000 n \n');
  chunks.push(
    'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n',
  );
  return Buffer.from(chunks.join(''));
}
function seedV1(path: string) {
  const fixture = createLabFixture();
  for (const calc of fixture.calculations) {
    const a = calc.sellerId === 'seller-a';
    calc.ready = true;
    calc.id = 'lab-calculation-' + calc.sellerId + '-v1';
    const equip = calc.lines.find((l) => l.id === 'line-1')!;
    Object.assign(equip, {
      baseMinor: a ? '12500' : '15000',
      taxMinor: a ? '2500' : '1500',
      totalMinor: a ? '15000' : '16500',
      internalCostMinor: '10000',
      internalSource: 'private-lab-source-line-1',
    });
  }
  const state = createEmptyState();
  state.schemaVersion = 1;
  delete state.procurementSelections;
  approveTechnical(state, fixture, engineer, at);
  const drafts = Array.from({ length: 3 }, () =>
    createDraft(state, fixture, input, manager, at),
  );
  const issued = approveDraft(state, drafts[0]!.id, 1, manager, at),
    held = approveDraft(state, drafts[1]!.id, 1, manager, at);
  const tokenHash = hash(randomBytes(32));
  issueAccess(state, issued.id, tokenHash, parts, manager, at);
  expect(
    hash(
      JSON.stringify({
        ...issued.publicQuote,
        revisionId: 'legacy-fixture-revision',
      }),
    ),
  ).toBe(v1PublicHash);
  const pdf = oldPdf(),
    db = new DatabaseSync(path);
  try {
    // Original #147 file envelope. Never initialize this compatibility specimen via the new store.
    db.exec(
      'PRAGMA application_id=1398034764; PRAGMA user_version=1; CREATE TABLE quote_lab_state(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL); CREATE TABLE quote_lab_pdf(revision_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, content BLOB NOT NULL);',
    );
    db.prepare('INSERT INTO quote_lab_state(id,body) VALUES(1,?)').run(
      JSON.stringify(state),
    );
    db.prepare(
      'INSERT INTO quote_lab_pdf(revision_id,sha256,content) VALUES(?,?,?)',
    ).run(issued.id, hash(pdf), pdf);
  } finally {
    db.close();
  }
  return { issued, held, pendingId: drafts[2]!.id, tokenHash, pdf };
}
function pair(db: DatabaseSync) {
  const marker = db.prepare('PRAGMA user_version').get()?.user_version;
  const body = db
    .prepare('SELECT body FROM quote_lab_state WHERE id=1')
    .get()?.body;
  if (typeof body !== 'string') throw new Error('test fixture missing');
  return [
    marker,
    (JSON.parse(body) as { schemaVersion: number }).schemaVersion,
  ];
}
describe('isolated CALC-01 upgrade from original #147 storage', () => {
  it('preserves issued JSON+PDF through restart; denies old approval and issuance, upgrades both markers on a new explicit choice only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stdu-m5-v1-compat-')),
      path = join(dir, 'legacy.sqlite');
    let observer: DatabaseSync | undefined;
    let store: QuoteLabStore | undefined;
    try {
      const v1 = seedV1(path),
        original = hash(readFileSync(path)),
        fixture = createLabFixture();
      observer = new DatabaseSync(path, { readOnly: true }); // Also observes the row-level envelope on an already-open handle.
      store = new QuoteLabStore(path, createEmptyState);
      expect(pair(observer)).toEqual([1, 1]);
      const publicHistory = (s: QuoteLabStore) => {
        const publicQuote = getPublicRevision(s.read(), v1.tokenHash, at);
        expect(JSON.stringify(publicQuote)).toBe(
          JSON.stringify(v1.issued.publicQuote),
        );
        expect(s.getPdf(v1.issued.id)).toEqual(v1.pdf);
      };
      publicHistory(store);
      expect(store.read().procurementSelections ?? []).toEqual([]);
      expect(() =>
        store!.change((s) =>
          approveSelectedDraft(s, fixture, v1.pendingId, 1, manager, at),
        ),
      ).toThrow('CONFLICT');
      expect(() =>
        store!.change((s) =>
          issueSelectedAccess(
            s,
            v1.held.id,
            hash(randomBytes(32)),
            parts,
            manager,
            at,
          ),
        ),
      ).toThrow('CONFLICT');
      expect(() =>
        store!.change((s) =>
          recordProcurementSelection(
            s,
            fixture,
            'seller-a',
            0,
            { offerRevisionId: 'lab-offer-a-50-r0', reason: 'Legacy gate' },
            manager,
            at,
          ),
        ),
      ).toThrow('CONFLICT');
      expect(pair(observer)).toEqual([1, 1]);
      store.close();
      store = undefined;
      expect(hash(readFileSync(path))).toBe(original); // Open, denial and read did not rewrite an old file.
      store = new QuoteLabStore(path, createEmptyState);
      publicHistory(store);
      const chosen = store.change((s) =>
        recordProcurementSelection(
          s,
          fixture,
          'seller-a',
          0,
          {
            offerRevisionId: 'lab-offer-a-60-r1',
            reason: 'Explicitly reprice pending draft',
          },
          manager,
          at,
        ),
      );
      expect(pair(observer)).toEqual([2, 2]);
      expect(store.read().procurementSelections).toHaveLength(1);
      publicHistory(store);
      // No retrospectively selected price for an older approval. The distinct pending draft may become v2.
      expect(() =>
        store!.change((s) =>
          issueSelectedAccess(
            s,
            v1.held.id,
            hash(randomBytes(32)),
            parts,
            manager,
            at,
          ),
        ),
      ).toThrow('CONFLICT');
      const edited = store.change((s) =>
        saveSelectedDraft(s, fixture, input, chosen.id, manager, at, {
          id: v1.pendingId,
          expectedVersion: 1,
        }),
      );
      expect(edited.version).toBe(2);
      expect(edited.procurement?.id).toBe(chosen.id);
      expect(() =>
        store!.change((s) =>
          approveSelectedDraft(s, fixture, v1.pendingId, 1, manager, at),
        ),
      ).toThrow('CONFLICT');
      const reapproved = store.change((s) =>
        approveSelectedDraft(s, fixture, v1.pendingId, 2, manager, at),
      );
      expect(reapproved.publicQuote.totals.totalMinor).toBe('27000');
      store.close();
      store = undefined;
      store = new QuoteLabStore(path, createEmptyState);
      expect(pair(observer)).toEqual([2, 2]);
      publicHistory(store);
      expect(
        store.read().revisions.find((r) => r.id === v1.issued.id)?.snapshot
          .procurement,
      ).toBeUndefined();
    } finally {
      store?.close();
      observer?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls both markers and the receipt back if SQLite refuses the first final state write', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stdu-m5-select-rollback-')),
      path = join(dir, 'owned.sqlite');
    let observer: DatabaseSync | undefined;
    let store: QuoteLabStore | undefined;
    try {
      const fixture = createLabFixture();
      store = new QuoteLabStore(path, createEmptyState);
      store.change((s) => approveTechnical(s, fixture, engineer, at));
      observer = new DatabaseSync(path);
      // Inject a late, deterministic storage fault in this disposable database only.
      observer.exec(
        "CREATE TRIGGER qa_block_state BEFORE UPDATE OF body ON quote_lab_state BEGIN SELECT RAISE(ABORT, 'QA_WRITE_BLOCKED'); END;",
      );
      const original = hash(readFileSync(path));
      const choose = () =>
        store!.change((s) =>
          recordProcurementSelection(
            s,
            fixture,
            'seller-a',
            0,
            {
              offerRevisionId: 'lab-offer-a-50-r1',
              reason: 'Laboratory rollback',
            },
            manager,
            at,
          ),
        );
      expect(choose).toThrow('QA_WRITE_BLOCKED');
      expect(pair(observer)).toEqual([1, 1]);
      expect(hash(readFileSync(path))).toBe(original);
      expect(store.read().procurementSelections ?? []).toEqual([]);
      expect(
        store.read().audit.some((e) => e.action === 'PROCUREMENT_SELECTED'),
      ).toBe(false);
      observer.exec('DROP TRIGGER qa_block_state');
      expect(choose().version).toBe(1);
      expect(pair(observer)).toEqual([2, 2]);
      expect(store.read().procurementSelections).toHaveLength(1);
    } finally {
      store?.close();
      observer?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
