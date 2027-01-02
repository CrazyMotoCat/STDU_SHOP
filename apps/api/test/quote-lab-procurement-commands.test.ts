import { createHash } from 'node:crypto';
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
  procurementHistory,
  procurementStaffView,
  recordProcurementSelection,
  replaceSelectedRevision,
  saveSelectedDraft,
} from '../src/quote-lab/procurement-commands.js';
import type { LabActor, LabDraftInput } from '../src/quote-lab/types.js';

const at = '2027-01-02T00:00:00.000Z',
  expiry = '2101-02-01T00:00:00.000Z',
  outside = '2100-01-01T00:00:00.000Z';
const manager: LabActor = { id: 'manager', role: 'MANAGER' },
  engineer: LabActor = { id: 'engineer', role: 'ENGINEER' };
const input: LabDraftInput = {
  sellerId: 'seller-a',
  expiresAt: expiry,
  presentation: 'LINE',
  detailSectionIds: [],
  parts: [{ id: 'package', sectionIds: ['equipment', 'services', 'delivery'] }],
  terms: 'Учебный пакет',
  predecessorRevisionId: null,
};
const token = (n: number) =>
  createHash('sha256')
    .update('fictional-capability-' + n)
    .digest('hex');
function lab(signed = true) {
  const state = createEmptyState(),
    fixture = createLabFixture();
  if (signed) approveTechnical(state, fixture, engineer, at);
  const select = (
    offer = 'lab-offer-a-50-r1',
    expected = 0,
    seller = 'seller-a',
    actor = manager,
    when = at,
  ) =>
    recordProcurementSelection(
      state,
      fixture,
      seller,
      expected,
      { offerRevisionId: offer, reason: 'Синтетическое обоснование' },
      actor,
      when,
    );
  const save = (id: string, data = input) =>
    saveSelectedDraft(state, fixture, data, id, manager, at);
  const view = (when = at) =>
    procurementStaffView(state, fixture, manager, when);
  return { state, fixture, select, save, view };
}
describe('CALC-01 isolated HTTP command kernel', () => {
  it('starts unknown (not zero), preserves the two distinct manual roles and never chooses for a manager', () => {
    const { state, fixture, select, view } = lab(false);
    expect(view().procurementSelections).toEqual([]);
    expect(view().procurementOffers.map((v) => v.offerRevisionId)).toEqual([
      'lab-offer-a-50-r1',
      'lab-offer-a-60-r1',
      'lab-offer-b-50-r1',
      'lab-offer-b-60-r1',
    ]);
    for (const calc of view().fixture.calculations) {
      expect(calc.ready).toBe(false);
      expect(calc.lines[0]).toMatchObject({
        baseMinor: null,
        taxMinor: null,
        totalMinor: null,
        internalCostMinor: null,
      });
    }
    const unsafePreview = structuredClone(fixture);
    unsafePreview.calculations[0]!.ready = true;
    expect(() =>
      procurementStaffView(state, unsafePreview, manager, at),
    ).toThrow('CONFLICT');
    expect(() => select()).toThrow('CONFLICT');
    approveTechnical(state, fixture, engineer, at);
    expect(() => select(undefined, 0, 'seller-a', engineer)).toThrow(
      'FORBIDDEN',
    );
    expect(() =>
      select(undefined, 0, 'seller-a', { ...manager, id: engineer.id }),
    ).toThrow('FORBIDDEN');
    expect(() =>
      saveSelectedDraft(state, fixture, input, 'not-a-receipt', manager, at),
    ).toThrow('CONFLICT');
    expect(state.drafts).toEqual([]);
    expect(procurementHistory(state)).toEqual([]);
  });
  it('binds trusted offer, unit and quantity, recomputes both seller totals and exposes no procurement to recipients', () => {
    const { state, fixture, select, view, save } = lab();
    const a = select(),
      b = select('lab-offer-b-60-r1', 0, 'seller-b');
    expect(view().procurementSelections).toEqual([a, b]);
    expect(a.selection).toMatchObject({
      quantity: '2',
      unit: 'шт.',
      targetCostMinor: '10000',
      selectedBy: manager.id,
    });
    expect(state.audit).toContainEqual({
      action: 'TECHNICAL_LINES_APPROVED',
      subjectId: a.technicalEvidence.technicalSubject,
      actorId: engineer.id,
      at,
    });
    expect(b.selection.targetCostMinor).toBe('12000');
    expect(() => save(a.id, { ...input, sellerId: 'seller-b' })).toThrow(
      'CONFLICT',
    );
    for (const [chosen, total] of [
      [a, '24000'],
      [b, '29700'],
    ] as const) {
      const draft = save(chosen.id, { ...input, sellerId: chosen.sellerId });
      const revision = approveSelectedDraft(
        state,
        fixture,
        draft.id,
        1,
        manager,
        at,
      );
      expect(revision.snapshot.procurement).toEqual(chosen);
      expect(revision.publicQuote.totals.totalMinor).toBe(total);
      const projection = JSON.stringify(revision.publicQuote);
      for (const field of [
        'procurement',
        chosen.id,
        chosen.selection.offerRevisionId,
        chosen.selection.reason,
        'internalCostMinor',
        'selectedBy',
        'fictional-source',
        'lab-basis',
      ])
        expect(projection).not.toContain(field);
    }
    expect(state.accesses).toHaveLength(0);
    a.selection.reason = 'detached';
    view().procurementSelections[0]!.selection.reason = 'detached2';
    expect(procurementHistory(state)[0]!.selection.reason).not.toBe('detached');
    expect(
      state.audit.filter((a) => a.action === 'PROCUREMENT_SELECTED'),
    ).toHaveLength(2);
  });
  it('rejects unknown/superseded/cross-seller source, client override, stale per-seller OCC and delisted observation window', () => {
    const { state, fixture, select, view, save } = lab();
    for (const ref of ['made-up', 'lab-offer-a-50-r0', 'lab-offer-b-50-r1'])
      expect(() => select(ref)).toThrow('CONFLICT');
    expect(() =>
      recordProcurementSelection(
        state,
        fixture,
        'seller-a',
        0,
        { offerRevisionId: 'lab-offer-a-50-r1', reason: 'a', price: '0.01' },
        manager,
        at,
      ),
    ).toThrow('INVALID_INPUT');
    const chosen = select();
    expect(() => select('lab-offer-a-60-r1', 0)).toThrow('CONFLICT');
    expect(() => select('lab-offer-a-60-r1', -1)).toThrow('INVALID_INPUT');
    const draft = save(chosen.id);
    expect(() =>
      approveSelectedDraft(state, fixture, draft.id, 1, manager, outside),
    ).toThrow('CONFLICT');
    const expired = view(outside);
    expect(expired.procurementSelections[0]!.id).toBe(chosen.id);
    expect(expired.fixture.calculations[0]).toMatchObject({
      ready: false,
      lines: [
        expect.objectContaining({ totalMinor: null, internalCostMinor: null }),
        expect.anything(),
        expect.anything(),
      ],
    });
    expect(() =>
      select('lab-offer-a-60-r1', 1, 'seller-a', manager, outside),
    ).toThrow('CONFLICT');
    expect(state.revisions).toHaveLength(0);
    expect(procurementHistory(state)).toHaveLength(1);
  });
  it('invalidates an unapproved old choice; an explicit newer pin/OCC is required, with separate immutable binds', () => {
    const { state, fixture, select, save } = lab();
    const a = select(),
      v1 = save(a.id),
      b = select('lab-offer-a-60-r1', 1);
    expect(() =>
      approveSelectedDraft(state, fixture, v1.id, 1, manager, at),
    ).toThrow('CONFLICT');
    expect(() => save(a.id)).toThrow('CONFLICT');
    expect(() =>
      saveSelectedDraft(state, fixture, input, b.id, manager, at, {
        id: v1.id,
        expectedVersion: 2,
      }),
    ).toThrow('CONFLICT');
    const v2 = saveSelectedDraft(state, fixture, input, b.id, manager, at, {
      id: v1.id,
      expectedVersion: 1,
    });
    expect(v2.procurement).toEqual(b);
    expect(v1.procurement).toEqual(a);
    expect(() =>
      approveSelectedDraft(state, fixture, v1.id, 1, manager, at),
    ).toThrow('CONFLICT');
    expect(
      approveSelectedDraft(state, fixture, v2.id, 2, manager, at).publicQuote
        .totals.totalMinor,
    ).toBe('27000');
    expect(
      state.audit
        .filter((e) => e.action === 'DRAFT_PROCUREMENT_BOUND')
        .map((e) => e.subjectId),
    ).toEqual([
      expect.stringContaining([v1.id, 1, a.id].join(':')),
      expect.stringContaining([v1.id, 2, b.id].join(':')),
    ]);
  });
  it('new selection never reprices an approved version or issues/replaces it automatically', () => {
    const { state, fixture, select, save } = lab();
    const first = select(),
      d1 = save(first.id);
    const r1 = approveSelectedDraft(state, fixture, d1.id, 1, manager, at);
    const archived = JSON.stringify(r1);
    const second = select('lab-offer-a-60-r1', 1);
    expect(approveSelectedDraft(state, fixture, d1.id, 1, manager, at)).toEqual(
      r1,
    );
    expect(state.accesses).toHaveLength(0);
    issueSelectedAccess(state, r1.id, token(1), ['package'], manager, at);
    const d2 = save(second.id, { ...input, predecessorRevisionId: r1.id });
    const r2 = approveSelectedDraft(state, fixture, d2.id, 1, manager, at);
    expect(() =>
      replaceSelectedRevision(state, r2.id, r1.id, manager, at),
    ).toThrow('CONFLICT');
    expect(getPublicRevision(state, token(1), at).totals.totalMinor).toBe(
      '24000',
    );
    issueSelectedAccess(state, r2.id, token(2), ['package'], manager, at);
    replaceSelectedRevision(state, r2.id, r1.id, manager, at);
    expect(() => getPublicRevision(state, token(1), at)).toThrow(
      'ACCESS_INACTIVE',
    );
    expect(getPublicRevision(state, token(2), at).totals.totalMinor).toBe(
      '27000',
    );
    expect(JSON.stringify(state.revisions[0])).toBe(archived);
  });
  it('separates receiptless legacy reads, which persist, from all new draft approval and grant commands', () => {
    const { state, fixture, select, view } = lab();
    const choice = select();
    const legacyPriced = view().fixture;
    // The pre-CALC-01 engine produced precisely these v1 records without a procurement property.
    const d = createDraft(state, legacyPriced, input, manager, at),
      r = approveDraft(state, d.id, 1, manager, at);
    issueAccess(state, r.id, token(1), ['package'], manager, at);
    const loose = createDraft(state, legacyPriced, input, manager, at);
    delete state.procurementSelections;
    state.audit = state.audit.filter(
      (a) => a.action !== 'PROCUREMENT_SELECTED',
    );
    const archived = JSON.stringify(r);
    expect(procurementHistory(state)).toEqual([]);
    expect(() =>
      approveSelectedDraft(state, fixture, loose.id, 1, manager, at),
    ).toThrow('CONFLICT');
    expect(() =>
      issueSelectedAccess(state, r.id, token(2), ['package'], manager, at),
    ).toThrow('CONFLICT');
    expect(getPublicRevision(state, token(1), at)).toEqual(r.publicQuote);
    const explicit = select();
    expect(explicit.id).not.toBe(choice.id);
    const updated = saveSelectedDraft(
      state,
      fixture,
      input,
      explicit.id,
      manager,
      at,
      { id: loose.id, expectedVersion: 1 },
    );
    expect(
      approveSelectedDraft(state, fixture, updated.id, 2, manager, at).snapshot
        .procurement,
    ).toEqual(explicit);
    expect(JSON.stringify(state.revisions[0])).toBe(archived);
  });
  it.each([
    'source',
    'row-audit',
    'bound-actor',
    'bound-duplicate',
    'edited-price',
    'edited-tech',
    'draft-pin',
    'deleted-ledger',
  ] as const)(
    'fails closed on inconsistent stored/current evidence: %s',
    (change) => {
      const { state, fixture, select, save } = lab();
      const choice = select(),
        draft = save(choice.id);
      if (change === 'source')
        state.procurementSelections![0]!.selection.reason = 'Stored alteration';
      if (change === 'row-audit')
        state.audit.find((a) => a.action === 'PROCUREMENT_SELECTED')!.actorId =
          'other';
      if (change === 'bound-actor')
        state.audit.find(
          (a) => a.action === 'DRAFT_PROCUREMENT_BOUND',
        )!.actorId = 'other';
      if (change === 'bound-duplicate')
        state.audit.push(
          structuredClone(
            state.audit.find((a) => a.action === 'DRAFT_PROCUREMENT_BOUND')!,
          ),
        );
      if (change === 'edited-price')
        state.drafts[0]!.calculation.lines[0]!.internalCostMinor = '1';
      if (change === 'edited-tech')
        fixture.calculations[0]!.lines[0]!.quantity = '1';
      if (change === 'draft-pin') delete state.drafts[0]!.procurement;
      if (change === 'deleted-ledger') delete state.procurementSelections;
      expect(() =>
        approveSelectedDraft(state, fixture, draft.id, 1, manager, at),
      ).toThrow('CONFLICT');
      expect(state.revisions).toHaveLength(0);
    },
  );
});
