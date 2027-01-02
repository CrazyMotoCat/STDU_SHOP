/** Test-owned 04 direct numeric/provenance checks after genuine 03 predecessor. */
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
  calculateA02CommercialCoverage,
  type A02CommercialCoverageInput,
} from '../../commercial-coverage.js';
import {
  assertA02CFixtureTarget,
  assertA02CReadTarget,
  type A02CReceipt,
} from './ownership.js';
const j = JSON.stringify;
const pair = (numerator: string, denominator = '1') => ({
  numerator,
  denominator,
});
async function one(c: Client, sql: string, args: unknown[] = []) {
  const x = await c.query(sql, args);
  assert.equal(x.rows.length, 1);
  return x.rows[0]!;
}
async function tx<T>(c: Client, fn: () => Promise<T>) {
  await c.query('BEGIN');
  try {
    const x = await fn();
    await c.query('COMMIT');
    return x;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}
export async function runA02CSchemaProof(
  owner: Client,
  runtime: Client,
  fixture: Client,
  receipt: A02CReceipt,
) {
  await assertA02CReadTarget(runtime, receipt, 'stdu_runtime');
  await assertA02CFixtureTarget(fixture, receipt);
  const old = await one(
    owner,
    `SELECT r.id::text root,r.inquiry_id::text inquiry,r.version,d.id::text draft,d.no,d.technical_basis_ref::text tech,d.technical_basis_digest tech_digest,d.seller_profile_ref::text seller_profile,d.seller_ref::text seller,d.created_by::text actor,d.cost_basis_policy_ref::text policy FROM m5dev.costing_root r JOIN m5dev.draft_version d ON d.id=r.current_draft_id`,
  );
  const root = String(old.root),
    inquiry = String(old.inquiry),
    tech = String(old.tech),
    seller = String(old.seller),
    profile = String(old.seller_profile),
    actor = String(old.actor),
    policy = String(old.policy);
  const pOld = await one(
    owner,
    `SELECT input_snapshot, result_snapshot, id::text calc,no FROM m5dev.calculation_version WHERE costing_id=$1 AND state='CALCULATED' ORDER BY no DESC LIMIT 1`,
    [root],
  );
  const procTemplate = pOld.input_snapshot as A02ProcurementInput;
  assert.equal(procTemplate.occurrences.length, 2);
  assert.deepEqual(pOld.result_snapshot.scope.exactCost, pair('333', '11'));
  const [first, second] = procTemplate.occurrences;
  assert(first && second);
  const p1 = first,
    p2 = second;
  const time = await one(
    fixture,
    `SELECT m5dev.utc_text(clock_timestamp()-interval '2 hours') past,m5dev.utc_text(clock_timestamp()+interval '10 minutes') future,m5dev.utc_text(clock_timestamp()+interval '20 minutes') expiry`,
  );
  const past = String(time.past),
    future = String(time.future),
    expiry = String(time.expiry);
  const stamp = async () =>
    String(
      (await one(runtime, 'SELECT m5dev.utc_text(clock_timestamp()) at')).at,
    );
  const snapshot = async () =>
    (
      await one(
        owner,
        `SELECT jsonb_build_object('root',(SELECT to_jsonb(r) FROM m5dev.costing_root r WHERE id=$1),'drafts',(SELECT jsonb_agg(to_jsonb(d) ORDER BY no) FROM m5dev.draft_version d WHERE costing_id=$1),'calcs',(SELECT jsonb_agg(to_jsonb(c) ORDER BY no) FROM m5dev.calculation_version c WHERE costing_id=$1),'receipts',(SELECT count(*) FROM m5dev.a02_choice_receipt WHERE costing_id=$1),'bindings',(SELECT count(*) FROM m5dev.a02_choice_binding WHERE costing_id=$1),'cInputs',(SELECT count(*) FROM m5dev.c_draft_input WHERE costing_id=$1),'cResults',(SELECT count(*) FROM m5dev.c_calculation_result WHERE costing_id=$1),'pCommands',(SELECT count(*) FROM m5dev.calculation_command_receipt WHERE result_id=$1),'commands',(SELECT count(*) FROM m5dev.command_receipt WHERE result_id=$1),'audits',(SELECT count(*) FROM public.audit_event WHERE entity_id=$1 AND outcome='SUCCESS')) v`,
        [root],
      )
    ).v;
  let denies = 0;
  async function denied(
    c: Client,
    fn: () => Promise<unknown>,
    expect?: RegExp,
  ) {
    const before = await snapshot();
    if (expect) await assert.rejects(tx(c, fn), expect);
    else await assert.rejects(tx(c, fn));
    assert.deepEqual(await snapshot(), before);
    denies++;
  }
  async function audit(action: string, reason: string, changes: unknown) {
    await runtime.query(
      `INSERT INTO public.audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,'Costing',$4,'SUCCESS',$5,$6,$7::jsonb)`,
      [id(), actor, action, root, reason, id(), j(changes)],
    );
  }
  type Plan = Awaited<ReturnType<typeof seedPlan>>;
  async function seedPlan(witnessAt = past, validity = expiry) {
    const eId = id(),
      sId = id(),
      planId = id(),
      work = id(),
      c1 = id(),
      c2 = id(),
      c3 = id(),
      a = id(),
      b = id(),
      sec = id(),
      group = id(),
      proj = id();
    const econ = {
      economicContributions: [
        {
          economicContributionRef: p1.occurrenceRef,
          kind: 'PROCUREMENT',
          sourceOccurrenceRefs: [p1.occurrenceRef],
        },
        {
          economicContributionRef: p2.occurrenceRef,
          kind: 'PROCUREMENT',
          sourceOccurrenceRefs: [p2.occurrenceRef],
        },
        {
          economicContributionRef: work,
          kind: 'WORK',
          sourceOccurrenceRefs: [p1.occurrenceRef],
        },
      ],
    };
    const slots: { kind: string; subjectRef: string; evidenceRef: string }[] =
      [];
    const evidence = (kind: string, subjectRef: string) => {
      const evidenceRef = id();
      slots.push({ kind, subjectRef, evidenceRef });
      return evidenceRef;
    };
    const common = (costOccurrenceRef: string, ref: string) => ({
      costOccurrenceRef,
      coveredEconomicContributionRefs: [ref],
      basisOccurrenceRefs: [],
    });
    const laborUnit = id();
    const costInputs = [
      {
        ...common(c1, p1.occurrenceRef),
        kind: 'PROCUREMENT',
        procurementOccurrenceRef: p1.occurrenceRef,
      },
      {
        ...common(c2, p2.occurrenceRef),
        kind: 'PROCUREMENT',
        procurementOccurrenceRef: p2.occurrenceRef,
      },
      {
        ...common(c3, work),
        kind: 'LABOR',
        confirmationEvidenceRef: evidence('COMPONENT', c3),
        normVersionRef: id(),
        rateVersionRef: id(),
        quantityMode: 'COUNT_OF_OPERATIONS',
        normQuantity: '3',
        normUnitRef: laborUnit,
        quantityUnitRef: laborUnit,
        normHoursPerUnit: '0.125',
        complexityFactor: pair('7', '3'),
        hourRate: '19.2',
      },
    ];
    const alloc = (
      costOccurrenceRef: string,
      salesLineRef: string,
      amount: ReturnType<typeof pair>,
    ) => {
      const allocationRef = id();
      return {
        allocationRef,
        costOccurrenceRef,
        salesLineRef,
        amount,
        evidenceRef: evidence('ALLOCATION', allocationRef),
      };
    };
    const allocationRecipients = [
      { salesLineRef: a, kind: 'STANDARD' },
      { salesLineRef: b, kind: 'STANDARD' },
    ];
    const allocations = [
      alloc(c1, a, pair('30')),
      alloc(c2, b, pair('3', '11')),
      alloc(c3, a, pair('84', '5')),
    ];
    const contributions = [p1, p2].map((p, index) => {
      const sellableContributionRef = id(),
        portionRef = id(),
        c = index === 0 ? c1 : c2,
        salesLineRef = index === 0 ? a : b;
      return {
        sellableContributionRef,
        economicOccurrenceRef: p.occurrenceRef,
        kind: 'MATERIAL',
        sourceOccurrenceRefs: [p.occurrenceRef],
        exactQuantity: pair(p.quantity),
        confirmedUnit: 'PCS',
        costOrigin: { kind: 'COST_OWNED', costOccurrenceRef: c },
        confirmedPortions: [
          {
            portionRef,
            contributionRef: sellableContributionRef,
            startQuantity: pair('0'),
            exactQuantity: pair(p.quantity),
            confirmedUnit: 'PCS',
            treatment: 'DIRECT_PRICED',
            salesLineRef,
            coverageEvidenceRef: evidence('PORTION', portionRef),
            confirmedBy: actor,
            confirmedAt: witnessAt,
          },
        ],
      };
    });
    const sell = {
      kind: 'EXPLICIT',
      technicalOccurrences: contributions.map((x) => ({
        occurrenceRef: x.economicOccurrenceRef,
        sellableContributionRefs: [x.sellableContributionRef],
      })),
      contributions,
    };
    const coverage = {
      kind: 'EXPLICIT',
      portions: contributions.flatMap((x) =>
        x.confirmedPortions.map(({ startQuantity: _, ...z }) => {
          void _;
          return z;
        }),
      ),
      salesLines: [p1, p2].map((p, index) => ({
        salesLineRef: index === 0 ? a : b,
        sectionRef: sec,
        sourceOccurrenceRefs: [p.occurrenceRef],
        saleQuantity: p.quantity,
        saleUnit: 'PCS',
        kind: 'DIRECT',
      })),
      sections: [{ sectionRef: sec, salesLineRefs: [a, b] }],
      quoteGroups: [{ quoteGroupRef: group, sectionRefs: [sec] }],
      projections: [{ projectionRef: proj, salesLineRefs: [a, b] }],
    };
    const template = {
      kind: 'A02_C_PLAN_V1',
      allocationRecipients,
      costInputs,
      allocations,
      logisticsPlans: [],
      coverage,
    };
    slots.sort((l, r) => {
      const a = l.kind + ':' + l.subjectRef,
        b = r.kind + ':' + r.subjectRef;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    for (const [table, ref, body] of [
      ['fixture_c_economic_basis_version', eId, econ],
      ['fixture_c_sellable_basis_version', sId, sell],
    ] as const) {
      await fixture.query(
        `INSERT INTO m5dev.${table}(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id,is_current,valid_from,valid_until,basis_snapshot) VALUES($1,$2,$3,$4,true,$5,$6,$7::jsonb)`,
        [ref, tech, profile, policy, past, validity, j(body)],
      );
    }
    await fixture.query(
      `INSERT INTO m5dev.fixture_c_plan_version(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id,economic_basis_version_id,sellable_basis_version_id,is_current,valid_from,valid_until,template,template_digest,confirmation_slots) VALUES($1,$2,$3,$4,$5,$6,true,$7,$8,$9::jsonb,$10,$11::jsonb)`,
      [
        planId,
        tech,
        profile,
        policy,
        eId,
        sId,
        past,
        validity,
        j(template),
        digest(template),
        j(slots),
      ],
    );
    return { planId, eId, sId, template, slots, econ, sell };
  }
  for (const reason of [42, { not: 'text' }, ['not text']])
    await denied(
      fixture,
      () =>
        fixture.query(
          `INSERT INTO m5dev.fixture_c_sellable_basis_version(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id,is_current,valid_from,valid_until,basis_snapshot) VALUES($1,$2,$3,$4,true,$5,$6,$7::jsonb)`,
          [
            id(),
            tech,
            profile,
            policy,
            past,
            expiry,
            j({ kind: 'UNKNOWN', reason, evidenceRef: id() }),
          ],
        ),
      /A02_C_SELLABLE_BASIS_SHAPE/,
    );
  const plan = await seedPlan(),
    futurePlan = await seedPlan(future);
  await denied(
    fixture,
    () =>
      fixture.query(
        'UPDATE m5dev.fixture_c_plan_version SET template=template WHERE id=$1',
        [plan.planId],
      ),
    /permission denied/,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'UPDATE m5dev.fixture_c_plan_version SET id=id WHERE id=$1',
        [plan.planId],
      ),
    /A01_FIXTURE_RUNTIME_IMMUTABLE/,
  );
  const newDraft = id(),
    generation = Number(old.version) + 1,
    no = Number(old.no) + 1;
  async function createDraft(
    target: Plan,
    fault?: 'badInput' | 'noIntent' | 'noAudit',
    afterCas?: () => Promise<void>,
  ) {
    const at = await stamp();
    await runtime.query(
      `INSERT INTO m5dev.draft_version(id,costing_id,no,parent_draft_id,technical_basis_ref,technical_basis_digest,seller_profile_ref,seller_ref,currency,input_digest,created_by,created_at,root_version_at_creation,cost_basis_policy_ref,composition_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'DST',$9,$10,$11,$12,$13,'A02_C_V1')`,
      [
        newDraft,
        root,
        no,
        old.draft,
        tech,
        old.tech_digest,
        profile,
        seller,
        digest(['synthetic-c', newDraft]),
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
    const reason = 'explicit synthetic plan';
    const adoption = {
      planAdoptionRef: id(),
      confirmations: target.slots.map((x) => ({ ...x, receiptRef: id() })),
      costVersions: target.template.costInputs
        .map((x) => ({
          costOccurrenceRef: x.costOccurrenceRef,
          costVersionRef: id(),
        }))
        .sort((a, b) => (a.costOccurrenceRef < b.costOccurrenceRef ? -1 : 1)),
    };
    const locked = await one(
      runtime,
      `SELECT m5dev.c_locked_plan(d,$2,$3) ps FROM m5dev.draft_version d WHERE id=$1`,
      [newDraft, target.planId, at],
    );
    const input = (
      await one(
        runtime,
        `SELECT m5dev.c_materialized_input(d,$2::jsonb,$3::jsonb,$4,$5,$6) v FROM m5dev.draft_version d WHERE id=$1`,
        [newDraft, j(locked.ps), j(adoption), actor, at, reason],
      )
    ).v as A02CommercialCoverageInput;
    if (fault !== 'noIntent')
      await runtime.query(
        `INSERT INTO m5dev.c_draft_input(draft_id,costing_id,kind,plan_id,plan_snapshot,confirmation_receipt,actor_id,created_at,reason,input_snapshot,input_digest) VALUES($1,$2,'SELECT_PLAN',$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9::jsonb,$10)`,
        [
          newDraft,
          root,
          target.planId,
          j(locked.ps),
          j(adoption),
          actor,
          at,
          reason,
          j(input),
          fault === 'badInput' ? '0'.repeat(64) : digest(input),
        ],
      );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=$1,current_draft_id=$2,current_calculation_id=NULL WHERE id=$3 AND version=$4',
      [generation, newDraft, root, old.version],
    );
    await afterCas?.();
    await runtime.query(
      `INSERT INTO m5dev.command_receipt(actor_id,action,scope_id,key,request_digest,result_id,result_version,result_draft_id,created_at) VALUES($1,'SUCCESSOR',$2,$3,$4,$2,$5,$6,$7)`,
      [
        actor,
        root,
        id(),
        digest(['synthetic-c', newDraft]),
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
    () => createDraft(futurePlan),
    /A02_C_FUTURE_CONFIRMATION/,
  );
  await denied(
    runtime,
    () => createDraft(plan, 'badInput'),
    /A02_C_INPUT_SNAPSHOT/,
  );
  await denied(
    runtime,
    () => createDraft(plan, 'noIntent'),
    /A02_C_DRAFT_INTENT_REQUIRED/,
  );
  await denied(
    runtime,
    () => createDraft(plan, 'noAudit'),
    /A02_DRAFT_INCOMPLETE/,
  );
  // Deliberate missing projection in this owned disposable database only.
  // Normal runtime has no trigger DDL or child mutation privileges.
  await owner.query(
    'ALTER TABLE m5dev.c_draft_input DISABLE TRIGGER c_project_draft',
  );
  try {
    await denied(
      runtime,
      () => createDraft(plan),
      /A02_C_DRAFT_INTENT_REQUIRED/,
    );
  } finally {
    await owner.query(
      'ALTER TABLE m5dev.c_draft_input ENABLE TRIGGER c_project_draft',
    );
  }
  const near = String(
    (
      await one(
        fixture,
        "SELECT m5dev.utc_text(clock_timestamp()+interval '5 seconds') expiry",
      )
    ).expiry,
  );
  const expiringPlan = await seedPlan(past, near);
  let reachedCas = false;
  await denied(
    runtime,
    () =>
      createDraft(expiringPlan, undefined, async () => {
        reachedCas = true;
        for (let n = 0; n < 280; n++) {
          if (
            (
              await one(
                owner,
                'SELECT clock_timestamp() >= $1::timestamptz expired',
                [near],
              )
            ).expired
          )
            return;
          await sleep(25);
        }
        assert.fail('native composition plan seal cutoff timeout');
      }),
    /A02_C_PLAN_STALE/,
  );
  assert(reachedCas);
  const input = await tx(runtime, () => createDraft(plan));
  const result = calculateA02CommercialCoverage(input),
    pr = calculateA02Procurement(input.costing.procurement);
  assert.deepEqual(result.scope.exactCost, pair('2589', '55'));
  const nativeCost = (
    await one(
      runtime,
      'SELECT m5dev.c_expected_cost_result($1::jsonb,$2::jsonb) v',
      [j(input.costing), j(pr)],
    )
  ).v;
  assert.deepEqual(nativeCost, result.costResult);
  assert.deepEqual(
    (
      await one(runtime, 'SELECT m5dev.c_view_cost($1::jsonb,$2::jsonb) v', [
        j(nativeCost.recipientCosts),
        j(result.coverage?.additiveSalesLineRefs),
      ])
    ).v,
    result.scope.exactCost,
  );
  assert.deepEqual(
    (
      await one(
        runtime,
        'SELECT m5dev.c_expected_combined($1::jsonb,$2::jsonb) v',
        [j(input), j(pr)],
      )
    ).v,
    result,
  );

  const calcId = id(),
    calcGeneration = generation + 1,
    calcNo = Number(pOld.no) + 1;
  async function calc(
    fault?: 'result' | 'noCombined' | 'noAudit' | 'wrongAudit',
  ) {
    const at = await stamp();
    await runtime.query(
      `INSERT INTO m5dev.calculation_version(id,costing_id,draft_id,no,parent_calculation_id,root_generation,algorithm_version,input_digest,input_snapshot,result_snapshot,state,created_by,created_at,composition_profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,'A02_C_V1')`,
      [
        calcId,
        root,
        newDraft,
        calcNo,
        pOld.calc,
        calcGeneration,
        pr.algorithmVersion,
        digest(input.costing.procurement),
        j(input.costing.procurement),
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
    if (fault !== 'noCombined')
      await runtime.query(
        `INSERT INTO m5dev.c_calculation_result(calculation_id,costing_id,draft_id,algorithm_version,input_digest,input_snapshot,result_snapshot,state,coverage_state,plan_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)`,
        [
          calcId,
          root,
          newDraft,
          result.algorithmVersion,
          digest(input),
          j(input),
          j(
            fault === 'result'
              ? { ...result, scope: { ...result.scope, exactCost: pair('1') } }
              : result,
          ),
          result.state,
          result.coverageState,
          plan.planId,
        ],
      );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=$1,current_calculation_id=$2 WHERE id=$3 AND version=$4',
      [calcGeneration, calcId, root, generation],
    );
    await runtime.query(
      `INSERT INTO m5dev.calculation_command_receipt(actor_id,scope_id,key,request_digest,result_id,result_version,result_draft_id,result_calculation_id,created_at) VALUES($1,$2,$3,$4,$2,$5,$6,$7,$8)`,
      [
        actor,
        root,
        id(),
        digest(['synthetic-c-calc', newDraft]),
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
      await audit('m5.costing.calculated', 'PROCUREMENT_CALCULATED', {
        ...base,
        occurrenceCount: 2,
        calculatedCount: 2,
        incompleteCount: 0,
        state: 'CALCULATED',
      });
    else if (fault !== 'noAudit')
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
  }
  await denied(runtime, () => calc('result'), /A02_C_RESULT_MISMATCH/);
  await denied(runtime, () => calc('noCombined'), /A02_C_CALCULATION_REQUIRED/);
  await denied(runtime, () => calc('wrongAudit'), /A02_C_WRONG_AUDIT_ACTION/);
  await denied(runtime, () => calc('noAudit'), /A02_C_CALCULATION_INCOMPLETE/);
  await owner.query(
    'ALTER TABLE m5dev.c_calculation_result DISABLE TRIGGER c_project_calculation',
  );
  try {
    await denied(runtime, () => calc(), /A02_C_CALCULATION_REQUIRED/);
  } finally {
    await owner.query(
      'ALTER TABLE m5dev.c_calculation_result ENABLE TRIGGER c_project_calculation',
    );
  }
  await tx(runtime, () => calc());
  const stored = await one(
    runtime,
    'SELECT result_snapshot FROM m5dev.c_calculation_result WHERE calculation_id=$1',
    [calcId],
  );
  assert.deepEqual(stored.result_snapshot, result);
  assert.deepEqual(
    (
      await one(
        owner,
        `SELECT count(*)::int n FROM m5dev.c_calculation_cost_result WHERE calculation_id=$1`,
        [calcId],
      )
    ).n,
    3,
  );
  assert.deepEqual(
    (
      await one(
        owner,
        `SELECT count(*)::int n FROM m5dev.c_calculation_coverage WHERE calculation_id=$1`,
        [calcId],
      )
    ).n,
    2,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'UPDATE m5dev.c_calculation_result SET result_snapshot=result_snapshot WHERE calculation_id=$1',
        [calcId],
      ),
    /permission denied/,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'DELETE FROM m5dev.c_calculation_coverage WHERE calculation_id=$1',
        [calcId],
      ),
    /permission denied/,
  );
  await denied(
    runtime,
    () =>
      runtime.query(
        'INSERT INTO m5dev.c_calculation_cost_result SELECT * FROM m5dev.c_calculation_cost_result WHERE calculation_id=$1 LIMIT 1',
        [calcId],
      ),
    /permission denied/,
  );
  return {
    sqlDenies: denies,
    exactCombinedScope: '2589/55',
    oldProcurementScope: '333/11',
    originalFutureConfirmationDenied: true,
    malformedReasonsDenied: 3,
    atomicHistory: true,
    computedProjections: true,
    missingProjectionDenied: 2,
    finalDraftPlanExpiryDenied: true,
    immutable: true,
  };
}
