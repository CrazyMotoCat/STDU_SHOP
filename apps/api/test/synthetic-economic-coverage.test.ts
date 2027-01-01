import { describe, expect, it } from 'vitest';
import {
  validateSyntheticEconomicCoverage as validate,
  SyntheticEconomicCoverageError,
  type CoveragePortion,
  type PositiveRatio,
  type SyntheticConfirmedPortion,
  type SyntheticCoverageInput,
  type SyntheticSalesLine,
  type SyntheticSellableContribution,
} from '../src/pricing/synthetic-economic-coverage.js';

const r = (numerator: string, denominator = '1'): PositiveRatio => ({
  numerator,
  denominator,
});
const evidence = {
  coverageEvidenceRef: 'synthetic-evidence',
  confirmedBy: 'synthetic-person',
  confirmedAt: '2026-01-02T03:04:05.123456Z',
};
function part(
  contributionRef: string,
  salesLineRef: string,
  numerator: string,
  start = r('0'),
  options: Partial<SyntheticConfirmedPortion> = {},
): SyntheticConfirmedPortion {
  return {
    ...evidence,
    portionRef: 'portion-' + contributionRef + '-' + salesLineRef,
    contributionRef,
    exactQuantity: r(numerator),
    confirmedUnit: 'piece',
    treatment: 'DIRECT_PRICED',
    salesLineRef,
    startQuantity: start,
    ...options,
  };
}

function contribution(
  sellableContributionRef: string,
  quantity: string,
  sourceOccurrenceRefs: string[],
  confirmedPortions: SyntheticConfirmedPortion[],
  options: Partial<SyntheticSellableContribution> = {},
): SyntheticSellableContribution {
  return {
    sellableContributionRef,
    economicOccurrenceRef: 'economic-' + sellableContributionRef,
    kind: 'MATERIAL',
    sourceOccurrenceRefs,
    exactQuantity: r(quantity),
    confirmedUnit: 'piece',
    confirmedPortions,
    ...options,
  };
}

function line(
  salesLineRef: string,
  saleQuantity: string,
  sourceOccurrenceRefs: string[],
  options: Partial<SyntheticSalesLine> = {},
): SyntheticSalesLine {
  return {
    salesLineRef,
    sectionRef: 'section-' + salesLineRef,
    sourceOccurrenceRefs,
    saleQuantity,
    saleUnit: 'piece',
    kind: 'DIRECT',
    ...options,
  };
}

function planPortion(partition: SyntheticConfirmedPortion): CoveragePortion {
  const { startQuantity, ...portion } = partition;
  void startQuantity;
  return portion;
}

function fixture(
  contributions: SyntheticSellableContribution[],
  salesLines: SyntheticSalesLine[],
): SyntheticCoverageInput {
  const origins = new Map<string, Set<string>>();
  const sections = new Map<string, string[]>();
  for (const contribution of contributions)
    for (const origin of contribution.sourceOccurrenceRefs) {
      if (!origins.has(origin)) origins.set(origin, new Set());
      origins.get(origin)!.add(contribution.sellableContributionRef);
    }
  for (const line of salesLines) {
    if (!sections.has(line.sectionRef)) sections.set(line.sectionRef, []);
    sections.get(line.sectionRef)!.push(line.salesLineRef);
  }
  return {
    basis: {
      draftVersionRef: 'synthetic-draft-1',
      technicalBasisRef: 'synthetic-basis-1',
      technicalOccurrences: [...origins].map(([occurrenceRef, refs]) => ({
        occurrenceRef,
        sellableContributionRefs: [...refs],
      })),
      contributions,
    },
    commercialCoveragePlan: {
      draftVersionRef: 'synthetic-draft-1',
      technicalBasisRef: 'synthetic-basis-1',
      portions: contributions.flatMap((c) =>
        c.confirmedPortions.map(planPortion),
      ),
    },
    salesLines,
    sections: [...sections].map(([sectionRef, salesLineRefs]) => ({
      sectionRef,
      salesLineRefs,
    })),
    quoteGroups: [...sections].map(([sectionRef]) => ({
      quoteGroupRef: 'group-' + sectionRef,
      sectionRefs: [sectionRef],
    })),
    projections: [
      {
        projectionRef: 'detailed',
        salesLineRefs: salesLines.map((l) => l.salesLineRef),
      },
      {
        projectionRef: 'summary',
        salesLineRefs: salesLines.map((l) => l.salesLineRef),
      },
    ],
  };
}

function independent() {
  const material = contribution(
    'material',
    '10',
    ['shared-origin'],
    [part('material', 'equipment', '10')],
  );
  const work = contribution(
    'work',
    '1',
    ['shared-origin'],
    [part('work', 'labour', '1')],
    { kind: 'WORK' },
  );
  return fixture(
    [material, work],
    [
      line('equipment', '10', ['shared-origin']),
      line('labour', '1', ['shared-origin']),
    ],
  );
}

function split() {
  // Reverse the trusted partition order: logical disjointness is independent
  // of ordering. Plan references are still unique and exact.
  const material = contribution(
    'material',
    '10',
    ['one-origin'],
    [part('material', 'six', '6', r('4')), part('material', 'four', '4')],
  );
  return fixture(
    [material],
    [line('four', '4', ['one-origin']), line('six', '6', ['one-origin'])],
  );
}

function bundled() {
  const finished = contribution(
    'cabinet',
    '2',
    ['cabinet-origin'],
    [part('cabinet', 'bundle', '2')],
    { kind: 'FINISHED_PRODUCT' },
  );
  const component = contribution(
    'breaker',
    '10',
    ['component-origin'],
    [
      part('breaker', 'bundle', '10', r('0'), {
        treatment: 'INCLUDED_IN_BUNDLE',
      }),
    ],
  );
  const labour = contribution(
    'assembly',
    '3',
    ['labour-origin'],
    [
      part('assembly', 'bundle', '3', r('0'), {
        treatment: 'INCLUDED_IN_BUNDLE',
      }),
    ],
    { kind: 'WORK' },
  );
  return fixture(
    [finished, component, labour],
    [
      line(
        'bundle',
        '2',
        ['cabinet-origin', 'component-origin', 'labour-origin'],
        { kind: 'BUNDLE' },
      ),
    ],
  );
}

function rejects(
  value: SyntheticCoverageInput,
  code: SyntheticEconomicCoverageError['code'] = 'SALES_LINE_COVERAGE_MISMATCH',
): void {
  expect(() => validate(value)).toThrow(SyntheticEconomicCoverageError);
  try {
    validate(value);
  } catch (error) {
    expect(error).toMatchObject({ code });
    return;
  }
  throw new Error('Expected rejection');
}

function withPortions(
  input: SyntheticCoverageInput,
  portions: CoveragePortion[],
): SyntheticCoverageInput {
  return {
    ...input,
    commercialCoveragePlan: { ...input.commercialCoveragePlan, portions },
  };
}

describe('R1-014B draft.2 synthetic economic coverage', () => {
  it('accepts distinct genuine material and labour with shared technical provenance; summaries are projections only', () => {
    const input = independent();
    const before = JSON.stringify(input);
    const result = validate(input);
    expect(result.coveredContributionRefs).toEqual(['material', 'work']);
    expect(result.additiveSalesLineRefs).toEqual(['equipment', 'labour']);
    expect(result.quoteGroups.map((group) => group.salesLineRefs)).toEqual([
      ['equipment'],
      ['labour'],
    ]);
    expect(
      result.projections.map((projection) => projection.salesLineRefs),
    ).toEqual([
      ['equipment', 'labour'],
      ['equipment', 'labour'],
    ]);
    expect(JSON.stringify(input)).toBe(before);
    expect(Object.isFrozen(result.additiveSalesLineRefs)).toBe(true);
    expect(Object.isFrozen(result.sections[0]!.salesLineRefs)).toBe(true);
    expect(Object.isFrozen(result.projections[0])).toBe(true);
  });

  it('accepts independently confirmed disjoint 4+6 direct portions of the same original 10', () => {
    const result = validate(split());
    expect(result.coveredContributionRefs).toEqual(['material']);
    expect(result.additiveSalesLineRefs).toEqual(['four', 'six']);
  });

  it('accepts components and labour within a confirmed bundle without turning their quantity into cabinet price quantity', () => {
    const result = validate(bundled());
    expect(result.coveredContributionRefs).toEqual([
      'cabinet',
      'breaker',
      'assembly',
    ]);
    expect(result.additiveSalesLineRefs).toEqual(['bundle']);
  });

  it('accepts a specifically confirmed disjoint remainder included in a bundle and separate direct portion', () => {
    const cabinet = contribution(
      'cabinet',
      '1',
      ['cabinet-origin'],
      [part('cabinet', 'bundle', '1')],
      { kind: 'FINISHED_PRODUCT' },
    );
    const material = contribution(
      'material',
      '10',
      ['material-origin'],
      [
        part('material', 'direct', '4'),
        part('material', 'bundle', '6', r('4'), {
          treatment: 'INCLUDED_IN_BUNDLE',
        }),
      ],
    );
    expect(
      validate(
        fixture(
          [cabinet, material],
          [
            line('bundle', '1', ['cabinet-origin', 'material-origin'], {
              kind: 'BUNDLE',
            }),
            line('direct', '4', ['material-origin']),
          ],
        ),
      ).additiveSalesLineRefs,
    ).toEqual(['bundle', 'direct']);
  });

  it('supports exact rational thirds with explicit independently confirmed directed unit conversion', () => {
    const conversion = {
      ...evidence,
      saleUnit: 'bundle-unit',
      saleUnitsPerConfirmedUnit: r('3'),
    };
    const material = contribution(
      'material',
      '1',
      ['one'],
      [
        part('material', 'third', '1', r('0'), {
          exactQuantity: r('1', '3'),
          conversion,
        }),
        part('material', 'two-thirds', '1', r('1', '3'), {
          exactQuantity: r('2', '3'),
          conversion,
        }),
      ],
    );
    const result = validate(
      fixture(
        [material],
        [
          line('third', '1', ['one'], { saleUnit: 'bundle-unit' }),
          line('two-thirds', '2', ['one'], { saleUnit: 'bundle-unit' }),
        ],
      ),
    );
    expect(result.additiveSalesLineRefs).toEqual(['third', 'two-thirds']);
  });

  it('does not equate repeated source references or identical-looking products with economic identity', () => {
    const c1 = contribution(
      'real-one',
      '1',
      ['one'],
      [part('real-one', 'line-1', '1')],
    );
    const c2 = contribution(
      'real-two',
      '1',
      ['two'],
      [part('real-two', 'line-2', '1')],
    );
    const input = fixture(
      [c1, c2],
      [line('line-1', '1', ['one']), line('line-2', '1', ['two'])],
    );
    expect(validate(input).additiveSalesLineRefs).toHaveLength(2);
    rejects(
      fixture(
        [c1, { ...c2, economicOccurrenceRef: c1.economicOccurrenceRef }],
        input.salesLines.slice(),
      ),
    );
  });

  it('rejects a fabricated new contribution ref with no independent basis or missing origin', () => {
    const input = independent();
    const forged = {
      ...input.commercialCoveragePlan.portions[0]!,
      contributionRef: 'fabricated',
    };
    rejects(
      withPortions(input, [
        forged,
        ...input.commercialCoveragePlan.portions.slice(1),
      ]),
    );
    rejects({
      ...input,
      basis: {
        ...input.basis,
        technicalOccurrences: [
          {
            occurrenceRef: 'shared-origin',
            sellableContributionRefs: ['material'],
          },
        ],
      },
    });
    rejects({
      ...input,
      basis: {
        ...input.basis,
        technicalOccurrences: [
          ...input.basis.technicalOccurrences,
          { occurrenceRef: 'unresolved-origin', sellableContributionRefs: [] },
        ],
      },
    });
  });

  it('rejects duplicate or omitted contribution identity in the basis', () => {
    const input = independent();
    rejects({
      ...input,
      basis: {
        ...input.basis,
        contributions: [
          input.basis.contributions[0]!,
          input.basis.contributions[0]!,
        ],
      },
    });
    rejects({
      ...input,
      basis: { ...input.basis, contributions: [input.basis.contributions[0]!] },
    });
  });

  it.each(['0', '3', '5', '11'])(
    'rejects non-disjoint or non-covering trusted partition placement at %s even with total 4+6',
    (start) => {
      const p = part('material', 'six', '6', r(start));
      const material = contribution(
        'material',
        '10',
        ['one'],
        [part('material', 'four', '4'), p],
      );
      rejects(
        fixture(
          [material],
          [line('four', '4', ['one']), line('six', '6', ['one'])],
        ),
      );
    },
  );

  it('rejects trusted partition totals too small or large even with contiguous unique portions', () => {
    for (const qty of ['9', '11']) {
      const material = contribution(
        'material',
        '10',
        ['one'],
        [part('material', 'line', qty)],
      );
      rejects(fixture([material], [line('line', qty, ['one'])]));
    }
  });

  it('rejects the same original contribution fully direct-priced again after bundle inclusion even with a new sales line ref', () => {
    const input = bundled();
    const component = input.basis.contributions[1]!;
    const duplicate = part('breaker', 'new-direct', '10');
    const contributions = input.basis.contributions.map((candidate) =>
      candidate.sellableContributionRef === component.sellableContributionRef
        ? {
            ...candidate,
            confirmedPortions: [...candidate.confirmedPortions, duplicate],
          }
        : candidate,
    );
    rejects(
      fixture(contributions, [
        ...input.salesLines,
        line('new-direct', '10', ['component-origin']),
      ]),
    );
    rejects(
      withPortions(input, [
        ...input.commercialCoveragePlan.portions,
        planPortion(duplicate),
      ]),
    );
  });

  it('rejects duplicate portion ref, missing portion, or invented confirmation', () => {
    const input = split();
    const first = input.commercialCoveragePlan.portions[0]!;
    const second = input.commercialCoveragePlan.portions[1]!;
    rejects(withPortions(input, [first, first]));
    rejects(withPortions(input, [first]));
    rejects(withPortions(input, [{ ...first, portionRef: 'new-id' }, second]));
    rejects(
      withPortions(input, [
        { ...first, coverageEvidenceRef: 'other-evidence' },
        second,
      ]),
    );
    rejects(
      withPortions(input, [
        { ...first, confirmedBy: 'different-person' },
        second,
      ]),
    );
    rejects(
      withPortions(input, [
        { ...first, confirmedAt: '2026-01-02T03:04:05.123457Z' },
        second,
      ]),
    );
    rejects(
      withPortions(input, [
        { ...first, salesLineRef: second.salesLineRef },
        second,
      ]),
    );
    rejects(withPortions(input, [{ ...first, exactQuantity: r('5') }, second]));
  });

  it('rejects a receipt bound to a different draft or technical basis', () => {
    const input = independent();
    rejects({
      ...input,
      commercialCoveragePlan: {
        ...input.commercialCoveragePlan,
        draftVersionRef: 'other-draft',
      },
    });
    rejects({
      ...input,
      commercialCoveragePlan: {
        ...input.commercialCoveragePlan,
        technicalBasisRef: 'other-basis',
      },
    });
  });

  it('rejects missing direct quantity evidence, implicit conversion, wrong direction and inconsistent converted quantity', () => {
    const input = split();
    rejects({
      ...input,
      salesLines: [
        { ...input.salesLines[0]!, saleQuantity: '5' },
        input.salesLines[1]!,
      ],
    });
    rejects({
      ...input,
      salesLines: [
        { ...input.salesLines[0]!, saleUnit: 'box' },
        input.salesLines[1]!,
      ],
    });
    const p = part('material', 'box', '10', r('0'), {
      conversion: {
        ...evidence,
        saleUnit: 'box',
        saleUnitsPerConfirmedUnit: r('1', '2'),
      },
    });
    const explicit = fixture(
      [contribution('material', '10', ['one'], [p])],
      [line('box', '5', ['one'], { saleUnit: 'box' })],
    );
    expect(validate(explicit).additiveSalesLineRefs).toEqual(['box']);
    rejects(
      withPortions(explicit, [
        {
          ...explicit.commercialCoveragePlan.portions[0]!,
          conversion: {
            ...p.conversion!,
            saleUnitsPerConfirmedUnit: r('2'),
          },
        },
      ]),
    );
    rejects({
      ...explicit,
      salesLines: [line('box', '20', ['one'], { saleUnit: 'box' })],
    });
  });

  it('rejects component-only billed rows and included portions outside a confirmed bundle', () => {
    const c = contribution(
      'component',
      '10',
      ['one'],
      [
        part('component', 'line', '10', r('0'), {
          treatment: 'INCLUDED_IN_BUNDLE',
        }),
      ],
    );
    rejects(fixture([c], [line('line', '1', ['one'], { kind: 'BUNDLE' })]));
    rejects(fixture([c], [line('line', '10', ['one'])]));
    const input = bundled();
    rejects({
      ...input,
      salesLines: [{ ...input.salesLines[0]!, kind: 'DIRECT' }],
    });
  });

  it('rejects a priced line with no independent coverage and inaccurate source provenance', () => {
    const input = independent();
    rejects(
      fixture(input.basis.contributions.slice(), [
        ...input.salesLines,
        line('extra', '1', ['shared-origin']),
      ]),
    );
    rejects({
      ...input,
      salesLines: [
        { ...input.salesLines[0]!, sourceOccurrenceRefs: ['wrong'] },
        input.salesLines[1]!,
      ],
    });
  });

  it('rejects duplicate, missing and crossed sections/groups, preserving non-additive repeated projections', () => {
    const input = split();
    const [a, b] = input.sections;
    const [groupA, groupB] = input.quoteGroups;
    rejects({
      ...input,
      sections: [{ ...a!, salesLineRefs: ['four', 'six'] }, b!],
    });
    rejects({ ...input, sections: [a!] });
    rejects({ ...input, sections: [a!, a!] });
    rejects({
      ...input,
      quoteGroups: [
        { ...groupA!, sectionRefs: [a!.sectionRef, b!.sectionRef] },
        groupB!,
      ],
    });
    rejects({ ...input, quoteGroups: [groupA!] });
    rejects({
      ...input,
      projections: [
        { projectionRef: 'detailed', salesLineRefs: ['four', 'four'] },
        input.projections[1]!,
      ],
    });
    rejects({
      ...input,
      projections: [{ projectionRef: 'new', salesLineRefs: ['phantom'] }],
    });
    expect(
      validate({
        ...input,
        projections: [
          ...input.projections,
          { projectionRef: 'mixed', salesLineRefs: ['six', 'four'] },
        ],
      }).additiveSalesLineRefs,
    ).toEqual(['four', 'six']);
  });

  it.each([
    r('0'),
    r('-1'),
    r('01'),
    r('10', '0'),
    r('10', '2'),
    r('1', '01'),
    r('1e3'),
    r('1\n'),
  ])('rejects noncanonical or nonpositive rationals %o', (exactQuantity) => {
    const input = split();
    rejects(
      withPortions(input, [
        { ...input.commercialCoveragePlan.portions[0]!, exactQuantity },
        input.commercialCoveragePlan.portions[1]!,
      ]),
    );
  });

  it.each(['0', '01', '4.0', '+4', '4e0', '4\n'])(
    'rejects invalid sale quantity %s',
    (saleQuantity) => {
      const input = split();
      rejects({
        ...input,
        salesLines: [
          { ...input.salesLines[0]!, saleQuantity },
          input.salesLines[1]!,
        ],
      });
    },
  );

  it('rejects invalid confirmation UTC date and unrepresentable rational size', () => {
    const input = split();
    rejects(
      withPortions(input, [
        {
          ...input.commercialCoveragePlan.portions[0]!,
          confirmedAt: '2026-02-30T00:00:00Z',
        },
        input.commercialCoveragePlan.portions[1]!,
      ]),
    );
    rejects(
      withPortions(input, [
        {
          ...input.commercialCoveragePlan.portions[0]!,
          exactQuantity: r('9'.repeat(4097)),
        },
        input.commercialCoveragePlan.portions[1]!,
      ]),
      'ARITHMETIC_LIMIT',
    );
  });

  it('does not silently round or truncate an intermediate rational beyond the approved bound', () => {
    const d1 = '1' + '0'.repeat(4095);
    const d2 = '9'.repeat(4096);
    const first = part('material', 'first', '1', r('0'), {
      exactQuantity: r('1', d1),
    });
    const second = part('material', 'second', '1', r('1', d1), {
      exactQuantity: r('1', d2),
    });
    rejects(
      fixture(
        [contribution('material', '1', ['one'], [first, second])],
        [line('first', '1', ['one']), line('second', '1', ['one'])],
      ),
      'ARITHMETIC_LIMIT',
    );
  });

  it('accepts 10,000 independent occurrences without creating a repeated monetary row, rejects 10,001', () => {
    const contributions: SyntheticSellableContribution[] = [];
    const lines: SyntheticSalesLine[] = [];
    for (let i = 0; i < 10_000; i++) {
      const c = 'c-' + i;
      const l = 'l-' + i;
      const o = 'o-' + i;
      contributions.push(contribution(c, '1', [o], [part(c, l, '1')]));
      lines.push(line(l, '1', [o], { sectionRef: 'all' }));
    }
    const input = fixture(contributions, lines);
    const result = validate(input);
    expect(result.additiveSalesLineRefs).toHaveLength(10_000);
    expect(result.quoteGroups[0]!.salesLineRefs).toEqual(
      result.additiveSalesLineRefs,
    );
    expect(result.projections[1]!.salesLineRefs).toEqual(
      result.additiveSalesLineRefs,
    );
    rejects(
      { ...input, salesLines: [...lines, line('extra', '1', ['o-0'])] },
      'ARITHMETIC_LIMIT',
    );
  });
});
