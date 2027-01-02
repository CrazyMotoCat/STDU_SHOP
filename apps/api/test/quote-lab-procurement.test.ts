import { describe, expect, it } from 'vitest';
import {
  isEligibleLabProcurementObservation,
  LabProcurementError,
  listLabProcurementOffers,
  resolveLabProcurement,
  selectLabProcurement,
  type LabProcurementContext,
  type LabProcurementSelection,
} from '../src/quote-lab/procurement.js';
import { calculateSyntheticRationalLine } from '../src/pricing/synthetic-rational-costing.js';

const AT = '2027-01-02T03:04:05.000Z';
const FIRST = '2020-01-01T00:00:00.000Z';
const LAST = '2099-12-31T23:59:59.999Z';
const END = '2100-01-01T00:00:00.000Z';
const context = (
  overrides: Partial<LabProcurementContext> = {},
): LabProcurementContext => ({
  inquiryId: 'lab-inquiry-1',
  technicalRevisionId: 'lab-technical-revision-1',
  occurrenceId: 'line-1',
  quantity: '2',
  unit: 'шт.',
  sellerId: 'seller-a',
  sellerProfileVersion: 'seller-a-v1',
  actor: { role: 'MANAGER', id: 'manager-1' },
  at: AT,
  ...overrides,
});
const choice = (tag = 'a', amount = '50') => ({
  offerRevisionId: 'lab-offer-' + tag + '-' + amount + '-r1',
  reason: 'Учебный ручной выбор подтверждённой стоимости.',
});
const make = () => selectLabProcurement(choice(), context());
function denied(code: LabProcurementError['code'], attempt: () => unknown) {
  let error: unknown;
  try {
    attempt();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(LabProcurementError);
  expect(error).toMatchObject({
    name: 'LabProcurementError',
    code,
    message: code,
  });
}

describe('M5-owned fictional procurement: explicit server-side choices, never an M4 input', () => {
  it('lists two permitted candidates per known selling profile without selecting or leaking internals', () => {
    const left = listLabProcurementOffers('seller-a');
    expect(left).toEqual([
      {
        offerRevisionId: 'lab-offer-a-50-r1',
        label: 'Учебный источник 1',
        unitPrice: '50',
        unit: 'шт.',
        currency: 'DST',
      },
      {
        offerRevisionId: 'lab-offer-a-60-r1',
        label: 'Учебный источник 2',
        unitPrice: '60',
        unit: 'шт.',
        currency: 'DST',
      },
    ]);
    expect(
      listLabProcurementOffers('seller-b').map((s) => s.offerRevisionId),
    ).toEqual(['lab-offer-b-50-r1', 'lab-offer-b-60-r1']);
    expect(listLabProcurementOffers('unconfigured')).toEqual([]);
    left[0]!.unitPrice = '1';
    expect(listLabProcurementOffers('seller-a')[0]!.unitPrice).toBe('50');
  });
  it.each([
    ['a', '50', '100', '125.00', '25.00', '150.00'],
    ['a', '60', '120', '150.00', '30.00', '180.00'],
    ['b', '50', '100', '150.00', '15.00', '165.00'],
    ['b', '60', '120', '180.00', '18.00', '198.00'],
  ])(
    'explicit %s %s source drives exact cost %s and stable sales arithmetic',
    (tag, price, cost, base, component, total) => {
      const seller = 'seller-' + tag;
      const c = context({
        sellerId: seller,
        sellerProfileVersion: seller + '-v1',
      });
      const receipt = selectLabProcurement(choice(tag, price), c);
      expect(receipt.targetCostMinor).toBe(cost + '00');
      expect(receipt.exact.originalQuantity).toEqual({
        numerator: '2',
        denominator: '1',
      });
      expect(receipt.exact.targetExtension).toEqual({
        numerator: cost,
        denominator: '1',
      });
      expect(receipt.exact.requiredPriceUnits).toEqual(
        receipt.exact.billedPriceUnits,
      );
      expect(receipt.exact.fxRatio).toEqual({
        numerator: '1',
        denominator: '1',
      });
      expect(receipt.source.supplierId).not.toBe(c.sellerId);
      expect(receipt.selectedBy).toBe(c.actor.id);
      expect(receipt.reason).toBe(choice().reason);
      const resolved = resolveLabProcurement(
        JSON.parse(JSON.stringify(receipt)),
        c,
      );
      expect(resolved.contribution.kind).toBe('PROCUREMENT');
      expect(resolved.contribution.economicContributionRef).toBe('line-1');
      const result = calculateSyntheticRationalLine({
        salesLineRef: 'line-1',
        saleQuantity: '2',
        saleUnit: 'шт.',
        costs: [resolved.contribution],
        profile: {
          versionRef: c.sellerProfileVersion,
          currency: { kind: 'SYNTHETIC_KNOWN', code: 'DST' },
          basisPolicyRef: 'lab-basis-v1',
          scale: 2,
          roundingMode: 'HALF_UP',
          treatment: {
            kind: 'SYNTHETIC_ADDED',
            versionRef: 'lab-tax-' + seller,
            rate: tag === 'a' ? '0.2' : '0.1',
          },
        },
        price: {
          kind: 'MARKUP',
          versionRef: 'lab-markup-' + seller,
          fraction: tag === 'a' ? '0.25' : '0.5',
        },
        discounts: [],
        marginPolicy: { versionRef: 'lab-margin-v1', minimum: '0.1' },
      });
      expect({
        base: result.base,
        component: result.component,
        total: result.total,
        margin: result.margin.state,
      }).toEqual({ base, component, total, margin: 'PASS' });
    },
  );
  it.each([
    null,
    [],
    {},
    { offerRevisionId: 'lab-offer-a-50-r1' },
    { ...choice(), reason: '' },
    { ...choice(), reason: '  ' },
    { ...choice(), reason: 'a'.repeat(257) },
    { ...choice(), reason: 'alpha\u0000beta' },
    {
      ...choice(),
      offerRevisionId: ['lab-offer-a-50-r1', 'lab-offer-a-60-r1'],
    },
    { ...choice(), price: '0.01' },
    { ...choice(), costMinor: '1' },
    { ...choice(), ready: true },
    { ...choice(), actor: { role: 'MANAGER', id: 'other' } },
    { ...choice(), eligibleForQuote: true },
    {
      kind: 'SINGLE_EXTRACTION_RUN',
      eligibleForQuote: false,
      wholeInquiryCoverage: 'NOT_ESTABLISHED',
    },
    { ...choice(), inquiryId: 'external-inquiry' },
    { ...choice(), current: true },
    { ...choice(), [Symbol('extra')]: 1 },
    Object.create(choice()) as unknown,
  ])('rejects malformed or caller-injected commercial facts (%#)', (input) => {
    denied('INVALID_INPUT', () => selectLabProcurement(input, context()));
  });
  it.each([
    { sellerId: 'other' },
    { sellerId: 'seller-b', sellerProfileVersion: 'seller-b-v1' },
    { sellerProfileVersion: 'seller-a-v2' },
    { inquiryId: 'wrong-inquiry' },
    { technicalRevisionId: 'lab-technical-revision-2' },
    { occurrenceId: 'line-2' },
    { unit: 'уп.' },
    { quantity: '3' },
    { quantity: '2.0' },
    { quantity: '1.5' },
  ])(
    'rejects stale/cross-subject selection and resolution (%#)',
    (override) => {
      denied('CONFLICT', () =>
        selectLabProcurement(choice(), context(override)),
      );
      denied('CONFLICT', () =>
        resolveLabProcurement(make(), context(override)),
      );
    },
  );
  it('rejects the preserved DST 40 revision of the same supplier offer despite an otherwise eligible observation', () => {
    const current = make();
    const previous = {
      ...current.source,
      offerRevisionId: 'lab-offer-a-50-r0',
      unitPrice: '40',
    };
    expect(previous.currentRevisionId).toBe('lab-offer-a-50-r1');
    expect(
      isEligibleLabProcurementObservation(
        [previous, current.source],
        previous.offerRevisionId,
        context(),
      ),
    ).toBe(false);
    expect(
      isEligibleLabProcurementObservation(
        [previous, current.source],
        current.offerRevisionId,
        context(),
      ),
    ).toBe(true);
    expect(
      listLabProcurementOffers('seller-a').map((x) => x.offerRevisionId),
    ).not.toContain(previous.offerRevisionId);
    denied('CONFLICT', () =>
      selectLabProcurement(
        { ...choice(), offerRevisionId: previous.offerRevisionId },
        context(),
      ),
    );
    expect(current.source.unitPrice).toBe('50');
  });
  it('does not silently select a candidate for an unknown/old ID', () => {
    for (const id of [
      'lab-offer-a-50',
      'lab-offer-a-50-r0',
      'unrelated',
      'lab-offer-b-60-r1',
    ]) {
      denied('CONFLICT', () =>
        selectLabProcurement({ ...choice(), offerRevisionId: id }, context()),
      );
    }
  });
  it('requires an authenticated manager identity in trusted context, independently from an engineer signoff', () => {
    for (const actor of [
      { role: 'ENGINEER', id: 'e' },
      { role: 'MANAGER', id: '' },
      { role: 'MANAGER', id: 'bad\nname' },
      null,
    ]) {
      const c = context({ actor: actor as LabProcurementContext['actor'] });
      denied('FORBIDDEN', () => selectLabProcurement(choice(), c));
      denied('FORBIDDEN', () => resolveLabProcurement(make(), c));
    }
  });
  it('compares explicit observed/expiry at exact inclusive/exclusive boundaries; historic quote replay is separate', () => {
    const r = selectLabProcurement(choice(), context({ at: FIRST }));
    expect(
      resolveLabProcurement(r, context({ at: LAST })).targetCostMinor,
    ).toBe('10000');
    denied('CONFLICT', () => resolveLabProcurement(r, context({ at: END })));
    for (const at of ['2019-12-31T23:59:59.999Z', END]) {
      denied('CONFLICT', () => selectLabProcurement(choice(), context({ at })));
    }
    denied('CONFLICT', () =>
      resolveLabProcurement(
        make(),
        context({ at: '2027-01-02T03:04:04.999Z' }),
      ),
    );
    expect(
      resolveLabProcurement(
        make(),
        context({ actor: { role: 'MANAGER', id: 'other-manager' } }),
      ).targetCostMinor,
    ).toBe('10000');
  });
  it.each([
    '',
    '2027-02-29T00:00:00Z',
    '2028-02-29T00:00:60Z',
    '2027-01-01',
    '2027-01-01T00:00:00',
    '2027-01-01T00:00:00.1234Z',
    AT + '\n',
  ])('rejects invalid or overprecision lab clock: %s', (at) => {
    denied('INVALID_INPUT', () =>
      selectLabProcurement(choice(), context({ at })),
    );
  });
  it('revalidates every economic and identity detail against current closed observations, even after serialization', () => {
    const r = make();
    for (const mutate of [
      (x: LabProcurementSelection) => {
        x.targetCostMinor = '1';
      },
      (x: LabProcurementSelection) => {
        x.source.unitPrice = '0.1';
      },
      (x: LabProcurementSelection) => {
        x.source.expiresAt = LAST;
      },
      (x: LabProcurementSelection) => {
        x.source.supplierRevisionId = 'old';
      },
      (x: LabProcurementSelection) => {
        x.offerRevisionId = 'lab-offer-a-60-r1';
      },
      (x: LabProcurementSelection) => {
        x.amountEvidenceRef = 'forged';
      },
      (x: LabProcurementSelection) => {
        x.exact = structuredClone(
          selectLabProcurement(choice('a', '60'), context()).exact,
        );
      },
      (x: LabProcurementSelection) => {
        Object.assign(x, { ready: true });
      },
    ]) {
      const changed: LabProcurementSelection = JSON.parse(JSON.stringify(r));
      mutate(changed);
      denied('CONFLICT', () => resolveLabProcurement(changed, context()));
    }
    const a = resolveLabProcurement(r, context());
    expect(a.contribution).not.toBe(r.contribution);
    expect(r).toEqual(make());
  });
});

describe('read-only source observations cannot create M5 financial authority', () => {
  const r = make();
  const s = r.source;
  const obs = (rows: (typeof s)[]) =>
    isEligibleLabProcurementObservation(rows, r.offerRevisionId, context());
  it('requires one current exact product, supplier, offer, match, price and explicit basis', () => {
    expect(obs([s])).toBe(true);
    for (const rows of [
      [],
      [s, s],
      [{ ...s, offerRevisionId: 'revision-other' }],
      [{ ...s, currentRevisionId: 'new' }],
      [{ ...s, matchState: 'PENDING' as const }],
      [{ ...s, supplierActive: false }],
      [{ ...s, offerActive: false }],
      [{ ...s, currentMatchId: null }],
      [{ ...s, currentMatchId: 'other-approved-link' }],
      [{ ...s, productRevisionId: 'wrong-revision' }],
      [{ ...s, unitPrice: null }],
      [{ ...s, unitPrice: '0' }],
      [{ ...s, unitPrice: '1.00' }],
      [{ ...s, unitPrice: '2e3' }],
      [{ ...s, unitPrice: '9'.repeat(65) }],
      [{ ...s, priceUnit: null }],
      [{ ...s, priceUnit: 'уп.' }],
      [{ ...s, currency: 'ZZZ' }],
      [{ ...s, sourceBasis: null }],
      [{ ...s, observedAt: null }],
      [{ ...s, expiresAt: null }],
      [{ ...s, expiresAt: AT }],
      [{ ...s, observedAt: END }],
      [{ ...s, observedAt: 'bad' }],
    ]) {
      expect(obs(rows)).toBe(false);
    }
    // This non-authoritative predicate is not a constructor. Mutating a detached
    // snapshot or preview can never alter an existing source or mint a new offer.
    const preview = { ...s, unitPrice: '1' };
    expect(obs([preview])).toBe(true);
    expect(selectLabProcurement(choice(), context()).source.unitPrice).toBe(
      '50',
    );
  });
});
