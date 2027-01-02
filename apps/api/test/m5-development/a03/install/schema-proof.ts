/** Direct native 06 proof, using only this runner's genuine L05 predecessor. */
import assert from 'node:assert/strict';
import { randomUUID as id } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from 'pg';
import { digest } from '../../costing.dto.js';
import {
  calculateA02Procurement,
  type A02ProcurementInput,
} from '../../a02/procurement.js';
import {
  calculateA02SalesPricing,
  type A02SalesPricingInput,
  type A02SalesTreatment,
  type A02SalesPriceRule,
  type A02SalesDiscountStage,
} from '../../a02/sales-pricing.js';
import {
  assertA03ReadTarget,
  assertA03FixtureTarget,
  type A03Receipt,
} from './ownership.js';
import {
  evaluateA03MarginControl,
  type A03MarginInput,
  type A03MarginSelection,
  type A03MarginScopeSet,
  type A03MarginPolicy,
  type A03MarginCheck,
  type A03MarginDecision,
} from '../margin-assessment.js';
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
export async function runA03SchemaProof(
  owner: Client,
  runtime: Client,
  fixture: Client,
  receipt: A03Receipt,
) {
  await assertA03ReadTarget(runtime, receipt, 'stdu_runtime');
  await assertA03FixtureTarget(fixture, receipt);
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
        `SELECT jsonb_build_object('root',(SELECT to_jsonb(r) FROM m5dev.costing_root r WHERE id=$1),'drafts',(SELECT jsonb_agg(to_jsonb(d) ORDER BY no) FROM m5dev.draft_version d WHERE costing_id=$1),'calcs',(SELECT jsonb_agg(to_jsonb(c) ORDER BY no) FROM m5dev.calculation_version c WHERE costing_id=$1),'pReceipts',(SELECT count(*) FROM m5dev.a02_choice_receipt WHERE costing_id=$1),'pBindings',(SELECT count(*) FROM m5dev.a02_choice_binding WHERE costing_id=$1),'cInputs',(SELECT count(*) FROM m5dev.c_draft_input WHERE costing_id=$1),'cResults',(SELECT jsonb_agg(to_jsonb(c) ORDER BY calculation_id) FROM m5dev.c_calculation_result c WHERE costing_id=$1),'lInputs',(SELECT count(*) FROM m5dev.l_draft_input WHERE costing_id=$1),'lResults',(SELECT jsonb_agg(to_jsonb(c) ORDER BY calculation_id) FROM m5dev.l_calculation_result c WHERE costing_id=$1),'commands',(SELECT count(*) FROM m5dev.command_receipt WHERE result_id=$1),'calcCommands',(SELECT count(*) FROM m5dev.calculation_command_receipt WHERE result_id=$1),'audits',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.audit_event x WHERE entity_id=$1 AND outcome='SUCCESS'),'mDrafts',(SELECT jsonb_agg(to_jsonb(x) ORDER BY draft_id) FROM m5dev.m_draft_input x WHERE costing_id=$1),'mCalcs',(SELECT jsonb_agg(to_jsonb(x) ORDER BY calculation_id) FROM m5dev.m_calculation_result x WHERE costing_id=$1),'mChecks',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM m5dev.m_check x WHERE costing_id=$1),'mAssessments',(SELECT jsonb_agg(to_jsonb(x) ORDER BY root_generation) FROM m5dev.m_assessment x WHERE costing_id=$1),'mDecisions',(SELECT jsonb_agg(to_jsonb(x) ORDER BY root_generation) FROM m5dev.m_decision x WHERE costing_id=$1),'mCommands',(SELECT jsonb_agg(to_jsonb(x) ORDER BY result_version) FROM m5dev.m_decision_command_receipt x WHERE result_id=$1),'mSources',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM m5dev.fixture_m_scope_set_version x),'mPolicies',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM m5dev.fixture_m_policy_version x)) v`,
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
  async function audit(
    action: string,
    reason: string,
    changes: unknown,
    who = actor,
  ) {
    await runtime.query(
      `INSERT INTO public.audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,'Costing',$4,'SUCCESS',$5,$6,$7::jsonb)`,
      [id(), who, action, root, reason, id(), j(changes)],
    );
  }
  const cat = await one(
    fixture,
    `SELECT id::text id FROM m5dev.fixture_l_catalog_version WHERE profile_version_ref=$1 AND is_current`,
    [profile],
  );
  const catalog = String(cat.id);
  const treatments = (
    await fixture.query(
      `SELECT r.rule_snapshot FROM m5dev.fixture_l_treatment_rule_version r JOIN m5dev.fixture_l_catalog_version c ON r.id=ANY(c.treatment_rule_refs) WHERE c.id=$1 ORDER BY r.id`,
      [catalog],
    )
  ).rows.map((r) => r.rule_snapshot as A02SalesTreatment);
  const prices = (
    await fixture.query(
      `SELECT r.rule_snapshot FROM m5dev.fixture_l_price_rule_version r JOIN m5dev.fixture_l_catalog_version c ON r.id=ANY(c.price_rule_refs) WHERE c.id=$1 ORDER BY r.id`,
      [catalog],
    )
  ).rows.map((r) => r.rule_snapshot as A02SalesPriceRule);
  const treatmentAdded = treatments.find((r) => r.kind === 'TAX_ADDED'),
    treatmentIncluded = treatments.find((r) => r.kind === 'TAX_INCLUDED'),
    targetRule = prices.find((r) => r.method === 'TARGET_MARGIN'),
    fixedRule = prices.find(
      (r) =>
        r.method === 'FIXED' &&
        r.amountMode === 'LINE_TOTAL' &&
        r.authoritySide === 'TOTAL',
    );
  assert(treatmentAdded && treatmentIncluded && targetRule && fixedRule);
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
  const sec = baseC.coverage.sections.find((x) => x.salesLineRefs.includes(a));
  assert(sec);
  const requiredScopes: A03MarginScopeSet['requiredScopes'] = [
    { scopeKind: 'LINE', scopeRef: a, salesLineRefs: [a] },
    {
      scopeKind: 'SECTION',
      scopeRef: sec.sectionRef,
      salesLineRefs: sec.salesLineRefs,
    },
    {
      scopeKind: 'WHOLE',
      scopeRef: id(),
      salesLineRefs: baseC.coverage.salesLines.map((x) => x.salesLineRef),
    },
  ];
  const scopeRoot = id();
  let scopeOrdinal = 0;
  async function seedMargin(expiry = validUntil, retire?: string) {
    const scopeSet: A03MarginScopeSet = {
      scopeSetVersionRef: id(),
      technicalBasisRef: tech,
      sellerRef: seller,
      profileVersionRef: profile,
      costBasisPolicyVersionRef: policy,
      currency: 'DST',
      evidenceRef: id(),
      confirmedBy: actor,
      confirmedAt: validFrom,
      validFrom,
      validUntil: expiry,
      requiredScopes,
    };
    const policies: A03MarginPolicy[] = requiredScopes.map((s, i) => ({
      scopeKind: s.scopeKind,
      scopeRef: s.scopeRef,
      policyVersionRef: id(),
      scopeSetVersionRef: scopeSet.scopeSetVersionRef,
      minimumMarginFraction: i < 2 ? p('1', '2') : p('0'),
      evidenceRef: id(),
      confirmedBy: actor,
      confirmedAt: validFrom,
      validFrom,
      validUntil: expiry,
    }));
    await tx(fixture, async () => {
      if (retire)
        await fixture.query(
          'UPDATE m5dev.fixture_m_scope_set_version SET is_current=false WHERE id=$1',
          [retire],
        );
      await fixture.query(
        `INSERT INTO m5dev.fixture_m_scope_set_version(id,root_ref,version_no,technical_basis_id,seller_ref,seller_profile_version_id,cost_basis_policy_version_id,composition_plan_id,pricing_plan_id,valid_from,valid_until,is_current,scope_snapshot,scope_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12::jsonb,$13)`,
        [
          scopeSet.scopeSetVersionRef,
          scopeRoot,
          scopeOrdinal + 1,
          tech,
          seller,
          profile,
          policy,
          cplan,
          pricingPlan,
          validFrom,
          expiry,
          j(scopeSet),
          digest(scopeSet),
        ],
      );
      for (const po of policies)
        await fixture.query(
          `INSERT INTO m5dev.fixture_m_policy_version(id,root_ref,version_no,scope_set_id,scope_kind,scope_ref,valid_from,valid_until,is_current,policy_snapshot,policy_digest) VALUES($1,$2,1,$3,$4,$5,$6,$7,true,$8::jsonb,$9)`,
          [
            po.policyVersionRef,
            id(),
            scopeSet.scopeSetVersionRef,
            po.scopeKind,
            po.scopeRef,
            validFrom,
            expiry,
            j(po),
            digest(po),
          ],
        );
    });
    scopeOrdinal++;
    return { scopeSet, policies };
  }
  let margin = await seedMargin();
  const financial = id(),
    role = id(),
    email = 'a03-native-' + id() + '@example.invalid';
  // Sole explicit synthetic grants for a new independent financial actor.
  await tx(owner, async () => {
    await owner.query(
      `INSERT INTO public.staff_user(id,email,email_normalized,display_name,password_hash,state) VALUES($1,$2,$2,'A03 synthetic financial actor','$argon2id$synthetic-schema-proof-not-login','ACTIVE')`,
      [financial, email],
    );
    await owner.query(
      `INSERT INTO public.role(id,code,name,state) VALUES($1,$2,'A03 synthetic margin','ACTIVE')`,
      [role, 'a03-' + id()],
    );
    await owner.query(
      `INSERT INTO public.user_role(staff_user_id,role_id) VALUES($1,$2)`,
      [financial, role],
    );
    await owner.query(
      `INSERT INTO public.role_permission(role_id,permission_id) SELECT $1,id FROM public.permission WHERE code IN('pricing.margin.decide','pricing.costings.read','suppliers.read','suppliers.offers.read','catalog.products.read','catalog.references.read','sellers.read','inquiries.read_all')`,
      [role],
    );
  });
  assert.equal(
    (
      await one(
        owner,
        'SELECT count(*)::int n FROM public.role_permission WHERE role_id=$1',
        [role],
      )
    ).n,
    8,
  );
  async function draft(
    fault?: 'noM' | 'badBinding' | 'wrongDigest' | 'noAudit' | 'unknown',
    afterCas?: () => Promise<void>,
  ) {
    const current = await one(
      runtime,
      `SELECT r.version,d.id::text draft,d.no FROM m5dev.costing_root r JOIN m5dev.draft_version d ON d.id=r.current_draft_id WHERE r.id=$1`,
      [root],
    );
    const parentDraft = String(current.draft),
      parentVersion = Number(current.version),
      newDraft = id(),
      generation = parentVersion + 1,
      no = Number(current.no) + 1,
      pricing = pricingPlan;
    const at = await stamp();
    await runtime.query(
      `INSERT INTO m5dev.draft_version(id,costing_id,no,parent_draft_id,technical_basis_ref,technical_basis_digest,seller_profile_ref,seller_ref,currency,input_digest,created_by,created_at,root_version_at_creation,cost_basis_policy_ref,composition_profile,sales_profile,margin_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'DST',$9,$10,$11,$12,$13,'A02_C_V1','A02_L_V1','A03_MARGIN_V1')`,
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
        assert(t && r);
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
        digest(input),
      ],
    );
    const marginReason =
      fault === 'unknown'
        ? 'explicit unavailable margin'
        : 'explicit synthetic required policy selection';
    const selection: A03MarginSelection =
      fault === 'unknown'
        ? { kind: 'UNKNOWN', reason: marginReason, evidenceRef: id() }
        : {
            kind: 'SELECTED',
            scopeSet: margin.scopeSet,
            policies: margin.policies,
            bindings: margin.policies.map((po) => ({
              scopeKind: po.scopeKind,
              scopeRef: po.scopeRef,
              policyVersionRef: po.policyVersionRef,
              draftVersionRef: newDraft,
              receiptRef: id(),
              evidenceRef: po.evidenceRef,
              confirmedBy: actor,
              confirmedAt: at,
              reason: marginReason,
            })),
          };
    const snapshot =
      fault === 'badBinding' && selection.kind === 'SELECTED'
        ? { ...selection, bindings: selection.bindings.slice(1) }
        : selection;
    if (fault !== 'noM')
      await runtime.query(
        `INSERT INTO m5dev.m_draft_input(draft_id,costing_id,scope_set_id,selection_snapshot,selection_digest,actor_id,created_at,reason) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8)`,
        [
          newDraft,
          root,
          selection.kind === 'SELECTED'
            ? selection.scopeSet.scopeSetVersionRef
            : null,
          j(snapshot),
          fault === 'wrongDigest' ? '0'.repeat(64) : digest(snapshot),
          actor,
          at,
          marginReason,
        ],
      );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=$1,current_draft_id=$2,current_calculation_id=NULL,current_margin_assessment_id=NULL WHERE id=$3 AND version=$4',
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
    return { input, selection, draft: newDraft, generation };
  }
  async function calc(
    draftResult: Awaited<ReturnType<typeof draft>>,
    fault?:
      | 'badResult'
      | 'noM'
      | 'noAssessment'
      | 'noAudit'
      | 'wrongAudit'
      | 'noCommand',
    afterCas?: () => Promise<void>,
  ) {
    const input = draftResult.input,
      selection = draftResult.selection,
      newDraft = draftResult.draft;
    const current = await one(
      runtime,
      `SELECT version,current_draft_id::text draft FROM m5dev.costing_root WHERE id=$1`,
      [root],
    );
    assert.equal(current.draft, newDraft);
    const parent = await one(
      runtime,
      `SELECT id::text calc,no FROM m5dev.calculation_version WHERE costing_id=$1 ORDER BY no DESC LIMIT 1`,
      [root],
    );
    const generation = Number(current.version),
      calcGeneration = generation + 1,
      calcNo = Number(parent.no) + 1,
      parentCalc = String(parent.calc),
      calcId = id(),
      assessmentId = id(),
      activePricing = pricingPlan;
    const result = calculateA02SalesPricing(input),
      pr = calculateA02Procurement(input.composition.costing.procurement),
      comp = result.compositionResult;
    const at = await stamp();
    await runtime.query(
      `INSERT INTO m5dev.calculation_version(id,costing_id,draft_id,no,parent_calculation_id,root_generation,algorithm_version,input_digest,input_snapshot,result_snapshot,state,created_by,created_at,composition_profile,sales_profile,margin_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,'A02_C_V1','A02_L_V1','A03_MARGIN_V1')`,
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
    await runtime.query(
      `INSERT INTO m5dev.l_calculation_result(calculation_id,costing_id,draft_id,algorithm_version,input_digest,input_snapshot,result_snapshot,state,pricing_plan_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9)`,
      [
        calcId,
        root,
        newDraft,
        result.algorithmVersion,
        digest(input),
        j(input),
        j(result),
        result.state,
        activePricing,
      ],
    );
    const checkRefs =
      selection.kind === 'SELECTED' && result.state === 'CALCULATED'
        ? selection.scopeSet.requiredScopes.map((s) => ({
            scopeKind: s.scopeKind,
            scopeRef: s.scopeRef,
            checkRef: id(),
          }))
        : [];
    const mi: A03MarginInput = {
      kind: 'A03_MARGIN_CONTROL_ONLY_V1',
      calculationVersionRef: calcId,
      calculatedAt: at,
      assessedAt: at,
      sales: input,
      policySelection: selection,
      checkRefs,
      decisions: [],
    };
    const mr = evaluateA03MarginControl(mi);
    if (fault !== 'noM')
      await runtime.query(
        `INSERT INTO m5dev.m_calculation_result(calculation_id,costing_id,draft_id,algorithm_version,selection_digest,initial_input_digest,initial_input_snapshot,initial_result_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)`,
        [
          calcId,
          root,
          newDraft,
          mr.algorithmVersion,
          digest(selection),
          digest(mi),
          j(mi),
          j(
            fault === 'badResult'
              ? {
                  ...mr,
                  checks: mr.checks.map((c, i) =>
                    i === 0 ? { ...c, profit: p('0') } : c,
                  ),
                }
              : mr,
          ),
        ],
      );
    if (fault !== 'noAssessment' && fault !== 'noM')
      await runtime.query(
        `INSERT INTO m5dev.m_assessment(id,costing_id,draft_id,calculation_id,ordinal,parent_assessment_id,root_generation,trigger_decision_id,assessed_by,assessed_at,decision_refs,assessment_input_digest,assessment_snapshot) VALUES($1,$2,$3,$4,1,NULL,$5,NULL,$6,$7,'{}'::uuid[],$8,$9::jsonb)`,
        [
          assessmentId,
          root,
          newDraft,
          calcId,
          calcGeneration,
          actor,
          at,
          digest(mi),
          j(mr.assessment),
        ],
      );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=$1,current_calculation_id=$2,current_margin_assessment_id=$3 WHERE id=$4 AND version=$5',
      [calcGeneration, calcId, assessmentId, root, generation],
    );
    await afterCas?.();
    if (fault !== 'noCommand')
      await runtime.query(
        `INSERT INTO m5dev.calculation_command_receipt(actor_id,scope_id,key,request_digest,result_id,result_version,result_draft_id,result_calculation_id,created_at) VALUES($1,$2,$3,$4,$2,$5,$6,$7,$8)`,
        [
          actor,
          root,
          id(),
          digest(['synthetic-m-calc', calcId]),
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
    else if (fault !== 'noAudit' && fault !== 'noCommand')
      await audit('m5.costing.margin.calculated', 'MARGIN_CONTROL_CALCULATED', {
        ...base,
        assessmentVersionId: assessmentId,
        checkCount: mr.checks.length,
      });
    return {
      mi,
      mr,
      draft: newDraft,
      calcId,
      assessmentId,
      calcGeneration,
      calcNo,
    };
  }
  async function decide(
    target: Awaited<ReturnType<typeof calc>>,
    check: A03MarginCheck,
    outcome: 'APPROVE' | 'REJECT',
    fault?:
      'ungranted' | 'badDigest' | 'badAssessment' | 'noAudit' | 'noCommand',
    afterCas?: () => Promise<void>,
  ) {
    const r = await one(
      runtime,
      'SELECT version,current_margin_assessment_id::text assessment,current_calculation_id::text calc FROM m5dev.costing_root WHERE id=$1',
      [root],
    );
    assert.equal(r.calc, target.calcId);
    const previous = await one(
      runtime,
      'SELECT ordinal FROM m5dev.m_assessment WHERE id=$1',
      [r.assessment],
    );
    const gen = Number(r.version) + 1,
      at = await stamp(),
      who = fault === 'ungranted' ? actor : financial,
      decisionId = id(),
      assessmentId = id();
    const decision: A03MarginDecision = {
      decisionRef: decisionId,
      checkRef: check.checkRef,
      calculationVersionRef: target.calcId,
      policyVersionRef: check.policyVersionRef,
      checkDigest: check.checkDigest,
      outcome,
      reason: 'explicit separate fictional decision',
      decidedBy: who,
      decidedAt: at,
    };
    await runtime.query(
      `INSERT INTO m5dev.m_decision(id,costing_id,draft_id,calculation_id,check_id,policy_version_ref,check_digest,root_generation,previous_assessment_id,outcome,reason,decided_by,decided_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        decisionId,
        root,
        target.draft,
        target.calcId,
        check.checkRef,
        check.policyVersionRef,
        fault === 'badDigest' ? '0'.repeat(64) : check.checkDigest,
        gen,
        r.assessment,
        outcome,
        decision.reason,
        who,
        at,
      ],
    );
    const decisions = (
      await runtime.query(
        `SELECT m5dev.m_decision_snapshot(q) v FROM m5dev.m_decision q WHERE calculation_id=$1 ORDER BY root_generation`,
        [target.calcId],
      )
    ).rows.map((x) => x.v as A03MarginDecision);
    const input = { ...target.mi, assessedAt: at, decisions },
      result = evaluateA03MarginControl(input);
    assert.deepEqual(result.checks, target.mr.checks);
    assert.deepEqual(result.salesResult, target.mr.salesResult);
    await runtime.query(
      `INSERT INTO m5dev.m_assessment(id,costing_id,draft_id,calculation_id,ordinal,parent_assessment_id,root_generation,trigger_decision_id,assessed_by,assessed_at,decision_refs,assessment_input_digest,assessment_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::uuid[],$12,$13::jsonb)`,
      [
        assessmentId,
        root,
        target.draft,
        target.calcId,
        Number(previous.ordinal) + 1,
        r.assessment,
        gen,
        decisionId,
        who,
        at,
        decisions.map((d) => d.decisionRef),
        digest(input),
        j(
          fault === 'badAssessment'
            ? {
                ...result.assessment,
                marginControlSatisfied: true,
                state: 'MARGIN_CONTROL_SATISFIED',
              }
            : result.assessment,
        ),
      ],
    );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=$1,current_margin_assessment_id=$2 WHERE id=$3 AND version=$4 AND current_calculation_id=$5 AND current_margin_assessment_id=$6',
      [gen, assessmentId, root, r.version, target.calcId, r.assessment],
    );
    await afterCas?.();
    if (fault !== 'noCommand')
      await runtime.query(
        `INSERT INTO m5dev.m_decision_command_receipt(actor_id,action,scope_id,key,request_digest,result_id,result_version,result_draft_id,result_calculation_id,result_check_id,result_decision_id,result_assessment_id,created_at) VALUES($1,'MARGIN_DECIDE',$2,$3,$4,$2,$5,$6,$7,$8,$9,$10,$11)`,
        [
          who,
          root,
          id(),
          digest(['synthetic-m-decide', decisionId]),
          gen,
          target.draft,
          target.calcId,
          check.checkRef,
          decisionId,
          assessmentId,
          at,
        ],
      );
    if (fault !== 'noAudit' && fault !== 'noCommand')
      await audit(
        'm5.costing.margin.decided',
        'MARGIN_DECISION_RECORDED',
        {
          inquiryId: inquiry,
          draftVersionId: target.draft,
          calculationVersionId: target.calcId,
          checkId: check.checkRef,
          decisionId,
          assessmentVersionId: assessmentId,
          version: gen,
          outcome,
        },
        who,
      );
    return { decision, result, assessmentId, gen };
  }
  // Structurally independent sealed scope, one current set and policy per
  // exact required scope. Fixture and runtime do not edit immutable facts.
  const invalidSet = {
    ...margin.scopeSet,
    scopeSetVersionRef: id(),
    requiredScopes: margin.scopeSet.requiredScopes.map((s) =>
      s.scopeKind === 'WHOLE' ? { ...s, salesLineRefs: [a] } : s,
    ),
  };
  async function extraSet(s: A03MarginScopeSet, current: boolean) {
    await fixture.query(
      `INSERT INTO m5dev.fixture_m_scope_set_version(id,root_ref,version_no,technical_basis_id,seller_ref,seller_profile_version_id,cost_basis_policy_version_id,composition_plan_id,pricing_plan_id,valid_from,valid_until,is_current,scope_snapshot,scope_digest) VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)`,
      [
        s.scopeSetVersionRef,
        id(),
        tech,
        seller,
        profile,
        policy,
        cplan,
        pricingPlan,
        s.validFrom,
        s.validUntil,
        current,
        j(s),
        digest(s),
      ],
    );
  }
  await denied(
    fixture,
    () => extraSet(invalidSet, false),
    /A03_REQUIRED_SCOPE_MEMBERS/,
  );
  await denied(
    fixture,
    () => extraSet({ ...margin.scopeSet, scopeSetVersionRef: id() }, true),
    /fixture_m_one_current_scope_set/,
  );
  const firstPolicy = margin.policies[0]!;
  const duplicatePolicy = { ...firstPolicy, policyVersionRef: id() };
  await denied(
    fixture,
    () =>
      fixture.query(
        `INSERT INTO m5dev.fixture_m_policy_version(id,root_ref,version_no,scope_set_id,scope_kind,scope_ref,valid_from,valid_until,is_current,policy_snapshot,policy_digest) VALUES($1,$2,1,$3,$4,$5,$6,$7,true,$8::jsonb,$9)`,
        [
          duplicatePolicy.policyVersionRef,
          id(),
          margin.scopeSet.scopeSetVersionRef,
          duplicatePolicy.scopeKind,
          duplicatePolicy.scopeRef,
          validFrom,
          validUntil,
          j(duplicatePolicy),
          digest(duplicatePolicy),
        ],
      ),
    /fixture_m_one_current_policy/,
  );
  await denied(
    fixture,
    () =>
      fixture.query(
        'UPDATE m5dev.fixture_m_policy_version SET policy_snapshot=policy_snapshot WHERE id=$1',
        [firstPolicy.policyVersionRef],
      ),
    /permission denied/,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'UPDATE m5dev.fixture_m_policy_version SET id=id WHERE id=$1',
        [firstPolicy.policyVersionRef],
      ),
    /A03_FIXTURE_IMMUTABLE/,
  );
  await denied(
    fixture,
    async () => {
      await fixture.query(
        'UPDATE m5dev.fixture_m_scope_set_version SET is_current=false WHERE id=$1',
        [margin.scopeSet.scopeSetVersionRef],
      );
      await fixture.query(
        'UPDATE m5dev.fixture_m_scope_set_version SET is_current=true WHERE id=$1',
        [margin.scopeSet.scopeSetVersionRef],
      );
    },
    /A03_FIXTURE_RETIRED/,
  );
  await denied(
    fixture,
    async () => {
      await fixture.query(
        'UPDATE m5dev.fixture_m_policy_version SET is_current=false WHERE id=$1',
        [firstPolicy.policyVersionRef],
      );
      await fixture.query(
        'UPDATE m5dev.fixture_m_policy_version SET is_current=true WHERE id=$1',
        [firstPolicy.policyVersionRef],
      );
    },
    /A03_FIXTURE_RETIRED/,
  );
  await denied(runtime, () => draft('badBinding'), /A03_SELECTION_SCOPE/);
  await denied(
    runtime,
    () => draft('wrongDigest'),
    /A03_DRAFT_INTENT_CONFLICT/,
  );
  await denied(runtime, () => draft('noM'), /A02_ROOT_DRAFT_CONFLICT/);
  await denied(runtime, () => draft('noAudit'), /INCOMPLETE/);
  await owner.query(
    'ALTER TABLE m5dev.m_draft_input DISABLE TRIGGER m_project_draft',
  );
  try {
    await denied(runtime, () => draft(), /A02_ROOT_DRAFT_CONFLICT/);
  } finally {
    await owner.query(
      'ALTER TABLE m5dev.m_draft_input ENABLE TRIGGER m_project_draft',
    );
  }
  const input = await tx(runtime, () => draft());
  await denied(
    runtime,
    () => calc(input, 'badResult'),
    /A03_CALCULATION_RESULT_MISMATCH/,
  );
  await denied(
    runtime,
    () => calc(input, 'noM'),
    /A03_ROOT_CALCULATION_CONFLICT/,
  );
  await denied(runtime, () => calc(input, 'noAssessment'));
  await denied(
    runtime,
    () => calc(input, 'wrongAudit'),
    /A03_WRONG_AUDIT_ACTION/,
  );
  await denied(
    runtime,
    () => calc(input, 'noAudit'),
    /A03_CALCULATION_INCOMPLETE/,
  );
  await denied(runtime, () => calc(input, 'noCommand'), /INCOMPLETE/);
  await owner.query(
    'ALTER TABLE m5dev.m_calculation_result DISABLE TRIGGER m_project_checks',
  );
  try {
    await denied(runtime, () => calc(input), /A03_ASSESSMENT_LINK/);
  } finally {
    await owner.query(
      'ALTER TABLE m5dev.m_calculation_result ENABLE TRIGGER m_project_checks',
    );
  }
  const initial = await tx(runtime, () => calc(input));
  assert.deepEqual(initial.mr.salesResult.scope.exactCost, p('2589', '55'));
  assert.equal(initial.mr.salesResult.scope.money?.base, '60.53');
  assert.equal(initial.mr.assessment.state, 'NEEDS_MARGIN_DECISION');
  const below = initial.mr.checks.filter((c) => c.state === 'BELOW_THRESHOLD'),
    whole = initial.mr.checks.find((c) => c.scopeKind === 'WHOLE');
  assert.equal(below.length, 2);
  assert(whole && whole.state === 'PASS');
  assert.deepEqual(whole.profit, p('14803', '1100'));
  assert.deepEqual(whole.actualMargin, p('14803', '66583'));
  const original = await one(
    owner,
    'SELECT to_jsonb(q) v FROM m5dev.m_calculation_result q WHERE calculation_id=$1',
    [initial.calcId],
  );
  await denied(
    runtime,
    () => decide(initial, below[0]!, 'APPROVE', 'ungranted'),
    /A03_DECIDER_FORBIDDEN/,
  );
  await denied(
    runtime,
    () => decide(initial, whole, 'APPROVE'),
    /A03_DECISION_CONFLICT/,
  );
  await denied(
    runtime,
    () => decide(initial, below[0]!, 'APPROVE', 'badDigest'),
    /A03_DECISION_CONFLICT/,
  );
  await denied(
    runtime,
    () => decide(initial, below[0]!, 'APPROVE', 'badAssessment'),
    /A03_ASSESSMENT_MISMATCH/,
  );
  await denied(
    runtime,
    () => decide(initial, below[0]!, 'APPROVE', 'noAudit'),
    /A03_DECISION_INCOMPLETE/,
  );
  await denied(
    runtime,
    () => decide(initial, below[0]!, 'APPROVE', 'noCommand'),
    /INCOMPLETE/,
  );
  const approved = await tx(runtime, () =>
    decide(initial, below[0]!, 'APPROVE'),
  );
  assert.equal(approved.result.assessment.state, 'NEEDS_MARGIN_DECISION');
  assert.deepEqual(approved.result.assessment.applicableDecisionRefs, [
    approved.decision.decisionRef,
  ]);
  await denied(
    runtime,
    () => decide(initial, below[0]!, 'REJECT'),
    /A03_DECISION_CONFLICT/,
  );
  const rejected = await tx(runtime, () =>
    decide(initial, below[1]!, 'REJECT'),
  );
  assert.equal(rejected.gen, initial.calcGeneration + 2);
  assert.equal(rejected.result.assessment.state, 'NEEDS_MARGIN_DECISION');
  assert.equal(rejected.result.assessment.applicableDecisionRefs.length, 2);
  assert.deepEqual(
    (
      await one(
        owner,
        'SELECT to_jsonb(q) v FROM m5dev.m_calculation_result q WHERE calculation_id=$1',
        [initial.calcId],
      )
    ).v,
    original.v,
  );
  assert.deepEqual(
    await one(
      owner,
      'SELECT version,current_calculation_id::text calc,current_margin_assessment_id::text assessment FROM m5dev.costing_root WHERE id=$1',
      [root],
    ),
    {
      version: rejected.gen,
      calc: initial.calcId,
      assessment: rejected.assessmentId,
    },
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'UPDATE m5dev.m_assessment SET ordinal=ordinal WHERE id=$1',
        [rejected.assessmentId],
      ),
    /permission denied/,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'INSERT INTO m5dev.m_check SELECT * FROM m5dev.m_check WHERE id=$1',
        [below[0]!.checkRef],
      ),
    /permission denied/,
  );
  const recalculated = await tx(runtime, () => calc(input));
  assert.equal(recalculated.calcGeneration, rejected.gen + 1);
  assert.equal(recalculated.calcNo, initial.calcNo + 1);
  assert.notEqual(recalculated.calcId, initial.calcId);
  assert.deepEqual(recalculated.mr.salesResult, initial.mr.salesResult);
  assert.deepEqual(recalculated.mr.assessment.applicableDecisionRefs, []);
  assert.equal(recalculated.mr.assessment.state, 'NEEDS_MARGIN_DECISION');
  assert(
    recalculated.mr.checks.every(
      (c) => !initial.mr.checks.some((o) => o.checkRef === c.checkRef),
    ),
  );
  assert.equal(
    (
      await one(
        owner,
        'SELECT count(*)::int n FROM m5dev.m_decision WHERE calculation_id=$1',
        [initial.calcId],
      )
    ).n,
    2,
  );
  const unknown = await tx(runtime, () => draft('unknown'));
  const unknownCalc = await tx(runtime, () => calc(unknown));
  assert.deepEqual(unknownCalc.mr.checks, []);
  assert.equal(unknownCalc.mr.assessment.state, 'MARGIN_POLICY_UNRESOLVED');
  async function shortMargin() {
    const expiry = String(
      (
        await one(
          fixture,
          "SELECT m5dev.utc_text(clock_timestamp()+interval '5 seconds') expiry",
        )
      ).expiry,
    );
    margin = await seedMargin(expiry, margin.scopeSet.scopeSetVersionRef);
    return expiry;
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
    assert.fail('native margin plan expiry timeout');
  }
  let afterDraft = false,
    afterCalc = false,
    afterDecision = false;
  const shortDraft = await shortMargin();
  await denied(
    runtime,
    () =>
      draft(undefined, async () => {
        afterDraft = true;
        await waitExpired(shortDraft);
      }),
    /A03_SCOPE_SET_STALE/,
  );
  assert(afterDraft);
  const shortCalc = await shortMargin(),
    shortInput = await tx(runtime, () => draft());
  await denied(
    runtime,
    () =>
      calc(shortInput, undefined, async () => {
        afterCalc = true;
        await waitExpired(shortCalc);
      }),
    /A03_SCOPE_SET_STALE/,
  );
  assert(afterCalc);
  const shortDecision = await shortMargin(),
    decisionInput = await tx(runtime, () => draft()),
    decisionCalc = await tx(runtime, () => calc(decisionInput));
  const lastBelow = decisionCalc.mr.checks.find(
    (c) => c.state === 'BELOW_THRESHOLD',
  );
  assert(lastBelow);
  await denied(
    runtime,
    () =>
      decide(decisionCalc, lastBelow, 'APPROVE', undefined, async () => {
        afterDecision = true;
        await waitExpired(shortDecision);
      }),
    /A03_SCOPE_SET_STALE/,
  );
  assert(afterDecision);
  assert.deepEqual(
    (
      await one(
        owner,
        'SELECT to_jsonb(q) v FROM m5dev.m_calculation_result q WHERE calculation_id=$1',
        [initial.calcId],
      )
    ).v,
    original.v,
  );
  return {
    sqlDenies: denies,
    exactCost: '2589/55',
    net: '60.53',
    profit: '14803/1100',
    wholeMargin: '14803/66583',
    separateActorGrant: true,
    ungrantedActorDenied: true,
    twoDecisionsPreserveCalculation: true,
    rejectRecalculationFreshChecks: true,
    unknownPolicyNoChecks: true,
    fixtureRevivalDenies: 2,
    missingProjectionDenied: 2,
    postCasDraftExpiryDenied: afterDraft,
    postCasCalculationExpiryDenied: afterCalc,
    postCasDecisionExpiryDenied: afterDecision,
    atomicHistory: true,
    computedProjections: true,
    immutable: true,
  };
}
