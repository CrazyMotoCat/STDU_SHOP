/**
 * R1-014B draft.2 §5.3/7.2, SYNTHETIC coverage only.
 *
 * The fixture basis and its partition witnesses are a separate input from the
 * proposed sales plan. They model already confirmed identities/portions;
 * creating strings in a sales plan does not create an economic contribution.
 * This module cannot establish real technical identity, worker authority,
 * approval provenance or permission. No M4 handoff, financial data, API,
 * persistence, actual price/tax/margin calculation or production use.
 */
export type ExactNonNegative = Readonly<{
  numerator: string;
  denominator: string;
}>;
export type PositiveRatio = ExactNonNegative;

type Confirmation = Readonly<{
  coverageEvidenceRef: string;
  confirmedBy: string;
  confirmedAt: string;
}>;

export type CoveragePortion = Readonly<
  Confirmation & {
    portionRef: string;
    contributionRef: string;
    exactQuantity: PositiveRatio;
    confirmedUnit: string;
    treatment: 'DIRECT_PRICED' | 'INCLUDED_IN_BUNDLE';
    salesLineRef: string;
    // Explicit, directed sale quantity per one confirmed contribution unit.
    // The independently supplied fixture partition must declare the same factor.
    conversion?: Readonly<
      Confirmation & {
        saleUnit: string;
        saleUnitsPerConfirmedUnit: PositiveRatio;
      }
    >;
  }
>;

// Coordinates are only a fixture accounting partition in the confirmed unit,
// not physical serial numbers or a proposal for a live M4 interface.
export type SyntheticConfirmedPortion = Readonly<
  CoveragePortion & { startQuantity: ExactNonNegative }
>;

export type SyntheticSellableContribution = Readonly<{
  sellableContributionRef: string;
  // Stable economic source identity supplied by the independent fixture basis.
  // Distinct material and labour may share technical occurrence refs.
  economicOccurrenceRef: string;
  kind: 'MATERIAL' | 'FINISHED_PRODUCT' | 'WORK' | 'SERVICE';
  sourceOccurrenceRefs: readonly string[];
  exactQuantity: PositiveRatio;
  confirmedUnit: string;
  confirmedPortions: readonly SyntheticConfirmedPortion[];
}>;

export type SyntheticCommercialBasis = Readonly<{
  draftVersionRef: string;
  technicalBasisRef: string;
  // The independent fixture enumerates all expected sellable origins. Genuine
  // exclusions must already have been made outside this calculator.
  technicalOccurrences: readonly Readonly<{
    occurrenceRef: string;
    sellableContributionRefs: readonly string[];
  }>[];
  contributions: readonly SyntheticSellableContribution[];
}>;

export type SyntheticSalesLine = Readonly<{
  salesLineRef: string;
  sectionRef: string;
  sourceOccurrenceRefs: readonly string[];
  saleQuantity: string;
  saleUnit: string;
  kind: 'DIRECT' | 'BUNDLE';
}>;

type LineRefs = Readonly<{ salesLineRefs: readonly string[] }>;
export type SyntheticCoverageInput = Readonly<{
  basis: SyntheticCommercialBasis;
  commercialCoveragePlan: Readonly<{
    draftVersionRef: string;
    technicalBasisRef: string;
    portions: readonly CoveragePortion[];
  }>;
  salesLines: readonly SyntheticSalesLine[];
  sections: readonly Readonly<LineRefs & { sectionRef: string }>[];
  quoteGroups: readonly Readonly<{
    quoteGroupRef: string;
    sectionRefs: readonly string[];
  }>[];
  // Other views are non-additive projections of the exact same billed rows.
  projections: readonly Readonly<LineRefs & { projectionRef: string }>[];
}>;

export type SyntheticCoverageResult = Readonly<{
  draftVersionRef: string;
  technicalBasisRef: string;
  coveredContributionRefs: readonly string[];
  additiveSalesLineRefs: readonly string[];
  sections: readonly Readonly<LineRefs & { sectionRef: string }>[];
  quoteGroups: readonly Readonly<LineRefs & { quoteGroupRef: string }>[];
  projections: readonly Readonly<LineRefs & { projectionRef: string }>[];
}>;

type FailureCode = 'SALES_LINE_COVERAGE_MISMATCH' | 'ARITHMETIC_LIMIT';

export class SyntheticEconomicCoverageError extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'SyntheticEconomicCoverageError';
  }
}

const MAX_COUNT = 10_000;
// Local traversal bound; three complete 10,000-row views remain supported.
const MAX_ASSOCIATIONS = 100_000;
const MAX_REF_LENGTH = 256;
const MAX_DECIMAL_LENGTH = 64;
const MAX_RATIO_DIGITS = 4096;
const INTEGER = /^(?:0|[1-9][0-9]*)$/;
const POSITIVE_DECIMAL = /^(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$/;

type Ratio = Readonly<{ n: bigint; d: bigint }>;

function fail(code: FailureCode = 'SALES_LINE_COVERAGE_MISMATCH'): never {
  throw new SyntheticEconomicCoverageError(code);
}

function object(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
}

function ref(value: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_REF_LENGTH ||
    value.trim() !== value
  )
    fail();
  return value;
}

function list<T>(values: readonly T[], allowEmpty = false): readonly T[] {
  if (!Array.isArray(values) || (!allowEmpty && values.length === 0)) fail();
  if (values.length > MAX_COUNT) fail('ARITHMETIC_LIMIT');
  return values;
}

function references(values: readonly string[]): Set<string> {
  const result = new Set<string>();
  for (const value of list(values)) {
    ref(value);
    if (result.has(value)) fail();
    result.add(value);
  }
  return result;
}

function equalSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((member) => b.has(member));
}

function instant(value: string): string {
  // Synthetic canonical UTC instant; strictly check the calendar without
  // converting the time or dropping subsecond precision.
  const match =
    typeof value === 'string' && value.length <= 64
      ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.[0-9]+)?Z$/.exec(
          value,
        )
      : null;
  if (!match || match[0] !== value) fail();
  const [, yr, mo, da, hr, mi, se] = match;
  const year = Number(yr);
  const month = Number(mo);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    Number(da) < 1 ||
    Number(da) > days[month - 1]! ||
    Number(hr) > 23 ||
    Number(mi) > 59 ||
    Number(se) > 59
  )
    fail();
  return value;
}

function confirmation(value: Confirmation): void {
  object(value);
  ref(value.coverageEvidenceRef);
  ref(value.confirmedBy);
  instant(value.confirmedAt);
}

function sameConfirmation(a: Confirmation, b: Confirmation): boolean {
  return (
    a.coverageEvidenceRef === b.coverageEvidenceRef &&
    a.confirmedBy === b.confirmedBy &&
    a.confirmedAt === b.confirmedAt
  );
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a;
}

function reduced(n: bigint, d: bigint): Ratio {
  const common = gcd(n, d);
  const ratio = { n: n / common, d: d / common };
  if (
    ratio.n.toString().length > MAX_RATIO_DIGITS ||
    ratio.d.toString().length > MAX_RATIO_DIGITS
  )
    fail('ARITHMETIC_LIMIT');
  return ratio;
}

function ratio(value: ExactNonNegative, positive = true): Ratio {
  object(value);
  const { numerator, denominator } = value;
  if (typeof numerator !== 'string' || typeof denominator !== 'string') fail();
  if (
    numerator.length > MAX_RATIO_DIGITS ||
    denominator.length > MAX_RATIO_DIGITS
  )
    fail('ARITHMETIC_LIMIT');
  if (
    !INTEGER.test(numerator) ||
    !INTEGER.test(denominator) ||
    numerator.trim() !== numerator ||
    denominator.trim() !== denominator ||
    denominator === '0' ||
    (positive && numerator === '0')
  )
    fail();
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  if (gcd(n, d) !== 1n) fail();
  return { n, d };
}

function decimal(value: string): Ratio {
  if (typeof value !== 'string') fail();
  if (value.length > MAX_DECIMAL_LENGTH) fail('ARITHMETIC_LIMIT');
  if (!POSITIVE_DECIMAL.test(value) || value.trim() !== value) fail();
  const [whole, fraction = ''] = value.split('.');
  return reduced(BigInt(whole + fraction), 10n ** BigInt(fraction.length));
}

function add(a: Ratio, b: Ratio): Ratio {
  return reduced(a.n * b.d + b.n * a.d, a.d * b.d);
}

function multiply(a: Ratio, b: Ratio): Ratio {
  return reduced(a.n * b.n, a.d * b.d);
}

function compare(a: Ratio, b: Ratio): number {
  const left = a.n * b.d;
  const right = b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}

function sameRatio(a: Ratio, b: Ratio): boolean {
  return compare(a, b) === 0;
}

function index<T>(
  values: readonly T[],
  key: (value: T) => string,
): Map<string, T> {
  const result = new Map<string, T>();
  for (const value of list(values)) {
    object(value);
    const id = ref(key(value));
    if (result.has(id)) fail();
    result.set(id, value);
  }
  return result;
}

function conversion(value: CoveragePortion['conversion']): Ratio | null {
  if (value === undefined) return null;
  object(value);
  confirmation(value);
  ref(value.saleUnit);
  return ratio(value.saleUnitsPerConfirmedUnit);
}

function sameConversion(
  a: CoveragePortion['conversion'],
  b: CoveragePortion['conversion'],
): boolean {
  const aRatio = conversion(a);
  const bRatio = conversion(b);
  if (a === undefined || b === undefined)
    return a === undefined && b === undefined;
  return (
    a.saleUnit === b.saleUnit &&
    sameConfirmation(a, b) &&
    aRatio !== null &&
    bRatio !== null &&
    sameRatio(aRatio, bRatio)
  );
}

function checkPortion(
  portion: CoveragePortion,
  contribution: SyntheticSellableContribution,
): Ratio {
  object(portion);
  ref(portion.portionRef);
  ref(portion.salesLineRef);
  confirmation(portion);
  if (
    portion.contributionRef !== contribution.sellableContributionRef ||
    portion.confirmedUnit !== contribution.confirmedUnit ||
    (portion.treatment !== 'DIRECT_PRICED' &&
      portion.treatment !== 'INCLUDED_IN_BUNDLE') ||
    (portion.treatment === 'INCLUDED_IN_BUNDLE' &&
      portion.conversion !== undefined)
  )
    fail();
  conversion(portion.conversion);
  return ratio(portion.exactQuantity);
}

function frozenRefs(values: Iterable<string>): readonly string[] {
  return Object.freeze([...values]);
}

/**
 * Fail closed before any numerical sale/quote total if fixture coverage does
 * not reconcile. Each billed row has a confirmed direct anchor; additional
 * confirmed component portions belong to a bundle, not another priced row.
 * Group/summary view membership never supplies an extra monetary occurrence.
 */
export function validateSyntheticEconomicCoverage(
  input: SyntheticCoverageInput,
): SyntheticCoverageResult {
  object(input);
  const { basis, commercialCoveragePlan, salesLines } = input;
  object(basis);
  object(commercialCoveragePlan);
  ref(basis.draftVersionRef);
  ref(basis.technicalBasisRef);
  if (
    commercialCoveragePlan.draftVersionRef !== basis.draftVersionRef ||
    commercialCoveragePlan.technicalBasisRef !== basis.technicalBasisRef
  )
    fail();

  const contributions = index(
    basis.contributions,
    (value) => value.sellableContributionRef,
  );
  const origins = index(
    basis.technicalOccurrences,
    (value) => value.occurrenceRef,
  );
  const economicIdentities = new Set<string>();
  const declaredOrigins = new Map<string, Set<string>>();
  const actualOrigins = new Map<string, Set<string>>();
  let originAssociations = 0;
  for (const origin of origins.values()) {
    const expected = references(origin.sellableContributionRefs);
    originAssociations += expected.size;
    if (originAssociations > MAX_ASSOCIATIONS) fail('ARITHMETIC_LIMIT');
    for (const contributionRef of expected)
      if (!contributions.has(contributionRef)) fail();
    declaredOrigins.set(origin.occurrenceRef, expected);
    actualOrigins.set(origin.occurrenceRef, new Set());
  }

  const trustedPortions = new Map<string, SyntheticConfirmedPortion>();
  let contributionAssociations = 0;
  for (const contribution of contributions.values()) {
    const economicIdentity = ref(contribution.economicOccurrenceRef);
    if (economicIdentities.has(economicIdentity)) fail();
    economicIdentities.add(economicIdentity);
    if (
      contribution.kind !== 'MATERIAL' &&
      contribution.kind !== 'FINISHED_PRODUCT' &&
      contribution.kind !== 'WORK' &&
      contribution.kind !== 'SERVICE'
    )
      fail();
    const originRefs = references(contribution.sourceOccurrenceRefs);
    contributionAssociations += originRefs.size;
    if (contributionAssociations > MAX_ASSOCIATIONS) fail('ARITHMETIC_LIMIT');
    for (const originRef of originRefs) {
      const expected = actualOrigins.get(originRef);
      if (!expected) fail();
      expected.add(contribution.sellableContributionRef);
    }

    ref(contribution.confirmedUnit);
    const total = ratio(contribution.exactQuantity);
    const intervals: Array<{ start: Ratio; length: Ratio }> = [];
    for (const partition of list(contribution.confirmedPortions)) {
      const length = checkPortion(partition, contribution);
      if (trustedPortions.has(partition.portionRef)) fail();
      if (trustedPortions.size >= MAX_COUNT) fail('ARITHMETIC_LIMIT');
      trustedPortions.set(partition.portionRef, partition);
      intervals.push({ start: ratio(partition.startQuantity, false), length });
    }
    // A partition with unique new IDs but overlapping intervals/gaps is not
    // disjoint. Exact quantity arithmetic also catches partial and overcoverage.
    intervals.sort((a, b) => compare(a.start, b.start));
    let end: Ratio = { n: 0n, d: 1n };
    for (const interval of intervals) {
      if (!sameRatio(interval.start, end)) fail();
      end = add(end, interval.length);
      if (compare(end, total) > 0) fail();
    }
    if (!sameRatio(end, total)) fail();
  }
  for (const [origin, expected] of declaredOrigins)
    if (!equalSet(expected, actualOrigins.get(origin)!)) fail();

  const lines = index(salesLines, (value) => value.salesLineRef);
  const lineUsage = new Map<
    string,
    {
      direct: number;
      included: number;
      expectedOrigins: Set<string>;
      actualOrigins: Set<string>;
      saleQuantity: Ratio;
    }
  >();
  let lineAssociations = 0;
  for (const line of lines.values()) {
    ref(line.sectionRef);
    ref(line.saleUnit);
    if (line.kind !== 'DIRECT' && line.kind !== 'BUNDLE') fail();
    const expectedOrigins = references(line.sourceOccurrenceRefs);
    lineAssociations += expectedOrigins.size;
    if (lineAssociations > MAX_ASSOCIATIONS) fail('ARITHMETIC_LIMIT');
    lineUsage.set(line.salesLineRef, {
      direct: 0,
      included: 0,
      expectedOrigins,
      actualOrigins: new Set(),
      saleQuantity: decimal(line.saleQuantity),
    });
  }

  const consumed = new Set<string>();
  let portionAssociations = 0;
  for (const portion of list(commercialCoveragePlan.portions)) {
    object(portion);
    const contribution = contributions.get(portion.contributionRef);
    if (!contribution) fail();
    const quantity = checkPortion(portion, contribution);
    const trusted = trustedPortions.get(portion.portionRef);
    if (
      consumed.has(portion.portionRef) ||
      !trusted ||
      trusted.contributionRef !== portion.contributionRef ||
      trusted.confirmedUnit !== portion.confirmedUnit ||
      trusted.treatment !== portion.treatment ||
      trusted.salesLineRef !== portion.salesLineRef ||
      !sameRatio(ratio(trusted.exactQuantity), quantity) ||
      !sameConfirmation(trusted, portion) ||
      !sameConversion(trusted.conversion, portion.conversion)
    )
      fail();
    consumed.add(portion.portionRef);
    const line = lines.get(portion.salesLineRef);
    const usage = lineUsage.get(portion.salesLineRef);
    if (!line || !usage) fail();
    portionAssociations += contribution.sourceOccurrenceRefs.length;
    if (portionAssociations > MAX_ASSOCIATIONS) fail('ARITHMETIC_LIMIT');
    for (const origin of contribution.sourceOccurrenceRefs)
      usage.actualOrigins.add(origin);

    if (portion.treatment === 'DIRECT_PRICED') {
      // A billable row is a confirmed direct contribution/portion. A bundle
      // uses its own explicit sellable finished product or service anchor.
      if (
        ++usage.direct !== 1 ||
        (line.kind === 'BUNDLE' &&
          contribution.kind !== 'FINISHED_PRODUCT' &&
          contribution.kind !== 'SERVICE')
      )
        fail();
      let inSaleUnits = quantity;
      if (line.saleUnit === portion.confirmedUnit) {
        if (portion.conversion !== undefined) fail();
      } else {
        const factor = conversion(portion.conversion);
        if (!factor || portion.conversion?.saleUnit !== line.saleUnit) fail();
        inSaleUnits = multiply(quantity, factor);
      }
      if (!sameRatio(inSaleUnits, usage.saleQuantity)) fail();
    } else {
      if (line.kind !== 'BUNDLE') fail();
      usage.included++;
      // The component quantity remains in its confirmed unit; it is not the
      // number of finished products/service bundles on the sales line.
    }
  }
  if (consumed.size !== trustedPortions.size) fail();
  for (const [lineRef, usage] of lineUsage) {
    const line = lines.get(lineRef)!;
    if (
      usage.direct !== 1 ||
      (line.kind === 'BUNDLE' && usage.included === 0) ||
      !equalSet(usage.actualOrigins, usage.expectedOrigins)
    )
      fail();
  }

  // Every additive row belongs to one immediate section and one quote group.
  // Groups contain sections; projections below are not additional sales.
  const sectionIndex = index(input.sections, (section) => section.sectionRef);
  const sectionMembers = new Set<string>();
  const sections = [];
  for (const [sectionRef, section] of sectionIndex) {
    const members = references(section.salesLineRefs);
    for (const lineRef of members) {
      if (
        lines.get(lineRef)?.sectionRef !== sectionRef ||
        sectionMembers.has(lineRef)
      )
        fail();
      sectionMembers.add(lineRef);
    }
    sections.push(
      Object.freeze({ sectionRef, salesLineRefs: frozenRefs(members) }),
    );
  }
  if (sectionMembers.size !== lines.size) fail();

  const groupIndex = index(input.quoteGroups, (group) => group.quoteGroupRef);
  const assignedSections = new Set<string>();
  const quoteGroups = [];
  for (const [quoteGroupRef, group] of groupIndex) {
    const groupLines: string[] = [];
    for (const sectionRef of references(group.sectionRefs)) {
      const section = sectionIndex.get(sectionRef);
      if (!section || assignedSections.has(sectionRef)) fail();
      assignedSections.add(sectionRef);
      groupLines.push(...section.salesLineRefs);
    }
    quoteGroups.push(
      Object.freeze({ quoteGroupRef, salesLineRefs: frozenRefs(groupLines) }),
    );
  }
  if (assignedSections.size !== sectionIndex.size) fail();

  const projectionIds = new Set<string>();
  const projections = [];
  let projectionMembers = 0;
  for (const projection of list(input.projections, true)) {
    object(projection);
    const projectionRef = ref(projection.projectionRef);
    if (projectionIds.has(projectionRef)) fail();
    projectionIds.add(projectionRef);
    const members = references(projection.salesLineRefs);
    projectionMembers += members.size;
    if (projectionMembers > MAX_ASSOCIATIONS) fail('ARITHMETIC_LIMIT');
    for (const lineRef of members) if (!lines.has(lineRef)) fail();
    projections.push(
      Object.freeze({ projectionRef, salesLineRefs: frozenRefs(members) }),
    );
  }

  return Object.freeze({
    draftVersionRef: basis.draftVersionRef,
    technicalBasisRef: basis.technicalBasisRef,
    coveredContributionRefs: frozenRefs(contributions.keys()),
    additiveSalesLineRefs: frozenRefs(lines.keys()),
    sections: Object.freeze(sections),
    quoteGroups: Object.freeze(quoteGroups),
    projections: Object.freeze(projections),
  });
}
