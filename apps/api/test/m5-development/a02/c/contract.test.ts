import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import {
  parseCreate,
  parseSuccessor,
  parseComposition,
  sortSlots,
  digest,
  type Slot,
} from './dto.js';
import {
  adopt,
  assertCandidateBudget,
  assertCandidateResponseBudget,
  COMPOSITION_CANDIDATE_BYTES,
  verifyOriginalWitnesses,
  materialize,
  runCombined,
  type PlanSnapshot,
} from './fixture-authority.js';
import type { A02ProcurementInput } from '../procurement.js';
const id = (n: number) =>
  '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const p = (numerator: string, denominator = '1') => ({
  numerator,
  denominator,
});
const AT = '2027-01-02T03:04:05.123456Z',
  BEFORE = '2027-01-01T00:00:00.000000Z',
  AFTER = '2027-01-03T00:00:00.000000Z';
const create = {
  inquiryId: id(1),
  technicalBasisVersionRef: id(2),
  sellerFinancialProfileVersionRef: id(3),
  calculationCurrency: 'DST',
  costBasisPolicyVersionRef: id(4),
};
const unknown = { kind: 'UNKNOWN', reason: 'NOT_SELECTED' };
const slots: Slot[] = sortSlots([
  { kind: 'COMPONENT', subjectRef: id(8), evidenceRef: id(9) },
  { kind: 'ALLOCATION', subjectRef: id(10), evidenceRef: id(11) },
  { kind: 'ALLOCATION', subjectRef: id(12), evidenceRef: id(13) },
  { kind: 'COVERAGE_UNKNOWN', subjectRef: id(14), evidenceRef: id(15) },
]);
const selection = {
  kind: 'SELECT_PLAN' as const,
  planVersionRef: id(16),
  economicBasisVersionRef: id(17),
  sellableBasisVersionRef: id(14),
  confirmations: slots,
  reason: 'Explicit cost plan',
};
const snapshot = (): PlanSnapshot => {
  const sellableBasis = {
    kind: 'UNKNOWN' as const,
    reason: 'Explicit coverage evidence unavailable',
    evidenceRef: id(15),
  };
  const template: PlanSnapshot['template'] = {
    kind: 'A02_C_PLAN_V1',
    allocationRecipients: [{ salesLineRef: id(18), kind: 'STANDARD' }],
    costInputs: [
      {
        kind: 'PROCUREMENT',
        costOccurrenceRef: id(7),
        coveredEconomicContributionRefs: [id(6)],
        basisOccurrenceRefs: [],
        procurementOccurrenceRef: id(6),
      },
      {
        kind: 'FIXED_SERVICE',
        costOccurrenceRef: id(8),
        coveredEconomicContributionRefs: [id(19)],
        basisOccurrenceRefs: [],
        confirmationEvidenceRef: id(9),
        priceBasis: 'LINE_TOTAL',
        amount: '7',
        rateAuthority: { kind: 'MANUAL_CONFIRMED' },
      },
    ],
    allocations: [
      {
        costOccurrenceRef: id(7),
        allocationRef: id(10),
        salesLineRef: id(18),
        amount: p('10'),
        evidenceRef: id(11),
      },
      {
        costOccurrenceRef: id(8),
        allocationRef: id(12),
        salesLineRef: id(18),
        amount: p('7'),
        evidenceRef: id(13),
      },
    ],
    logisticsPlans: [],
    coverage: sellableBasis,
  };
  return {
    planId: id(16),
    economicBasisId: id(17),
    sellableBasisId: id(14),
    economicBasis: {
      economicContributions: [
        {
          economicContributionRef: id(6),
          kind: 'PROCUREMENT',
          sourceOccurrenceRefs: [id(6)],
        },
        {
          economicContributionRef: id(19),
          kind: 'SERVICE',
          sourceOccurrenceRefs: [id(6)],
        },
      ],
    },
    sellableBasis,
    template,
    confirmationSlots: slots,
    planValidFrom: BEFORE,
    planValidUntil: AFTER,
    economicValidFrom: BEFORE,
    economicValidUntil: AFTER,
    sellableValidFrom: BEFORE,
    sellableValidUntil: AFTER,
    templateDigest: digest(template),
  };
};
const purchase = (draftVersionRef = id(20)): A02ProcurementInput => ({
  kind: 'A02_PROCUREMENT_ONLY_V1',
  costingRef: id(21),
  draftVersionRef,
  technicalBasisRef: id(2),
  sellerFinancialProfileVersionRef: id(3),
  costBasisPolicyVersionRef: id(4),
  calculationCurrency: 'DST',
  occurrences: [
    {
      occurrenceRef: id(6),
      ordinal: 1,
      productRef: id(22),
      productVersionRef: id(23),
      quantity: '2',
      requestedUnit: 'PCS',
      bindingRef: id(24),
      choice: { kind: 'UNKNOWN' },
    },
  ],
});
describe('A02-C isolated closed transport and immutable authority', () => {
  it('permits exact old A01/P payload only as tagged replay candidates; new C create is UNKNOWN only', () => {
    expect(parseCreate(create)).toEqual({ legacy: true, body: create });
    expect(parseCreate({ ...create, compositionDecision: unknown })).toEqual({
      legacy: false,
      body: { ...create, compositionDecision: unknown },
    });
    expect(() =>
      parseCreate({ ...create, compositionDecision: selection }),
    ).toThrow();
    expect(() =>
      parseCreate({
        ...create,
        compositionDecision: { ...unknown, amount: '1' },
      }),
    ).toThrow();
  });
  it('sorts exact explicit slot set and rejects duplicate/extra evidence and client financial fields', () => {
    expect(
      parseComposition({ ...selection, confirmations: [...slots].reverse() }),
    ).toEqual(selection);
    expect(() =>
      parseComposition({ ...selection, confirmations: [...slots, slots[0]] }),
    ).toThrow();
    expect(() =>
      parseComposition({
        ...selection,
        confirmations: [{ ...slots[0], amount: '0' }],
      }),
    ).toThrow();
    expect(() =>
      parseComposition({ ...selection, createdBy: id(1) }),
    ).toThrow();
    const next = {
      parentDraftVersionRef: id(20),
      costBasisPolicyVersionRef: id(4),
      procurementDecisions: [
        { kind: 'UNKNOWN', occurrenceRef: id(6), reason: 'Not selected' },
      ],
    };
    expect(parseSuccessor(next)).toEqual({ legacy: true, body: next });
    expect(
      parseSuccessor({ ...next, compositionDecision: selection }).legacy,
    ).toBe(false);
  });
  it('materializes immutable per-draft cost versions and actual adoption confirmation, preserves the sealed unknown basis and never treats unselected purchase as zero', () => {
    const plan = snapshot(),
      r1 = adopt(plan, selection),
      r2 = adopt(plan, selection),
      input = materialize(plan, r1, purchase(), id(25), AT, selection.reason);
    expect(
      new Set(
        [...r1.costVersions, ...r2.costVersions].map((x) => x.costVersionRef),
      ).size,
    ).toBe(4);
    expect(input.costing.procurement).toEqual(purchase());
    expect(input.costing.costInputs[0]).toMatchObject({
      kind: 'PROCUREMENT',
      procurementBindingRef: id(24),
      procurementReceiptRef: null,
    });
    expect(input.costing.costInputs[1]).toMatchObject({
      kind: 'FIXED_SERVICE',
      confirmation: {
        confirmedBy: id(25),
        confirmedAt: AT,
        evidenceRef: id(9),
        reason: selection.reason,
      },
    });
    expect(input.coverage).toMatchObject({
      kind: 'UNKNOWN',
      reason:
        plan.sellableBasis.kind === 'UNKNOWN' ? plan.sellableBasis.reason : '',
      evidenceRef: id(15),
    });
    const result = runCombined(input);
    expect(result).toMatchObject({
      state: 'INCOMPLETE',
      coverageState: 'UNKNOWN',
      scope: { exactCost: null },
      coverage: null,
    });
    expect(result.costResult.costLines.map((x) => x.exactCost)).toEqual([
      null,
      p('7'),
    ]);
    expect(result.costResult.recipientCosts[0]?.exactCost).toBeNull();
    expect(() =>
      adopt(plan, { ...selection, confirmations: slots.slice(1) }),
    ).toThrow();
    expect(() =>
      materialize(
        plan,
        { ...r1, confirmations: r1.confirmations.slice(1) },
        purchase(),
        id(25),
        AT,
        selection.reason,
      ),
    ).toThrow();
  });
  it('bounds complete candidate preflight before materialization, without partial success', () => {
    expect(() => assertCandidateBudget([1024, 2048])).not.toThrow();
    expect(() => assertCandidateBudget(Array(50).fill(1))).not.toThrow();
    expect(() => assertCandidateBudget(Array(51).fill(1))).toThrow();
    expect(() =>
      assertCandidateBudget([
        COMPOSITION_CANDIDATE_BYTES / 2,
        COMPOSITION_CANDIDATE_BYTES / 2,
      ]),
    ).toThrow();
    expect(() => assertCandidateBudget([-1])).toThrow();
    expect(() =>
      assertCandidateResponseBudget([{ planVersionRef: id(16) }]),
    ).not.toThrow();
  });
  it('rejects future original confirmation and malformed sealed reason before plan exposure or adoption', () => {
    const source = snapshot();
    expect(() => verifyOriginalWitnesses(source, AT)).not.toThrow();
    const portion = {
      portionRef: id(30),
      contributionRef: id(31),
      exactQuantity: p('1'),
      confirmedUnit: 'PCS',
      treatment: 'DIRECT_PRICED' as const,
      salesLineRef: id(18),
      coverageEvidenceRef: id(32),
      confirmedBy: id(25),
      confirmedAt: AFTER,
      startQuantity: p('0'),
    };
    const future: PlanSnapshot = {
      ...source,
      sellableBasis: {
        kind: 'EXPLICIT',
        technicalOccurrences: [
          { occurrenceRef: id(6), sellableContributionRefs: [id(31)] },
        ],
        contributions: [
          {
            sellableContributionRef: id(31),
            economicOccurrenceRef: id(6),
            kind: 'MATERIAL',
            sourceOccurrenceRefs: [id(6)],
            exactQuantity: p('1'),
            confirmedUnit: 'PCS',
            confirmedPortions: [portion],
            costOrigin: { kind: 'COST_OWNED', costOccurrenceRef: id(7) },
          },
        ],
      },
    };
    expect(() => verifyOriginalWitnesses(future, AT)).toThrow();
    if (future.sellableBasis.kind !== 'EXPLICIT')
      throw new Error('test fixture');
    const invalidCalendar: PlanSnapshot = {
      ...future,
      sellableBasis: {
        ...future.sellableBasis,
        contributions: future.sellableBasis.contributions.map((c) => ({
          ...c,
          confirmedPortions: c.confirmedPortions.map((p) => ({
            ...p,
            confirmedAt: '2026-02-30T00:00:00.000000Z',
          })),
        })),
      },
    };
    expect(() => verifyOriginalWitnesses(invalidCalendar, AT)).toThrow();
    const equal: PlanSnapshot = {
      ...future,
      sellableBasis: {
        ...future.sellableBasis,
        contributions: future.sellableBasis.contributions.map((c) => ({
          ...c,
          confirmedPortions: c.confirmedPortions.map((p) => ({
            ...p,
            confirmedAt: AT,
          })),
        })),
      },
    };
    expect(() => verifyOriginalWitnesses(equal, AT)).not.toThrow();

    const mutable = source as unknown as { sellableBasis: { reason: unknown } };
    mutable.sellableBasis.reason = { injected: 'not a reason' };
    expect(() => verifyOriginalWitnesses(source, AT)).toThrow();
  });
  it('pins owner-approved exact raw draft and all three local-only contract components', () => {
    const base = resolve(
      import.meta.dirname,
      '../../../../../../docs/contracts/proposals',
    );
    const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const stem = 'R1-014B-M5-A02-C-isolated';
    const manifest = JSON.parse(
      readFileSync(resolve(base, stem + '-manifest.json'), 'utf8'),
    ) as {
      ownerApprovedDraftSha256: string;
      ownerApprovedDraftArchiveSha256: string;
      ownerApprovalRecordSha256: string;
      contractSha256: Record<string, string>;
    };
    const archive = readFileSync(
      resolve(base, 'R1-014B-015-016-working-data-api-rbac-draft1.md.gz'),
    );
    expect(hash(archive)).toBe(
      '2d4c79a280646cec9432ac302c284069598fd0877d49e8eff90e58becb0658de',
    );
    expect(manifest.ownerApprovedDraftArchiveSha256).toBe(hash(archive));
    const ownerRecord = readFileSync(
      resolve(base, '../R1-014B-015-016-AC-development-approval.md'),
    );
    expect(hash(ownerRecord)).toBe(
      'cd79b43648bfa98a3ecd7a0ec0ba0f70594fb988e26ef0403d2947ec3e77c801',
    );
    expect(manifest.ownerApprovalRecordSha256).toBe(hash(ownerRecord));
    const raw = gunzipSync(archive);
    expect(raw.length).toBe(101023);
    expect(hash(raw)).toBe(
      'de8b3660ba80df5cdede4c08dfd391a69ab32632e1fba8612820d72c50994ca6',
    );
    expect(manifest.ownerApprovedDraftSha256).toBe(hash(raw));
    expect(Object.keys(manifest.contractSha256).sort()).toEqual([
      stem + '-data-model.md',
      stem + '-policy.json',
      stem + '.openapi.json',
    ]);
    const api = JSON.parse(
      readFileSync(resolve(base, stem + '.openapi.json'), 'utf8'),
    ) as {
      components: {
        schemas: Record<
          string,
          { required?: string[]; properties?: Record<string, unknown> }
        >;
      };
    };
    for (const n of ['CoveragePortion', 'ConfirmedPortion', 'BoundPortion']) {
      expect(api.components.schemas[n]?.properties).toHaveProperty(
        'conversion',
      );
      expect(api.components.schemas[n]?.required).not.toContain('conversion');
    }
    for (const [name, sha] of Object.entries(manifest.contractSha256))
      expect(hash(readFileSync(resolve(base, name)))).toBe(sha);
  });
});
