/** Direct native 05 proof, using only this runner's genuine C04 predecessor. */
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from 'pg';
import { digest } from '../../../costing.dto.js';
import {
  calculateA02Procurement,
  type A02ProcurementInput,
} from '../../procurement.js';
import {
  calculateA02SalesPricing,
  type A02SalesPricingInput,
  type A02SalesTreatment,
  type A02SalesPriceRule,
  type A02SalesDiscountStage,
} from '../../sales-pricing.js';
import {
  assertA02LReadTarget,
  assertA02LFixtureTarget,
  type A02LReceipt,
} from './ownership.js';
const j = JSON.stringify,
  p = (numerator: string, denominator = '1') => ({ numerator, denominator });
async function one(c: Client, sql: string, args: unknown[] = []) {
  const x = await c.query(sql, args);
  assert.equal(x.rows.length, 1);
  return x.rows[0]!;
}
async function tx<T>(c: Client, f: () => Promise<T>) {
  await c.query('BEGIN');
  try {
    const v = await f();
    await c.query('COMMIT');
    return v;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}
export async function runA02LSchemaProof(
  owner: Client,
  runtime: Client,
  fixture: Client,
  receipt: A02LReceipt,
) {
  await assertA02LReadTarget(runtime, receipt, 'stdu_runtime');
  await assertA02LFixtureTarget(fixture, receipt);
  const old = await one(
    owner,
    `SELECT r.id::text root,r.inquiry_id::text inquiry,r.version,d.id::text draft,d.no,d.technical_basis_ref::text tech,d.technical_basis_digest tech_digest,d.seller_profile_ref::text profile,d.seller_ref::text seller,d.created_by::text actor,d.cost_basis_policy_ref::text policy,c.plan_id::text cplan,c.plan_snapshot,c.confirmation_receipt,c.input_snapshot FROM m5dev.costing_root r JOIN m5dev.draft_version d ON d.id=r.current_draft_id JOIN m5dev.c_draft_input c ON c.draft_id=d.id`,
  );
  const root = String(old.root),
    inquiry = String(old.inquiry),
    tech = String(old.tech),
    profile = String(old.profile),
    seller = String(old.seller),
    actor = String(old.actor),
    policy = String(old.policy),
    cplan = String(old.cplan);
  const prev = await one(
    owner,
    `SELECT p.id::text calc,p.no,p.input_snapshot proc,c.result_snapshot composition FROM m5dev.calculation_version p JOIN m5dev.c_calculation_result c ON c.calculation_id=p.id WHERE p.costing_id=$1 ORDER BY p.no DESC LIMIT 1`,
    [root],
  );
  assert.deepEqual(prev.composition.scope.exactCost, p('2589', '55'));
  const procTemplate = prev.proc as A02ProcurementInput;
  assert.equal(procTemplate.occurrences.length, 2);
  const times = await one(
    fixture,
    `SELECT m5dev.utc_text(clock_timestamp()-interval '2 hours') past,m5dev.utc_text(clock_timestamp()+interval '20 minutes') expiry`,
  );
  const validFrom = String(times.past),
    validUntil = String(times.expiry);
  const stamp = async () =>
    String(
      (await one(runtime, 'SELECT m5dev.utc_text(clock_timestamp()) at')).at,
    );
  const snapshot = async () =>
    (
      await one(
        owner,
        `SELECT jsonb_build_object('root',(SELECT to_jsonb(r) FROM m5dev.costing_root r WHERE id=$1),'drafts',(SELECT jsonb_agg(to_jsonb(d) ORDER BY no) FROM m5dev.draft_version d WHERE costing_id=$1),'calcs',(SELECT jsonb_agg(to_jsonb(c) ORDER BY no) FROM m5dev.calculation_version c WHERE costing_id=$1),'pReceipts',(SELECT count(*) FROM m5dev.a02_choice_receipt WHERE costing_id=$1),'pBindings',(SELECT count(*) FROM m5dev.a02_choice_binding WHERE costing_id=$1),'cInputs',(SELECT count(*) FROM m5dev.c_draft_input WHERE costing_id=$1),'cResults',(SELECT jsonb_agg(to_jsonb(c) ORDER BY calculation_id) FROM m5dev.c_calculation_result c WHERE costing_id=$1),'lInputs',(SELECT count(*) FROM m5dev.l_draft_input WHERE costing_id=$1),'lResults',(SELECT jsonb_agg(to_jsonb(c) ORDER BY calculation_id) FROM m5dev.l_calculation_result c WHERE costing_id=$1),'commands',(SELECT count(*) FROM m5dev.command_receipt WHERE result_id=$1),'calcCommands',(SELECT count(*) FROM m5dev.calculation_command_receipt WHERE result_id=$1),'audits',(SELECT count(*) FROM public.audit_event WHERE entity_id=$1 AND outcome='SUCCESS')) v`,
        [root],
      )
    ).v;
  let denies = 0;
  async function denied(c: Client, f: () => Promise<unknown>, expect?: RegExp) {
    const before = await snapshot();
    if (expect) await assert.rejects(tx(c, f), expect);
    else await assert.rejects(tx(c, f));
    assert.deepEqual(await snapshot(), before);
    denies++;
  }
  async function audit(action: string, reason: string, changes: unknown) {
    await runtime.query(
      `INSERT INTO public.audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,'Costing',$4,'SUCCESS',$5,$6,$7::jsonb)`,
      [id(), actor, action, root, reason, id(), j(changes)],
    );
  }
  const tax = id();
  await fixture.query(
    `INSERT INTO m5dev.fixture_l_seller_profile_version(profile_version_ref,seller_ref,cost_basis_policy_version_ref,tax_treatment_policy_version_ref,money_scale,rounding_mode,configuration_evidence_ref,valid_from,valid_until,is_current) VALUES($1,$2,$3,$4,2,'HALF_UP',$5,$6,$7,true)`,
    [profile, seller, policy, tax, id(), validFrom, validUntil],
  );
  const ruleScope = () => ({
    versionRef: id(),
    sellerRef: seller,
    profileVersionRef: profile,
    evidenceRef: id(),
    validFrom,
    validUntil,
  });
  const treatmentAdded: A02SalesTreatment = {
    ...ruleScope(),
    taxTreatmentPolicyVersionRef: tax,
    kind: 'TAX_ADDED',
    rateFraction: p('1', '2'),
  };
  const treatmentIncluded: A02SalesTreatment = {
    ...ruleScope(),
    taxTreatmentPolicyVersionRef: tax,
    kind: 'TAX_INCLUDED',
    rateFraction: p('1'),
  };
  const treatments = [treatmentAdded, treatmentIncluded];
  const priceScope = () => ({
    ...ruleScope(),
    eligibility: 'UNRESTRICTED' as const,
    currency: 'DST' as const,
  });
  const targetRule: A02SalesPriceRule = {
    ...priceScope(),
    method: 'TARGET_MARGIN',
    targetMarginFraction: p('3', '10'),
  };
  const fixedRule: A02SalesPriceRule = {
    ...priceScope(),
    method: 'FIXED',
    amount: '1.01',
    amountMode: 'LINE_TOTAL',
    authoritySide: 'TOTAL',
  };
  const incompatibleUnit: A02SalesPriceRule = {
    ...priceScope(),
    method: 'FIXED',
    amount: '2',
    amountMode: 'PER_SALE_UNIT',
    priceUnit: 'PACK',
    authoritySide: 'BASE',
  };
  const markupRule: A02SalesPriceRule = {
    ...priceScope(),
    method: 'MARKUP',
    markupFraction: p('1', '7'),
  };
  const prices = [targetRule, fixedRule, incompatibleUnit, markupRule];
  for (const [table, list] of [
    ['fixture_l_treatment_rule_version', treatments],
    ['fixture_l_price_rule_version', prices],
  ] as const)
    for (const r of list) {
      await fixture.query(
        `INSERT INTO m5dev.${table}(id,profile_version_ref,valid_from,valid_until,is_current,rule_snapshot) VALUES($1,$2,$3,$4,true,$5::jsonb)`,
        [r.versionRef, profile, validFrom, validUntil, j(r)],
      );
    }
  const catalog = id(),
    treatmentRuleVersionRefs = treatments.map((x) => x.versionRef).sort(),
    priceRuleVersionRefs = prices.map((x) => x.versionRef).sort();
  const catalogDigest = digest({
    profileVersionRef: profile,
    treatmentRuleVersionRefs,
    priceRuleVersionRefs,
  });
  async function insertCatalog(
    cid: string,
    priceIds: readonly string[],
    current = true,
  ) {
    await fixture.query(
      `INSERT INTO m5dev.fixture_l_catalog_version(id,profile_version_ref,is_current,valid_from,valid_until,treatment_rule_refs,price_rule_refs,catalog_digest) VALUES($1,$2,$3,$4,$5,$6::uuid[],$7::uuid[],$8)`,
      [
        cid,
        profile,
        current,
        validFrom,
        validUntil,
        treatmentRuleVersionRefs,
        priceIds,
        digest({
          profileVersionRef: profile,
          treatmentRuleVersionRefs,
          priceRuleVersionRefs: priceIds,
        }),
      ],
    );
  }
  await insertCatalog(catalog, priceRuleVersionRefs);
  await denied(
    fixture,
    () => insertCatalog(id(), [targetRule.versionRef]),
    /fixture_l_one_current_catalog/,
  );
  const baseC = old.input_snapshot as A02SalesPricingInput['composition'];
  assert.equal(baseC.coverage.kind, 'EXPLICIT');
  if (baseC.coverage.kind !== 'EXPLICIT')
    throw Error('expected C04 explicit fixture');
  const saleA = baseC.coverage.salesLines.find((x) => x.saleQuantity === '2'),
    saleB = baseC.coverage.salesLines.find((x) => x.saleQuantity === '3');
  assert(saleA && saleB);
  const a = saleA.salesLineRef;
  const na = () => ({
    kind: 'EXPLICIT_NOT_APPLICABLE',
    reason: 'Explicit unrestricted fictional example',
    evidenceRef: id(),
  });
  const lineContexts = baseC.coverage.salesLines
    .map((x) => ({
      salesLineRef: x.salesLineRef,
      saleQuantity: x.saleQuantity,
      saleUnit: x.saleUnit,
      segment: na(),
      category: na(),
      brand: na(),
    }))
    .sort((x, y) => (x.salesLineRef < y.salesLineRef ? -1 : 1));
  const discountPlan = id(),
    discountEvidence = id(),
    pricingPlan = id();
  const stages: A02SalesDiscountStage[] = [
    {
      discountRef: id(),
      versionRef: id(),
      ordinal: 1,
      targetSalesLineRefs: [a],
      evidenceRef: id(),
      method: 'FIXED_ON_RUNNING_AUTHORITY',
      currency: 'DST',
      authoritySide: 'BASE',
      totalAmount: p('1', '7'),
      allocations: [{ salesLineRef: a, amount: p('1', '7') }],
    },
    {
      discountRef: id(),
      versionRef: id(),
      ordinal: 0,
      targetSalesLineRefs: [a],
      evidenceRef: id(),
      method: 'PERCENT_ON_RUNNING_AUTHORITY',
      fraction: p('1', '10'),
    },
  ];
  await fixture.query(
    `INSERT INTO m5dev.fixture_l_discount_plan_version(id,profile_version_ref,catalog_id,composition_plan_id,is_current,valid_from,valid_until,stages,evidence_ref) VALUES($1,$2,$3,$4,true,$5,$6,$7::jsonb,$8)`,
    [
      discountPlan,
      profile,
      catalog,
      cplan,
      validFrom,
      validUntil,
      j(stages),
      discountEvidence,
    ],
  );
  const planDigest = digest({
    profileVersionRef: profile,
    catalogVersionRef: catalog,
    compositionPlanVersionRef: cplan,
    discountPlanVersionRef: discountPlan,
    lineContexts,
  });
  await fixture.query(
    `INSERT INTO m5dev.fixture_l_pricing_plan_version(id,profile_version_ref,catalog_id,composition_plan_id,discount_plan_id,is_current,valid_from,valid_until,line_contexts,plan_digest) VALUES($1,$2,$3,$4,$5,true,$6,$7,$8::jsonb,$9)`,
    [
      pricingPlan,
      profile,
      catalog,
      cplan,
      discountPlan,
      validFrom,
      validUntil,
      j(lineContexts),
      planDigest,
    ],
  );
  await denied(
    fixture,
    () =>
      fixture.query(
        'UPDATE m5dev.fixture_l_price_rule_version SET rule_snapshot=rule_snapshot WHERE id=$1',
        [targetRule.versionRef],
      ),
    /permission denied/,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'UPDATE m5dev.fixture_l_catalog_version SET id=id WHERE id=$1',
        [catalog],
      ),
    /A02_L_FIXTURE_IMMUTABLE/,
  );
  let parentDraft = String(old.draft),
    parentVersion = Number(old.version),
    newDraft = id(),
    generation = parentVersion + 1,
    no = Number(old.no) + 1;
  async function draft(
    fault?: 'badCandidates' | 'noL' | 'noAudit' | 'wrongDigest',
    pricing = pricingPlan,
    afterCas?: () => Promise<void>,
  ) {
    const at = await stamp();
    await runtime.query(
      `INSERT INTO m5dev.draft_version(id,costing_id,no,parent_draft_id,technical_basis_ref,technical_basis_digest,seller_profile_ref,seller_ref,currency,input_digest,created_by,created_at,root_version_at_creation,cost_basis_policy_ref,composition_profile,sales_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'DST',$9,$10,$11,$12,$13,'A02_C_V1','A02_L_V1')`,
      [
        newDraft,
        root,
        no,
        parentDraft,
        tech,
        old.tech_digest,
        profile,
        seller,
        digest(['synthetic-l', newDraft]),
        actor,
        at,
        generation,
        policy,
      ],
    );
    for (const o of procTemplate.occurrences) {
      assert(o.choice.kind === 'A02_CHOICE');
      const prev = o.choice.receipt;
      const cr = {
        ...prev,
        receiptRef: id(),
        originalDraftVersionRef: newDraft,
        unitConfirmation: { ...prev.unitConfirmation, receiptRef: id() },
        billingConfirmation: { ...prev.billingConfirmation, receiptRef: id() },
        amountBasisConfirmation: {
          ...prev.amountBasisConfirmation,
          receiptRef: id(),
        },
        fxConfirmation: { ...prev.fxConfirmation, receiptRef: id() },
      };
      await runtime.query(
        `INSERT INTO m5dev.occurrence(costing_id,draft_id,occurrence_ref,ordinal,product_ref,product_version_ref,quantity,unit) VALUES($1,$2,$3,$4,$5,$6,$7,'PCS')`,
        [
          root,
          newDraft,
          o.occurrenceRef,
          o.ordinal,
          o.productRef,
          o.productVersionRef,
          o.quantity,
        ],
      );
      await runtime.query(
        `INSERT INTO m5dev.a02_choice_receipt(id,costing_id,draft_id,occurrence_ref,offer_revision_ref,receipt_snapshot,selected_by,selected_at,reason) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,'explicit source')`,
        [
          cr.receiptRef,
          root,
          newDraft,
          o.occurrenceRef,
          cr.source.offerRevisionRef,
          j(cr),
          actor,
          at,
        ],
      );
      await runtime.query(
        `INSERT INTO m5dev.a02_choice_binding(id,costing_id,draft_id,occurrence_ref,mode,receipt_id,parent_binding_id,decided_by,decided_at,reason) VALUES($1,$2,$3,$4,'NEW_CHOICE',$5,NULL,$6,$7,'explicit source')`,
        [id(), root, newDraft, o.occurrenceRef, cr.receiptRef, actor, at],
      );
    }
    const cReason = 'explicit composition selection';
    const oldReceipt = old.confirmation_receipt as {
      confirmations: {
        kind: string;
        subjectRef: string;
        evidenceRef: string;
        receiptRef: string;
      }[];
      costVersions: { costOccurrenceRef: string; costVersionRef: string }[];
    };
    const cAdoption = {
      planAdoptionRef: id(),
      confirmations: oldReceipt.confirmations.map((x) => ({
        ...x,
        receiptRef: id(),
      })),
      costVersions: oldReceipt.costVersions.map((x) => ({
        ...x,
        costVersionRef: id(),
      })),
    };
    const cLocked = (
      await one(
        runtime,
        `SELECT m5dev.c_locked_plan(d,$2,$3) ps FROM m5dev.draft_version d WHERE id=$1`,
        [newDraft, cplan, at],
      )
    ).ps;
    const cInput = (
      await one(
        runtime,
        `SELECT m5dev.c_materialized_input(d,$2::jsonb,$3::jsonb,$4,$5,$6) v FROM m5dev.draft_version d WHERE id=$1`,
        [newDraft, j(cLocked), j(cAdoption), actor, at, cReason],
      )
    ).v;
    await runtime.query(
      `INSERT INTO m5dev.c_draft_input(draft_id,costing_id,kind,plan_id,plan_snapshot,confirmation_receipt,actor_id,created_at,reason,input_snapshot,input_digest) VALUES($1,$2,'SELECT_PLAN',$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9::jsonb,$10)`,
      [
        newDraft,
        root,
        cplan,
        j(cLocked),
        j(cAdoption),
        actor,
        at,
        cReason,
        j(cInput),
        digest(cInput),
      ],
    );
    const reason = 'explicit synthetic sale pricing';
    const lAdoption = {
      planAdoptionRef: id(),
      lineDecisions: lineContexts.map((ctx) => {
        const first = ctx.salesLineRef === a,
          t = first ? treatmentAdded : treatmentIncluded,
          r = first ? targetRule : fixedRule;
        const candidateRuleVersionRefs = prices
          .filter(
            (x) =>
              x.method !== 'FIXED' ||
              ((x.amountMode === 'LINE_TOTAL' ||
                x.priceUnit === ctx.saleUnit) &&
                x.authoritySide === (first ? 'BASE' : 'TOTAL')),
          )
          .map((x) => x.versionRef)
          .sort();
        if (fault === 'badCandidates' && first) {
          candidateRuleVersionRefs.push(incompatibleUnit.versionRef);
          candidateRuleVersionRefs.sort();
        }
        return {
          salesLineRef: ctx.salesLineRef,
          treatmentChoice: {
            kind: 'SELECTED',
            treatmentRuleVersionRef: t.versionRef,
            evidenceRef: t.evidenceRef,
            reason,
            receiptRef: id(),
          },
          ruleChoice: {
            kind: 'SELECTED',
            selectedRuleVersionRef: r.versionRef,
            candidateRuleVersionRefs,
            ruleEvidenceRef: r.evidenceRef,
            reason,
            choiceVersionRef: id(),
          },
        };
      }),
      discountChoice: {
        kind: 'SELECTED',
        discountPlanVersionRef: discountPlan,
        evidenceRef: discountEvidence,
        reason,
        receiptRef: id(),
      },
    };
    const lLocked = (
      await one(
        runtime,
        `SELECT m5dev.l_locked_pricing(d,c,$2,$3,$4::jsonb) ps FROM m5dev.draft_version d JOIN m5dev.c_draft_input c ON c.draft_id=d.id WHERE d.id=$1`,
        [newDraft, pricing, at, j(lAdoption)],
      )
    ).ps;
    const input = (
      await one(
        runtime,
        `SELECT m5dev.l_materialized_input(d,c,$2::jsonb,$3::jsonb,$4,$5,$6) v FROM m5dev.draft_version d JOIN m5dev.c_draft_input c ON c.draft_id=d.id WHERE d.id=$1`,
        [newDraft, j(lLocked), j(lAdoption), actor, at, reason],
      )
    ).v as A02SalesPricingInput;
    if (fault !== 'noL')
      await runtime.query(
        `INSERT INTO m5dev.l_draft_input(draft_id,costing_id,kind,pricing_plan_id,plan_snapshot,adoption_receipt,actor_id,created_at,reason,input_snapshot,input_digest) VALUES($1,$2,'SELECT_PRICING',$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9::jsonb,$10)`,
        [
          newDraft,
          root,
          pricing,
          j(lLocked),
          j(lAdoption),
          actor,
          at,
          reason,
          j(input),
          fault === 'wrongDigest' ? '0'.repeat(64) : digest(input),
        ],
      );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=$1,current_draft_id=$2,current_calculation_id=NULL WHERE id=$3 AND version=$4',
      [generation, newDraft, root, parentVersion],
    );
    await afterCas?.();
    await runtime.query(
      `INSERT INTO m5dev.command_receipt(actor_id,action,scope_id,key,request_digest,result_id,result_version,result_draft_id,created_at) VALUES($1,'SUCCESSOR',$2,$3,$4,$2,$5,$6,$7)`,
      [
        actor,
        root,
        id(),
        digest(['synthetic-l', newDraft]),
        generation,
        newDraft,
        at,
      ],
    );
    if (fault !== 'noAudit')
      await audit('m5.costing.draft.saved', 'DRAFT_SAVED', {
        inquiryId: inquiry,
        draftVersionId: newDraft,
        version: generation,
        occurrenceCount: 2,
        newChoiceCount: 2,
        rebindCount: 0,
        unknownCount: 0,
      });
    return input;
  }
  await denied(
    runtime,
    () => draft('badCandidates'),
    /A02_L_RULE_CANDIDATES_STALE/,
  );
  await denied(runtime, () => draft('noL'), /A02_L_DRAFT_INTENT_REQUIRED/);
  await denied(runtime, () => draft('wrongDigest'), /A02_L_INPUT_SNAPSHOT/);
  await denied(runtime, () => draft('noAudit'), /A02_DRAFT_INCOMPLETE/);
  await owner.query(
    'ALTER TABLE m5dev.l_draft_input DISABLE TRIGGER l_project_draft',
  );
  try {
    await denied(runtime, () => draft(), /A02_L_DRAFT_INTENT_REQUIRED/);
  } finally {
    await owner.query(
      'ALTER TABLE m5dev.l_draft_input ENABLE TRIGGER l_project_draft',
    );
  }
  async function nearPlan() {
    const expiry = String(
        (
          await one(
            fixture,
            "SELECT m5dev.utc_text(clock_timestamp()+interval '5 seconds') expiry",
          )
        ).expiry,
      ),
      plan = id();
    await fixture.query(
      `INSERT INTO m5dev.fixture_l_pricing_plan_version(id,profile_version_ref,catalog_id,composition_plan_id,discount_plan_id,is_current,valid_from,valid_until,line_contexts,plan_digest) VALUES($1,$2,$3,$4,$5,true,$6,$7,$8::jsonb,$9)`,
      [
        plan,
        profile,
        catalog,
        cplan,
        discountPlan,
        validFrom,
        expiry,
        j(lineContexts),
        planDigest,
      ],
    );
    return { plan, expiry };
  }
  async function waitExpired(expiry: string) {
    for (let n = 0; n < 280; n++) {
      if (
        (
          await one(
            owner,
            'SELECT clock_timestamp()>=$1::timestamptz expired',
            [expiry],
          )
        ).expired
      )
        return;
      await sleep(25);
    }
    assert.fail('native sales plan expiry timeout');
  }
  const shortDraft = await nearPlan();
  let draftReachedCas = false;
  await denied(
    runtime,
    () =>
      draft(undefined, shortDraft.plan, async () => {
        draftReachedCas = true;
        await waitExpired(shortDraft.expiry);
      }),
    /A02_L_PLAN_STALE/,
  );
  assert(draftReachedCas);
  let input = await tx(runtime, () => draft()),
    result = calculateA02SalesPricing(input),
    pr = calculateA02Procurement(input.composition.costing.procurement),
    comp = result.compositionResult;
  assert.equal(result.state, 'CALCULATED');
  assert.deepEqual(result.scope.exactCost, p('2589', '55'));
  assert.deepEqual(result.scope.money, {
    baseMinor: '6053',
    componentMinor: '3053',
    totalMinor: '9106',
    base: '60.53',
    component: '30.53',
    total: '91.06',
  });
  assert.deepEqual(
    (
      await one(
        runtime,
        'SELECT m5dev.l_expected_sales($1::jsonb,$2::jsonb) v',
        [j(input), j(comp)],
      )
    ).v,
    result,
  );
  let calcId = id(),
    calcGeneration = generation + 1,
    calcNo = Number(prev.no) + 1,
    parentCalc = String(prev.calc),
    activePricing = pricingPlan;
  async function calc(
    fault?: 'badResult' | 'noL' | 'wrongAudit' | 'noAudit' | 'noCommand',
    afterCas?: () => Promise<void>,
  ) {
    const at = await stamp();
    await runtime.query(
      `INSERT INTO m5dev.calculation_version(id,costing_id,draft_id,no,parent_calculation_id,root_generation,algorithm_version,input_digest,input_snapshot,result_snapshot,state,created_by,created_at,composition_profile,sales_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,'A02_C_V1','A02_L_V1')`,
      [
        calcId,
        root,
        newDraft,
        calcNo,
        parentCalc,
        calcGeneration,
        pr.algorithmVersion,
        digest(input.composition.costing.procurement),
        j(input.composition.costing.procurement),
        j(pr),
        pr.state,
        actor,
        at,
      ],
    );
    for (const l of pr.lines)
      await runtime.query(
        `INSERT INTO m5dev.calculation_line(calculation_id,costing_id,draft_id,occurrence_ref,ordinal,binding_ref,receipt_ref,line_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [
          calcId,
          root,
          newDraft,
          l.occurrenceRef,
          l.ordinal,
          l.bindingRef,
          l.receiptRef,
          j(l),
        ],
      );
    await runtime.query(
      `INSERT INTO m5dev.calculation_scope(calculation_id,costing_id,draft_id,kind,currency,cost_basis_policy_ref,exact_numerator,exact_denominator,scope_snapshot) VALUES($1,$2,$3,'PROCUREMENT_ONLY','DST',$4,$5,$6,$7::jsonb)`,
      [
        calcId,
        root,
        newDraft,
        policy,
        pr.scope.exactCost?.numerator,
        pr.scope.exactCost?.denominator,
        j(pr.scope),
      ],
    );
    await runtime.query(
      `INSERT INTO m5dev.c_calculation_result(calculation_id,costing_id,draft_id,algorithm_version,input_digest,input_snapshot,result_snapshot,state,coverage_state,plan_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)`,
      [
        calcId,
        root,
        newDraft,
        comp.algorithmVersion,
        digest(input.composition),
        j(input.composition),
        j(comp),
        comp.state,
        comp.coverageState,
        cplan,
      ],
    );
    if (fault !== 'noL')
      await runtime.query(
        `INSERT INTO m5dev.l_calculation_result(calculation_id,costing_id,draft_id,algorithm_version,input_digest,input_snapshot,result_snapshot,state,pricing_plan_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9)`,
        [
          calcId,
          root,
          newDraft,
          result.algorithmVersion,
          digest(input),
          j(input),
          j(
            fault === 'badResult'
              ? {
                  ...result,
                  scope: {
                    ...result.scope,
                    money: { ...result.scope.money, total: '0.00' },
                  },
                }
              : result,
          ),
          result.state,
          activePricing,
        ],
      );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=$1,current_calculation_id=$2 WHERE id=$3 AND version=$4',
      [calcGeneration, calcId, root, generation],
    );
    await afterCas?.();
    if (fault !== 'noCommand')
      await runtime.query(
        `INSERT INTO m5dev.calculation_command_receipt(actor_id,scope_id,key,request_digest,result_id,result_version,result_draft_id,result_calculation_id,created_at) VALUES($1,$2,$3,$4,$2,$5,$6,$7,$8)`,
        [
          actor,
          root,
          id(),
          digest(['synthetic-l-calc', newDraft]),
          calcGeneration,
          newDraft,
          calcId,
          at,
        ],
      );
    const base = {
      inquiryId: inquiry,
      draftVersionId: newDraft,
      calculationVersionId: calcId,
      version: calcGeneration,
    };
    if (fault === 'wrongAudit')
      await audit(
        'm5.costing.composition.calculated',
        'COST_COMPOSITION_CALCULATED',
        {
          ...base,
          procurementOccurrenceCount: 2,
          costOccurrenceCount: 3,
          allocatedRecipientCount: 2,
          coveragePortionCount: 2,
          coverageState: 'VALIDATED',
          state: 'CALCULATED',
        },
      );
    else if (fault !== 'noAudit' && fault !== 'noCommand')
      await audit(
        'm5.costing.sales.calculated',
        'SALES_ARITHMETIC_CALCULATED',
        {
          ...base,
          salesLineCount: 2,
          calculatedCount: 2,
          incompleteCount: 0,
          coverageState: 'VALIDATED',
          state: 'CALCULATED',
        },
      );
  }
  await denied(runtime, () => calc('badResult'), /A02_L_RESULT_MISMATCH/);
  await denied(runtime, () => calc('noL'), /A02_L_CALCULATION_REQUIRED/);
  await denied(runtime, () => calc('wrongAudit'), /A02_L_WRONG_AUDIT_ACTION/);
  await denied(runtime, () => calc('noAudit'), /A02_L_CALCULATION_INCOMPLETE/);
  await denied(runtime, () => calc('noCommand'), /A02_CALCULATION_INCOMPLETE/);
  await owner.query(
    'ALTER TABLE m5dev.l_calculation_result DISABLE TRIGGER l_project_calculation',
  );
  try {
    await denied(runtime, () => calc(), /A02_L_CALCULATION_REQUIRED/);
  } finally {
    await owner.query(
      'ALTER TABLE m5dev.l_calculation_result ENABLE TRIGGER l_project_calculation',
    );
  }
  await tx(runtime, () => calc());
  assert.deepEqual(
    (
      await one(
        runtime,
        'SELECT result_snapshot FROM m5dev.l_calculation_result WHERE calculation_id=$1',
        [calcId],
      )
    ).result_snapshot,
    result,
  );
  assert.equal(
    (
      await one(
        owner,
        'SELECT count(*)::int n FROM m5dev.l_calculation_line WHERE calculation_id=$1',
        [calcId],
      )
    ).n,
    2,
  );
  assert.equal(
    (
      await one(
        owner,
        'SELECT count(*)::int n FROM m5dev.l_calculation_discount_trace WHERE calculation_id=$1',
        [calcId],
      )
    ).n,
    2,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'UPDATE m5dev.l_calculation_result SET result_snapshot=result_snapshot WHERE calculation_id=$1',
        [calcId],
      ),
    /permission denied/,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'DELETE FROM m5dev.l_calculation_line WHERE calculation_id=$1',
        [calcId],
      ),
    /permission denied/,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'INSERT INTO m5dev.l_calculation_line SELECT * FROM m5dev.l_calculation_line WHERE calculation_id=$1 LIMIT 1',
        [calcId],
      ),
    /permission denied/,
  );
  // A second explicit successor with short-lived pricing plan. Its valid
  // arithmetic must not seal once the L plan expires after root CAS.
  const acceptedCalc = calcId,
    acceptedDraft = newDraft,
    acceptedResult = result;
  const shortCalculation = await nearPlan();
  parentDraft = newDraft;
  parentVersion = calcGeneration;
  newDraft = id();
  generation = parentVersion + 1;
  no++;
  input = await tx(runtime, () => draft(undefined, shortCalculation.plan));
  result = calculateA02SalesPricing(input);
  pr = calculateA02Procurement(input.composition.costing.procurement);
  comp = result.compositionResult;
  assert.deepEqual(result.scope.money, acceptedResult.scope.money);
  parentCalc = acceptedCalc;
  calcId = id();
  calcGeneration = generation + 1;
  calcNo++;
  activePricing = shortCalculation.plan;
  let calcReachedCas = false;
  await denied(
    runtime,
    () =>
      calc(undefined, async () => {
        calcReachedCas = true;
        await waitExpired(shortCalculation.expiry);
      }),
    /A02_L_PLAN_STALE/,
  );
  assert(calcReachedCas);
  // An explicitly retired catalog cannot be selected as "current" even with
  // unchanged source facts. Older calculation stays byte-identical.
  const nextCatalog = id();
  await tx(fixture, async () => {
    await fixture.query(
      'UPDATE m5dev.fixture_l_catalog_version SET is_current=false WHERE id=$1',
      [catalog],
    );
    await insertCatalog(nextCatalog, priceRuleVersionRefs);
  });
  await denied(
    runtime,
    async () => {
      const now = await stamp();
      await runtime.query(
        `SELECT m5dev.l_locked_pricing(d,c,$2,$3,l.adoption_receipt) FROM m5dev.draft_version d JOIN m5dev.c_draft_input c ON c.draft_id=d.id JOIN m5dev.l_draft_input l ON l.draft_id=d.id WHERE d.id=$1`,
        [acceptedDraft, pricingPlan, now],
      );
    },
    /A02_L_PLAN_STALE/,
  );
  // Retire the successor and try reviving the predecessor in one transaction
  // to prove the one-way guard itself, not merely unique-current conflict.
  await denied(
    fixture,
    async () => {
      await fixture.query(
        'UPDATE m5dev.fixture_l_catalog_version SET is_current=false WHERE id=$1',
        [nextCatalog],
      );
      await fixture.query(
        'UPDATE m5dev.fixture_l_catalog_version SET is_current=true WHERE id=$1',
        [catalog],
      );
    },
    /A02_L_FIXTURE_RETIRED/,
  );
  assert.equal(
    (
      await one(
        fixture,
        'SELECT id::text id FROM m5dev.fixture_l_catalog_version WHERE profile_version_ref=$1 AND is_current',
        [profile],
      )
    ).id,
    nextCatalog,
  );
  await denied(
    fixture,
    async () => {
      await fixture.query(
        'UPDATE m5dev.fixture_l_pricing_plan_version SET is_current=false WHERE id=$1',
        [pricingPlan],
      );
      await fixture.query(
        'UPDATE m5dev.fixture_l_pricing_plan_version SET is_current=true WHERE id=$1',
        [pricingPlan],
      );
    },
    /A02_L_FIXTURE_RETIRED/,
  );
  assert.deepEqual(
    (
      await one(
        runtime,
        'SELECT result_snapshot FROM m5dev.l_calculation_result WHERE calculation_id=$1',
        [acceptedCalc],
      )
    ).result_snapshot,
    acceptedResult,
  );
  return {
    sqlDenies: denies,
    exactCost: '2589/55',
    exactSales: { base: '60.53', component: '30.53', total: '91.06' },
    nonterminatingTargetMethod: true,
    authorityFirstTie: true,
    duplicateCurrentCatalogDenied: true,
    retiredCatalogDenied: true,
    retiredVersionRevivalDenied: 2,
    finalDraftPlanExpiryDenied: true,
    finalCalcPlanExpiryDenied: true,
    missingProjectionDenied: 2,
    atomicHistory: true,
    computedProjections: true,
    immutable: true,
    catalogDigest,
  };
}
