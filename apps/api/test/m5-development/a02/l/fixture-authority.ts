/** Only immutable, independently sealed synthetic sales facts. A manager
 * confirms references, never supplies monetary amounts or native timestamps. */
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../../../src/generated/prisma/client.js';
import { StaffError } from '../../../../src/identity/errors.js';
import {
  canonical,
  digest,
  reason,
  type SalesDecision,
  type LineDecision,
  type DiscountChoice,
} from './dto.js';
import { recalc, type Seller, type Policy } from '../fixture-authority.js';
import {
  assertCandidateBudget,
  assertCandidateResponseBudget,
  type PlanSnapshot as CompositionSnapshot,
} from '../c/fixture-authority.js';
import type {
  A02CommercialCoverageInput,
  A02CommercialCoverageResult,
} from '../commercial-coverage.js';
import {
  A02SalesPricingError,
  calculateA02SalesPricing,
  type A02SalesPricingInput,
  type A02SalesPricingResult,
  type A02SalesSellerProfile,
  type A02SalesPriceRule,
  type A02SalesTreatment,
  type A02SalesDiscountStage,
  type A02SalesRuleChoice,
} from '../sales-pricing.js';
type Tx = Prisma.TransactionClient;
type ConfirmedProfile = Extract<A02SalesSellerProfile, { kind: 'CONFIRMED' }>;
type SelectedRule = Extract<A02SalesRuleChoice, { kind: 'SELECTED' }>;
type Dimension = SelectedRule['eligibilitySnapshot']['segment'];
type Context = {
  salesLineRef: string;
  saleQuantity: string;
  saleUnit: string;
  segment: Dimension;
  category: Dimension;
  brand: Dimension;
};
type Interval = { validFrom: string; validUntil: string };
type Current = Interval & { current: boolean };
type ProfileRow = Current &
  Omit<
    ConfirmedProfile,
    'kind' | 'calculationCurrency' | 'validFrom' | 'validUntil'
  >;
type CatalogRow = Current & {
  id: string;
  profileVersionRef: string;
  treatmentRuleVersionRefs: string[];
  priceRuleVersionRefs: string[];
  digest: string;
};
type RuleRow<T> = Current & { id: string; profileVersionRef: string; rule: T };
type DiscountRow = Current & {
  id: string;
  profileVersionRef: string;
  catalogId: string;
  compositionPlanId: string;
  evidenceRef: string;
  stages: A02SalesDiscountStage[];
};
type PricingRow = Current & {
  id: string;
  profileVersionRef: string;
  catalogId: string;
  compositionPlanId: string;
  discountPlanId: string;
  lineContexts: Context[];
  digest: string;
};
type Header = Pick<
  PricingRow,
  | 'id'
  | 'profileVersionRef'
  | 'catalogId'
  | 'compositionPlanId'
  | 'discountPlanId'
>;
export type LockedPricing = {
  profile: ProfileRow;
  catalog: CatalogRow;
  treatments: RuleRow<A02SalesTreatment>[];
  prices: RuleRow<A02SalesPriceRule>[];
  discount: DiscountRow;
  plan: PricingRow;
};
export type PlanSnapshot = {
  pricingPlanId: string;
  compositionPlanId: string;
  profileVersionRef: string;
  catalogId: string;
  discountPlanId: string;
  profile: ConfirmedProfile;
  treatmentRules: A02SalesTreatment[];
  priceRules: A02SalesPriceRule[];
  catalog: Interval &
    Pick<
      CatalogRow,
      'treatmentRuleVersionRefs' | 'priceRuleVersionRefs' | 'digest'
    >;
  discountPlan: Interval & Pick<DiscountRow, 'evidenceRef' | 'stages'>;
  pricingPlan: Interval & Pick<PricingRow, 'lineContexts' | 'digest'>;
};
type WithGenerated<T> = T extends { kind: 'UNKNOWN' }
  ? T & { evidenceRef: string }
  : T & { receiptRef: string };
type WithRule<T> = T extends { kind: 'UNKNOWN' }
  ? T & { evidenceRef: string }
  : T & { choiceVersionRef: string };
type AdoptedLine = {
  salesLineRef: string;
  treatmentChoice: WithGenerated<LineDecision['treatmentChoice']>;
  ruleChoice: WithRule<LineDecision['ruleChoice']>;
};
type SelectedAdoption = {
  planAdoptionRef: string;
  lineDecisions: AdoptedLine[];
  discountChoice: WithGenerated<DiscountChoice>;
};
type UnknownAdoption = {
  profileUnknownEvidenceRef: string;
  discountUnknownEvidenceRef: string;
};
export type AdoptionReceipt = SelectedAdoption | UnknownAdoption;
export type DraftSales = {
  kind: SalesDecision['kind'];
  reason: string;
  planId: string | null;
  planSnapshot: PlanSnapshot | null;
  adoptionReceipt: AdoptionReceipt;
  input: A02SalesPricingInput | null;
  inputDigest: string | null;
  actorId: string;
  createdAt: string;
};
const eq = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const sorted = (ids: Iterable<string>) => [...ids].sort();
function valid(
  row: { validFrom: string; validUntil: string | null },
  at: string,
) {
  return row.validFrom <= at && row.validUntil !== null && at < row.validUntil;
}
const timeColumns = Prisma.sql`m5dev.utc_text(valid_from) AS "validFrom",m5dev.utc_text(valid_until) AS "validUntil",is_current AS current`;
const headerColumns = Prisma.sql`id::text id,profile_version_ref::text AS "profileVersionRef",catalog_id::text AS "catalogId",composition_plan_id::text AS "compositionPlanId",discount_plan_id::text AS "discountPlanId"`;
const profileColumns = Prisma.sql`profile_version_ref::text AS "profileVersionRef",seller_ref::text AS "sellerRef",cost_basis_policy_version_ref::text AS "costBasisPolicyVersionRef",tax_treatment_policy_version_ref::text AS "taxTreatmentPolicyVersionRef",money_scale AS "moneyScale",rounding_mode AS "roundingMode",configuration_evidence_ref::text AS "configurationEvidenceRef",${timeColumns}`;
const ruleColumns = Prisma.sql`id::text id,profile_version_ref::text AS "profileVersionRef",rule_snapshot AS rule,${timeColumns}`;
const catalogColumns = Prisma.sql`id::text id,profile_version_ref::text AS "profileVersionRef",treatment_rule_refs::text[] AS "treatmentRuleVersionRefs",price_rule_refs::text[] AS "priceRuleVersionRefs",catalog_digest AS digest,${timeColumns}`;
const discountColumns = Prisma.sql`id::text id,profile_version_ref::text AS "profileVersionRef",catalog_id::text AS "catalogId",composition_plan_id::text AS "compositionPlanId",evidence_ref::text AS "evidenceRef",stages,${timeColumns}`;
const budgetColumns = Prisma.sql`octet_length(p.line_contexts::text)+octet_length(d.stages::text)+coalesce((SELECT sum(octet_length(r.rule_snapshot::text)) FROM m5dev.fixture_l_treatment_rule_version r WHERE r.id=ANY(c.treatment_rule_refs)),0)+coalesce((SELECT sum(octet_length(r.rule_snapshot::text)) FROM m5dev.fixture_l_price_rule_version r WHERE r.id=ANY(c.price_rule_refs)),0)+4096`;
const budgetJoin = Prisma.sql`FROM m5dev.fixture_l_pricing_plan_version p JOIN m5dev.fixture_l_discount_plan_version d ON d.id=p.discount_plan_id JOIN m5dev.fixture_l_catalog_version c ON c.id=p.catalog_id`;
export async function lockedPricing(
  tx: Tx,
  ids: {
    pricingPlanVersionRef: string;
    catalogVersionRef: string;
    profileVersionRef: string;
  },
  compositionPlanId: string,
  seller: Seller,
  policy: Policy,
): Promise<LockedPricing> {
  const [head] = await tx.$queryRaw<Header[]>(
    Prisma.sql`SELECT ${headerColumns} FROM m5dev.fixture_l_pricing_plan_version WHERE id=${ids.pricingPlanVersionRef}::uuid`,
  );
  if (
    !head ||
    head.profileVersionRef !== ids.profileVersionRef ||
    head.profileVersionRef !== seller.id ||
    head.catalogId !== ids.catalogVersionRef ||
    head.compositionPlanId !== compositionPlanId
  )
    return recalc();
  const [b] = await tx.$queryRaw<{ bytes: bigint }[]>(
    Prisma.sql`SELECT ${budgetColumns} AS bytes ${budgetJoin} WHERE p.id=${head.id}::uuid`,
  );
  if (!b) return recalc();
  assertCandidateBudget([Number(b.bytes)]);
  const [profile] = await tx.$queryRaw<ProfileRow[]>(
    Prisma.sql`SELECT ${profileColumns} FROM m5dev.fixture_l_seller_profile_version WHERE profile_version_ref=${head.profileVersionRef}::uuid FOR SHARE`,
  );
  const [catalog] = await tx.$queryRaw<CatalogRow[]>(
    Prisma.sql`SELECT ${catalogColumns} FROM m5dev.fixture_l_catalog_version WHERE id=${head.catalogId}::uuid FOR SHARE`,
  );
  if (
    !profile ||
    !catalog ||
    profile.sellerRef !== seller.sellerRef ||
    profile.costBasisPolicyVersionRef !== policy.id ||
    catalog.profileVersionRef !== profile.profileVersionRef
  )
    return recalc();
  // The chosen pricing plan cannot select a subset of the effective rule
  // universe. The isolated native profile also enforces one current sealed
  // catalogue per seller profile; standalone staged rules are not effective.
  const currentCatalogs = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id::text id FROM m5dev.fixture_l_catalog_version WHERE profile_version_ref=${profile.profileVersionRef}::uuid AND is_current ORDER BY id LIMIT 2`;
  if (
    currentCatalogs.length !== 1 ||
    currentCatalogs[0]?.id !== catalog.id ||
    !catalog.current
  )
    return recalc();
  const treatmentRefs = catalog.treatmentRuleVersionRefs,
    priceRefs = catalog.priceRuleVersionRefs;
  if (
    !eq(sorted(new Set(treatmentRefs)), treatmentRefs) ||
    !eq(sorted(new Set(priceRefs)), priceRefs) ||
    treatmentRefs.length > 128 ||
    priceRefs.length > 128
  )
    return recalc();
  const treatments: LockedPricing['treatments'] = [],
    prices: LockedPricing['prices'] = [];
  for (const id of treatmentRefs) {
    const [row] = await tx.$queryRaw<RuleRow<A02SalesTreatment>[]>(
      Prisma.sql`SELECT ${ruleColumns} FROM m5dev.fixture_l_treatment_rule_version WHERE id=${id}::uuid FOR SHARE`,
    );
    if (!row) return recalc();
    treatments.push(row);
  }
  for (const id of priceRefs) {
    const [row] = await tx.$queryRaw<RuleRow<A02SalesPriceRule>[]>(
      Prisma.sql`SELECT ${ruleColumns} FROM m5dev.fixture_l_price_rule_version WHERE id=${id}::uuid FOR SHARE`,
    );
    if (!row) return recalc();
    prices.push(row);
  }
  const [discount] = await tx.$queryRaw<DiscountRow[]>(
    Prisma.sql`SELECT ${discountColumns} FROM m5dev.fixture_l_discount_plan_version WHERE id=${head.discountPlanId}::uuid FOR SHARE`,
  );
  const [plan] = await tx.$queryRaw<PricingRow[]>(
    Prisma.sql`SELECT ${headerColumns},line_contexts AS "lineContexts",plan_digest AS digest,${timeColumns} FROM m5dev.fixture_l_pricing_plan_version WHERE id=${head.id}::uuid FOR SHARE`,
  );
  if (
    !discount ||
    !plan ||
    !eq(
      {
        id: plan.id,
        profileVersionRef: plan.profileVersionRef,
        catalogId: plan.catalogId,
        compositionPlanId: plan.compositionPlanId,
        discountPlanId: plan.discountPlanId,
      },
      head,
    ) ||
    discount.profileVersionRef !== profile.profileVersionRef ||
    discount.catalogId !== catalog.id ||
    discount.compositionPlanId !== compositionPlanId
  )
    return recalc();
  return { profile, catalog, treatments, prices, discount, plan };
}
export function checkedPricing(
  locked: LockedPricing,
  at: string,
  composition: CompositionSnapshot,
): PlanSnapshot {
  const { profile, catalog, treatments, prices, discount, plan } = locked;
  if (
    [profile, catalog, discount, plan].some(
      (r) => !r.current || !valid(r, at),
    ) ||
    composition.planId !== plan.compositionPlanId ||
    composition.template.coverage.kind !== 'EXPLICIT' ||
    composition.sellableBasis.kind !== 'EXPLICIT'
  )
    return recalc();
  const rawProfile = {
    profileVersionRef: profile.profileVersionRef,
    sellerRef: profile.sellerRef,
    costBasisPolicyVersionRef: profile.costBasisPolicyVersionRef,
    taxTreatmentPolicyVersionRef: profile.taxTreatmentPolicyVersionRef,
    moneyScale: profile.moneyScale,
    roundingMode: profile.roundingMode,
    configurationEvidenceRef: profile.configurationEvidenceRef,
    validFrom: profile.validFrom,
    validUntil: profile.validUntil,
  };
  const p: ConfirmedProfile = {
    kind: 'CONFIRMED',
    calculationCurrency: 'DST',
    ...rawProfile,
  };
  for (const row of [...treatments, ...prices]) {
    const r = row.rule;
    if (
      !row.current ||
      row.profileVersionRef !== p.profileVersionRef ||
      r.versionRef !== row.id ||
      r.sellerRef !== p.sellerRef ||
      r.profileVersionRef !== p.profileVersionRef ||
      r.validFrom !== row.validFrom ||
      r.validUntil !== row.validUntil
    )
      return recalc();
  }
  if (
    treatments.some(
      (r) =>
        r.rule.taxTreatmentPolicyVersionRef !== p.taxTreatmentPolicyVersionRef,
    ) ||
    prices.some(
      (r) => r.rule.eligibility !== 'UNRESTRICTED' || r.rule.currency !== 'DST',
    )
  )
    return recalc();
  if (
    digest({
      profileVersionRef: p.profileVersionRef,
      treatmentRuleVersionRefs: catalog.treatmentRuleVersionRefs,
      priceRuleVersionRefs: catalog.priceRuleVersionRefs,
    }) !== catalog.digest ||
    digest({
      profileVersionRef: p.profileVersionRef,
      catalogVersionRef: catalog.id,
      compositionPlanVersionRef: composition.planId,
      discountPlanVersionRef: discount.id,
      lineContexts: plan.lineContexts,
    }) !== plan.digest
  )
    return recalc();
  const expected = composition.template.coverage.salesLines
    .map((l) => ({
      salesLineRef: l.salesLineRef,
      saleQuantity: l.saleQuantity,
      saleUnit: l.saleUnit,
    }))
    .sort((a, b) =>
      a.salesLineRef < b.salesLineRef
        ? -1
        : a.salesLineRef > b.salesLineRef
          ? 1
          : 0,
    );
  const actual = plan.lineContexts.map((c) => ({
    salesLineRef: c.salesLineRef,
    saleQuantity: c.saleQuantity,
    saleUnit: c.saleUnit,
  }));
  if (!eq(actual, expected) || !actual.length || actual.length > 32)
    return recalc();
  for (const c of plan.lineContexts) {
    if (
      Object.keys(c).sort().join(',') !==
      'brand,category,saleQuantity,saleUnit,salesLineRef,segment'
    )
      return recalc();
    for (const d of [c.segment, c.category, c.brand]) {
      if (
        !d ||
        Object.keys(d).sort().join(',') !== 'evidenceRef,kind,reason' ||
        d.kind !== 'EXPLICIT_NOT_APPLICABLE' ||
        !/^([0-9a-f]{8}-){1}[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
          d.evidenceRef,
        )
      )
        return recalc();
      reason(d.reason);
    }
  }
  const snapshot: PlanSnapshot = {
    pricingPlanId: plan.id,
    compositionPlanId: composition.planId,
    profileVersionRef: p.profileVersionRef,
    catalogId: catalog.id,
    discountPlanId: discount.id,
    profile: p,
    treatmentRules: treatments.map((r) => r.rule),
    priceRules: prices.map((r) => r.rule),
    catalog: {
      validFrom: catalog.validFrom,
      validUntil: catalog.validUntil,
      treatmentRuleVersionRefs: catalog.treatmentRuleVersionRefs,
      priceRuleVersionRefs: catalog.priceRuleVersionRefs,
      digest: catalog.digest,
    },
    discountPlan: {
      validFrom: discount.validFrom,
      validUntil: discount.validUntil,
      evidenceRef: discount.evidenceRef,
      stages: discount.stages,
    },
    pricingPlan: {
      validFrom: plan.validFrom,
      validUntil: plan.validUntil,
      lineContexts: plan.lineContexts,
      digest: plan.digest,
    },
  };
  assertCandidateResponseBudget(snapshot);
  return snapshot;
}
export async function lockedPricingCandidates(
  tx: Tx,
  compositionPlanId: string,
  seller: Seller,
  policy: Policy,
) {
  const rows = await tx.$queryRaw<
    {
      bytes: bigint;
      pricingPlanVersionRef: string;
      catalogVersionRef: string;
      profileVersionRef: string;
    }[]
  >(
    Prisma.sql`SELECT p.id::text AS "pricingPlanVersionRef",p.catalog_id::text AS "catalogVersionRef",p.profile_version_ref::text AS "profileVersionRef",${budgetColumns} AS bytes ${budgetJoin} WHERE p.profile_version_ref=${seller.id}::uuid AND p.composition_plan_id=${compositionPlanId}::uuid AND p.is_current ORDER BY p.id LIMIT 51`,
  );
  assertCandidateBudget(rows.map((r) => Number(r.bytes)));
  const found: LockedPricing[] = [];
  for (const r of rows)
    try {
      found.push(await lockedPricing(tx, r, compositionPlanId, seller, policy));
    } catch (e) {
      if (!(e instanceof StaffError) || e.code !== 'VERSION_CONFLICT') throw e;
    }
  return found;
}
function authoritySide(t: A02SalesTreatment) {
  return t.kind === 'TAX_ADDED'
    ? 'BASE'
    : t.kind === 'TAX_INCLUDED'
      ? 'TOTAL'
      : 'BASE_AND_TOTAL';
}
function candidateRefs(
  plan: PlanSnapshot,
  line: Context,
  t: A02SalesTreatment | null,
  at: string,
) {
  const side = t ? authoritySide(t) : null;
  return sorted(
    plan.priceRules
      .filter(
        (r) =>
          valid(r, at) &&
          (r.method !== 'FIXED' ||
            ((r.amountMode === 'LINE_TOTAL' || r.priceUnit === line.saleUnit) &&
              (t === null || r.authoritySide === side))),
      )
      .map((r) => r.versionRef),
  );
}
function validateDecisions(
  plan: PlanSnapshot,
  adoption: SelectedAdoption,
  at: string,
) {
  if (
    !eq(
      plan.pricingPlan.lineContexts.map((c) => c.salesLineRef),
      adoption.lineDecisions.map((c) => c.salesLineRef),
    )
  )
    return recalc();
  const selectedTreatments = new Map<string, A02SalesTreatment | null>();
  for (const [i, d] of adoption.lineDecisions.entries()) {
    const line = plan.pricingPlan.lineContexts[i];
    if (!line) return recalc();
    let t: A02SalesTreatment | null = null;
    if (d.treatmentChoice.kind === 'SELECTED') {
      const c = d.treatmentChoice;
      t =
        plan.treatmentRules.find(
          (r) => r.versionRef === c.treatmentRuleVersionRef,
        ) ?? null;
      if (!t || !valid(t, at) || t.evidenceRef !== c.evidenceRef)
        return recalc();
    }
    selectedTreatments.set(d.salesLineRef, t);
    if (d.ruleChoice.kind === 'SELECTED') {
      const c = d.ruleChoice,
        r = plan.priceRules.find(
          (x) => x.versionRef === c.selectedRuleVersionRef,
        );
      if (
        !r ||
        r.evidenceRef !== c.ruleEvidenceRef ||
        !c.candidateRuleVersionRefs.includes(c.selectedRuleVersionRef) ||
        !eq(candidateRefs(plan, line, t, at), c.candidateRuleVersionRefs)
      )
        return recalc();
    }
  }
  const d = adoption.discountChoice;
  if (d.kind === 'SELECTED') {
    if (
      d.discountPlanVersionRef !== plan.discountPlanId ||
      d.evidenceRef !== plan.discountPlan.evidenceRef
    )
      return recalc();
    // A confirmed fixed shared discount cannot span incompatible known
    // authorities; an explicitly UNKNOWN treatment is intentionally incomplete.
    const perLine = new Map<string, Set<number>>();
    for (const stage of plan.discountPlan.stages) {
      for (const id of stage.targetSalesLineRefs) {
        if (!selectedTreatments.has(id)) return recalc();
        const t = selectedTreatments.get(id);
        const ordinals = perLine.get(id) ?? new Set<number>();
        if (ordinals.has(stage.ordinal) || ordinals.size >= 32) return recalc();
        ordinals.add(stage.ordinal);
        perLine.set(id, ordinals);
        if (
          stage.method === 'FIXED_ON_RUNNING_AUTHORITY' &&
          t &&
          authoritySide(t) !== stage.authoritySide
        )
          return recalc();
      }
    }
  }
}
function generate<T extends { kind: string }>(c: T): WithGenerated<T> {
  return {
    ...c,
    ...(c.kind === 'UNKNOWN'
      ? { evidenceRef: randomUUID() }
      : { receiptRef: randomUUID() }),
  } as WithGenerated<T>;
}
export function adoptPricing(
  plan: PlanSnapshot,
  d: Extract<SalesDecision, { kind: 'SELECT_PRICING' }>,
  at: string,
): SelectedAdoption {
  if (
    d.pricingPlanVersionRef !== plan.pricingPlanId ||
    d.catalogVersionRef !== plan.catalogId ||
    d.profileVersionRef !== plan.profileVersionRef
  )
    return recalc();
  const adoption: SelectedAdoption = {
    planAdoptionRef: randomUUID(),
    lineDecisions: d.lineDecisions.map((l) => ({
      salesLineRef: l.salesLineRef,
      treatmentChoice: generate(l.treatmentChoice),
      ruleChoice: {
        ...l.ruleChoice,
        ...(l.ruleChoice.kind === 'UNKNOWN'
          ? { evidenceRef: randomUUID() }
          : { choiceVersionRef: randomUUID() }),
      } as AdoptedLine['ruleChoice'],
    })),
    discountChoice: generate(d.discountChoice),
  };
  validateDecisions(plan, adoption, at);
  return adoption;
}
function materialize(
  composition: A02CommercialCoverageInput,
  plan: PlanSnapshot | null,
  receipt: AdoptionReceipt,
  actor: string,
  at: string,
  why: string,
): A02SalesPricingInput {
  const cr = composition.costing.procurement,
    profileVersionRef = cr.sellerFinancialProfileVersionRef,
    draftVersionRef = cr.draftVersionRef;
  if (!plan) {
    if (!('profileUnknownEvidenceRef' in receipt)) return recalc();
    return {
      kind: 'A02_SALES_ARITHMETIC_ONLY_V1',
      composition,
      profile: {
        kind: 'UNKNOWN',
        profileVersionRef,
        reason: why,
        evidenceRef: receipt.profileUnknownEvidenceRef,
      },
      treatmentRules: [],
      priceRules: [],
      lineDecisions: [],
      discounts: {
        kind: 'UNKNOWN',
        reason: why,
        evidenceRef: receipt.discountUnknownEvidenceRef,
      },
    };
  }
  if (
    !('lineDecisions' in receipt) ||
    composition.coverage.kind !== 'EXPLICIT' ||
    plan.profileVersionRef !== profileVersionRef
  )
    return recalc();
  validateDecisions(plan, receipt, at);
  const lineDecisions: A02SalesPricingInput['lineDecisions'] =
    receipt.lineDecisions.map((d, i) => {
      const line = plan.pricingPlan.lineContexts[i];
      if (!line) return recalc();
      const t = d.treatmentChoice,
        r = d.ruleChoice;
      return {
        salesLineRef: d.salesLineRef,
        treatmentChoice:
          t.kind === 'UNKNOWN'
            ? t
            : {
                ...t,
                salesLineRef: d.salesLineRef,
                draftVersionRef,
                confirmedBy: actor,
                confirmedAt: at,
              },
        ruleChoice:
          r.kind === 'UNKNOWN'
            ? r
            : {
                kind: 'SELECTED',
                choiceVersionRef: r.choiceVersionRef,
                salesLineRef: d.salesLineRef,
                draftVersionRef,
                candidateRuleVersionRefs: r.candidateRuleVersionRefs,
                selectedRuleVersionRef: r.selectedRuleVersionRef,
                eligibilitySnapshot: {
                  sellerRef: plan.profile.sellerRef,
                  profileVersionRef,
                  segment: line.segment,
                  category: line.category,
                  brand: line.brand,
                  saleQuantity: line.saleQuantity,
                  saleUnit: line.saleUnit,
                  checkedPredicates: r.candidateRuleVersionRefs.map(
                    (ruleVersionRef) => ({
                      ruleVersionRef,
                      segment: 'UNRESTRICTED',
                      category: 'UNRESTRICTED',
                      brand: 'UNRESTRICTED',
                    }),
                  ),
                },
                reason: r.reason,
                selectedAt: at,
                selectedBy: actor,
              },
      };
    });
  const d = receipt.discountChoice;
  return {
    kind: 'A02_SALES_ARITHMETIC_ONLY_V1',
    composition,
    profile: plan.profile,
    treatmentRules: plan.treatmentRules,
    priceRules: plan.priceRules,
    lineDecisions,
    discounts:
      d.kind === 'UNKNOWN'
        ? d
        : {
            kind: 'CONFIRMED',
            receiptRef: d.receiptRef,
            evidenceRef: d.evidenceRef,
            reason: d.reason,
            confirmedBy: actor,
            confirmedAt: at,
            draftVersionRef,
            profileVersionRef,
            stages: plan.discountPlan.stages,
          },
  };
}
export function unresolvedSales(): never {
  throw new StaffError('INVALID_STATE_TRANSITION', [
    { field: 'draftVersionRef', code: 'SELLER_ARITHMETIC_PROFILE_INCOMPLETE' },
  ]);
}
export async function insertSales(
  tx: Tx,
  rootId: string,
  draftId: string,
  decision: SalesDecision,
  locked: LockedPricing | null,
  composition: A02CommercialCoverageInput | null,
  compositionPlan: CompositionSnapshot | null,
  actor: string,
  at: string,
) {
  let plan: PlanSnapshot | null = null,
    receipt: AdoptionReceipt;
  if (decision.kind === 'SELECT_PRICING') {
    if (!locked || !composition || !compositionPlan) return recalc();
    plan = checkedPricing(locked, at, compositionPlan);
    receipt = adoptPricing(plan, decision, at);
  } else
    receipt = {
      profileUnknownEvidenceRef: randomUUID(),
      discountUnknownEvidenceRef: randomUUID(),
    };
  const input = composition
    ? materialize(composition, plan, receipt, actor, at, decision.reason)
    : null;
  if (input) assertCandidateResponseBudget(input);
  await tx.$executeRaw`INSERT INTO m5dev.l_draft_input(draft_id,costing_id,kind,pricing_plan_id,plan_snapshot,adoption_receipt,input_snapshot,input_digest,actor_id,created_at,reason) VALUES(${draftId}::uuid,${rootId}::uuid,${decision.kind},${plan?.pricingPlanId ?? null}::uuid,${plan ? canonical(plan) : null}::jsonb,${canonical(receipt)}::jsonb,${input ? canonical(input) : null}::jsonb,${input ? digest(input) : null},${actor}::uuid,${at}::timestamptz,${decision.reason})`;
}
const summaryColumns = Prisma.sql`kind,reason,plan_snapshot AS "planSnapshot",adoption_receipt AS "adoptionReceipt",input_digest AS "inputDigest",actor_id::text AS "actorId",m5dev.utc_text(created_at) AS "createdAt"`;
export async function readDraftSales(
  tx: Tx,
  rootId: string,
  draftId: string,
): Promise<DraftSales> {
  const [d] = await tx.$queryRaw<DraftSales[]>(
    Prisma.sql`SELECT ${summaryColumns},pricing_plan_id::text AS "planId",input_snapshot AS input FROM m5dev.l_draft_input WHERE costing_id=${rootId}::uuid AND draft_id=${draftId}::uuid`,
  );
  if (!d) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return d;
}
export async function readDraftSalesSummary(
  tx: Tx,
  rootId: string,
  draftId: string,
) {
  const [d] = await tx.$queryRaw<Omit<DraftSales, 'input' | 'planId'>[]>(
    Prisma.sql`SELECT ${summaryColumns} FROM m5dev.l_draft_input WHERE costing_id=${rootId}::uuid AND draft_id=${draftId}::uuid`,
  );
  if (!d) throw new StaffError('DEPENDENCY_UNAVAILABLE');
  return d;
}
export function revalidateSales(
  d: DraftSales,
  locked: LockedPricing | null,
  composition: A02CommercialCoverageInput,
  compositionPlan: CompositionSnapshot,
  at: string,
): A02SalesPricingInput {
  if (!d.input || !d.inputDigest) return unresolvedSales();
  let plan: PlanSnapshot | null = null;
  if (d.kind === 'SELECT_PRICING') {
    if (!locked || !d.planSnapshot || !('lineDecisions' in d.adoptionReceipt))
      return recalc();
    plan = checkedPricing(locked, at, compositionPlan);
    if (!eq(plan, d.planSnapshot)) return recalc();
    validateDecisions(plan, d.adoptionReceipt, at);
  } else if (
    d.planSnapshot ||
    d.planId ||
    locked ||
    !('profileUnknownEvidenceRef' in d.adoptionReceipt)
  )
    return recalc();
  if (
    !eq(
      d.input,
      materialize(
        composition,
        plan,
        d.adoptionReceipt,
        d.actorId,
        d.createdAt,
        d.reason,
      ),
    ) ||
    digest(d.input) !== d.inputDigest
  )
    return recalc();
  return d.input;
}
export function runSales(
  input: A02SalesPricingInput,
  combined: A02CommercialCoverageResult,
): A02SalesPricingResult {
  try {
    const result = calculateA02SalesPricing(input);
    assertCandidateResponseBudget(result);
    if (!eq(result.compositionResult, combined)) return recalc();
    if (
      result.issues.some((x) => x.code === 'ARITHMETIC_LIMIT') ||
      result.lines.some((l) =>
        l.issues.some((x) => x.code === 'ARITHMETIC_LIMIT'),
      )
    )
      throw new StaffError('INVALID_STATE_TRANSITION', [
        { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
      ]);
    return result;
  } catch (e) {
    if (e instanceof A02SalesPricingError) {
      if (e.code === 'ARITHMETIC_LIMIT')
        throw new StaffError('INVALID_STATE_TRANSITION', [
          { field: 'draftVersionRef', code: 'ARITHMETIC_LIMIT' },
        ]);
      return recalc();
    }
    throw e;
  }
}
