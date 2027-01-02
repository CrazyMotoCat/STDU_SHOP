/** Native exact schema upgrade/ACL and procurement arithmetic proof. The caller
 * owns the scratch test-only PG instance and every supplied connection. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { digest } from '../../costing.dto.js';
import {
  calculateA02Procurement,
  type A02ChoiceReceipt,
  type A02ProcurementInput,
  type A02UnitConfirmation,
  type A02BillingConfirmation,
  type A02AmountBasisConfirmation,
  type A02FxConfirmation,
  type A02SourceSnapshot,
} from '../procurement.js';
import type { Client } from 'pg';
import { assertM5DevRuntimeTarget } from '../../install/ownership.js';
import {
  A02_PROFILE,
  A01_A02_PREIMAGE,
  A01_A02_OBJECTS,
  inspectA01PreimageForA02,
  installA02Profile,
  assertA02OwnerTarget,
  assertA02RuntimeTarget,
  assertA02FixtureTarget,
  type A02Receipt,
} from './ownership.js';
const one = async (c: Client, sql: string, args: unknown[] = []) => {
  const x = await c.query(sql, args);
  assert.equal(x.rows.length, 1);
  return x.rows[0]!;
};
const adapter = (c: Client) => ({
  async $queryRawUnsafe<T>(sql: string, ...args: unknown[]) {
    return (await c.query(sql, args)).rows as T;
  },
});
export async function runA02SchemaProof(
  owner: Client,
  oldRuntime: Client,
  oldFixture: Client,
  receipt: A02Receipt,
  openRuntime: () => Promise<Client>,
  openFixture: () => Promise<Client>,
  close: (c: Client) => Promise<void>,
) {
  const oldHistorySql = `SELECT jsonb_build_object('drafts',(SELECT jsonb_agg(to_jsonb(d)-ARRAY['root_version_at_creation','effective_root_version','cost_basis_policy_ref'] ORDER BY d.id) FROM m5dev.draft_version d WHERE root_version_at_creation IS NULL),'receipts',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM m5dev.choice_receipt r),'bindings',(SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM m5dev.choice_binding b),'commands',(SELECT jsonb_agg(to_jsonb(c) ORDER BY result_draft_id) FROM m5dev.command_receipt c JOIN m5dev.draft_version d ON d.id=c.result_draft_id WHERE d.root_version_at_creation IS NULL),'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.audit_event a JOIN m5dev.draft_version d ON d.id::text=a.changes->>'draftVersionId' WHERE d.root_version_at_creation IS NULL AND a.outcome='SUCCESS' AND a.action IN ('m5.costing.created','m5.costing.draft.saved'))) AS v`;
  async function oldAuditProbes() {
    const actor = (
      await one(
        owner,
        'SELECT created_by::text actor FROM m5dev.costing_root LIMIT 1',
      )
    ).actor;
    const out: boolean[] = [];
    for (const [action, outcome, reason, entity, changes] of [
      ['auth.logout', 'SUCCESS', 'LOGOUT', null, {}],
      ['auth.logout', 'DENIED', 'AUTH_REQUIRED', null, {}],
      ['auth.logout', 'SUCCESS', 'WRONG', null, {}],
      ['auth.logout', 'SUCCESS', 'LOGOUT', 'Costing', {}],
      ['auth.logout', 'SUCCESS', 'LOGOUT', null, { secret: 'invalid' }],
      ['m5.costing.created.extra', 'SUCCESS', 'COSTING_CREATED', null, {}],
      ['supplier.audit.read', 'SUCCESS', null, null, {}],
    ] as const) {
      await owner.query('BEGIN');
      let accepted = false;
      try {
        await owner.query(
          `INSERT INTO public.audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
          [
            id(),
            actor,
            action,
            entity,
            entity ? id() : null,
            outcome,
            reason,
            id(),
            j(changes),
          ],
        );
        accepted = true;
      } catch {
        /* expected old policy deny */
      } finally {
        await owner.query('ROLLBACK');
      }
      out.push(accepted);
    }
    return out;
  }
  const oldAuditVerdicts = await oldAuditProbes();
  assert(oldAuditVerdicts.some(Boolean) && oldAuditVerdicts.some((x) => !x));
  const baselineHistory = (
    await one(
      owner,
      oldHistorySql
        .replaceAll('WHERE root_version_at_creation IS NULL', 'WHERE true')
        .replaceAll('WHERE d.root_version_at_creation IS NULL', 'WHERE true'),
    )
  ).v;
  let installDenies = 0;
  const deniedInstall = async (c: Client, r = receipt) => {
    await assert.rejects(
      installA02Profile(c, r),
      /A02_OWNED_TARGET_UNVERIFIED/,
    );
    installDenies++;
  };
  await deniedInstall(oldRuntime);
  await deniedInstall(oldFixture);
  await deniedInstall(owner); // existing clients block upgrade
  await close(oldRuntime);
  await close(oldFixture);
  for (const a01 of [
    {
      ...receipt.a01,
      databaseOid: String(Number(receipt.a01.databaseOid) + 1),
    },
    { ...receipt.a01, systemIdentifier: receipt.a01.systemIdentifier + '0' },
    { ...receipt.a01, markerNonce: '0'.repeat(64) },
  ])
    await deniedInstall(owner, { ...receipt, a01 });
  const prior = await inspectA01PreimageForA02(owner);
  assert.deepEqual(prior, {
    fingerprint: A01_A02_PREIMAGE,
    objects: A01_A02_OBJECTS,
  });
  try {
    await installA02Profile(owner, receipt, true);
    assert.fail('late rollback did not fail');
  } catch (e) {
    if (!String(e).includes('A02_LATE_ROLLBACK_WITNESS')) throw e;
  }
  assert.deepEqual(await inspectA01PreimageForA02(owner), prior);
  assert.equal(
    (
      await one(
        owner,
        "SELECT to_regclass('m5dev.a02_marker') IS NULL AS absent",
      )
    ).absent,
    true,
  );
  await installA02Profile(owner, receipt);
  await assertA02OwnerTarget(owner, receipt);
  assert.deepEqual(await oldAuditProbes(), oldAuditVerdicts);
  const runtime = await openRuntime(),
    fixture = await openFixture();
  try {
    await assertA02RuntimeTarget(adapter(runtime), receipt);
    await assertA02FixtureTarget(fixture, receipt);
    process.env.M5_DEVELOPMENT_ISOLATED = 'a01-v1';
    try {
      await assert.rejects(
        assertM5DevRuntimeTarget(adapter(runtime), receipt.a01),
        /A01_OWNED_TARGET_UNVERIFIED/,
      );
    } finally {
      process.env.M5_DEVELOPMENT_ISOLATED = A02_PROFILE;
    }
    assert.deepEqual((await one(owner, oldHistorySql)).v, baselineHistory);
    const proof = await directProof(owner, runtime, fixture, receipt);
    assert.deepEqual((await one(owner, oldHistorySql)).v, baselineHistory);
    return {
      ...proof,
      oldAuditParityCases: oldAuditVerdicts.length,
      installDenies,
      lateRollback: true,
      installed: true,
      oldRuntimeDenied: true,
    };
  } finally {
    await close(runtime);
    await close(fixture);
  }
}

async function transact<T>(c: Client, fn: () => Promise<T>): Promise<T> {
  await c.query('BEGIN');
  try {
    const x = await fn();
    await c.query('COMMIT');
    return x;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  }
}
const j = (x: unknown) => JSON.stringify(x);
const id = () => randomUUID();
const pair = (n: string, d = '1') => ({ numerator: n, denominator: d });
type Template<T> = T extends unknown ? Omit<T, 'receiptRef'> : never;
async function directProof(
  owner: Client,
  runtime: Client,
  fixture: Client,
  receipt: A02Receipt,
) {
  // Actual source data is the old A01 synthetic witness's two required
  // occurrences, not any real M3, M4, owner/customer or production record.
  const old = await one(
    owner,
    `SELECT r.id::text root,r.inquiry_id::text inquiry,r.version,d.id::text draft,d.no,d.technical_basis_ref::text tech,d.technical_basis_digest tech_digest,d.seller_profile_ref::text seller_profile,d.seller_ref::text seller,d.created_by::text actor
 FROM m5dev.costing_root r JOIN m5dev.draft_version d ON d.id=r.current_draft_id`,
  );
  assert.equal(old.version, 3);
  assert.equal(old.no, 3);
  const root = String(old.root),
    inquiry = String(old.inquiry),
    tech = String(old.tech),
    techDigest = String(old.tech_digest),
    sellerProfile = String(old.seller_profile),
    seller = String(old.seller),
    actor = String(old.actor),
    policy = id();
  const required = (
    await runtime.query(
      `SELECT occurrence_ref::text ref,ordinal,product_ref::text product,product_version_ref::text product_version,quantity,unit FROM m5dev.occurrence WHERE draft_id=$1 ORDER BY ordinal`,
      [old.draft],
    )
  ).rows.map((o) => ({
    occurrenceRef: String(o.ref),
    ordinal: Number(o.ordinal),
    productRef: String(o.product),
    productVersionRef: String(o.product_version),
    quantity: String(o.quantity),
    requestedUnit: 'PCS' as const,
  }));
  assert.equal(required.length, 2);
  assert.deepEqual(
    required.map((x) => x.quantity),
    ['2', '3'],
  );
  await fixture.query(
    'INSERT INTO m5dev.fixture_a02_policy VALUES($1,$2,true)',
    [policy, sellerProfile],
  );
  const times = await one(
    fixture,
    `SELECT m5dev.utc_text(clock_timestamp()-interval '2 hours') observed,m5dev.utc_text(clock_timestamp()-interval '1 hour') recorded,m5dev.utc_text(clock_timestamp()+interval '20 minutes') expiry`,
  );
  async function seed(which: number, nearExpiry = false) {
    const o = required[which]!,
      expiry = nearExpiry
        ? String(
            (
              await one(
                fixture,
                "SELECT m5dev.utc_text(clock_timestamp()+interval '5 seconds') expiry",
              )
            ).expiry,
          )
        : String(times.expiry),
      rev = id();
    const source: A02SourceSnapshot = {
      offerRef: id(),
      offerRevisionRef: rev,
      supplierRef: id(),
      supplierVersionRef: id(),
      effectiveMatchRef: id(),
      monetaryBasisRevisionRef: rev,
      productRef: o.productRef,
      productVersionRef: o.productVersionRef,
      quotedAmount: which ? '1' : '30',
      currency: 'SRC',
      priceUnit: 'PACK',
      sourceObservedAt: String(times.observed),
      recordedAt: String(times.recorded),
      expiresAt: expiry,
      cutoffAt: expiry,
    };
    const unit: Template<A02UnitConfirmation> = {
      kind: 'EXPLICIT_CONVERSION',
      requestedUnit: 'PCS',
      priceUnit: 'PACK',
      priceUnitsPerRequestedUnit: which ? pair('1', '7') : pair('2', '3'),
      evidenceRef: id(),
    };
    const billing: Template<A02BillingConfirmation> = which
      ? { kind: 'AS_CONVERTED', evidenceRef: id() }
      : {
          kind: 'MINIMUM_AND_MULTIPLE',
          minimumPriceUnits: '1.5',
          multiplePriceUnits: '0.5',
          evidenceRef: id(),
        };
    const basis: Template<A02AmountBasisConfirmation> = {
      sourceBasis: 'EXPLICIT_NO_COMPONENT',
      operation: 'WHOLE_QUOTED',
      costBasisPolicyVersionRef: policy,
      evidenceRef: id(),
    };
    const fx: Template<A02FxConfirmation> = {
      kind: 'EXPLICIT_FX',
      fromCurrency: 'SRC',
      toCurrency: 'DST',
      targetUnitsPerSourceUnit: which ? pair('7', '11') : pair('2', '3'),
      sourceRef: id(),
      rateObservedAt: String(times.recorded),
      validity: {
        kind: 'EXPLICIT_UNTIL',
        policyVersionRef: id(),
        validUntil: expiry,
      },
      evidenceRef: id(),
    };
    await fixture.query(
      `INSERT INTO m5dev.fixture_a02_offer_revision(revision_ref,offer_ref,seller_profile_ref,cost_basis_policy_ref,product_ref,product_version_ref,requested_unit,source_snapshot,unit_confirmation,billing_confirmation,amount_basis_confirmation,fx_confirmation,source_observed_at,recorded_at,expires_at,cutoff_at,fx_rate_observed_at,fx_valid_until,is_current,supplier_active,offer_active,match_current) VALUES($1,$2,$3,$4,$5,$6,'PCS',$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13,$14,$14,$13,$14,true,true,true,true)`,
      [
        rev,
        source.offerRef,
        sellerProfile,
        policy,
        o.productRef,
        o.productVersionRef,
        j(source),
        j(unit),
        j(billing),
        j(basis),
        j(fx),
        times.observed,
        times.recorded,
        expiry,
      ],
    );
    return { source, unit, billing, basis, fx };
  }
  const offers = [await seed(0), await seed(1)] as const;
  type Offer = Awaited<ReturnType<typeof seed>>;
  const stamp = async () =>
    String(
      (await one(runtime, 'SELECT m5dev.utc_text(clock_timestamp()) at')).at,
    );
  const snapshot = async () =>
    (
      await one(
        owner,
        `SELECT jsonb_build_object('root',(SELECT to_jsonb(r) FROM m5dev.costing_root r WHERE id=$1),'drafts',(SELECT count(*) FROM m5dev.draft_version WHERE costing_id=$1),'receipts',(SELECT count(*) FROM m5dev.a02_choice_receipt WHERE costing_id=$1),'bindings',(SELECT count(*) FROM m5dev.a02_choice_binding WHERE costing_id=$1),'calc',(SELECT jsonb_agg(to_jsonb(c) ORDER BY no) FROM m5dev.calculation_version c WHERE costing_id=$1),'lines',(SELECT count(*) FROM m5dev.calculation_line WHERE costing_id=$1),'scope',(SELECT count(*) FROM m5dev.calculation_scope WHERE costing_id=$1),'commands',(SELECT count(*) FROM m5dev.calculation_command_receipt WHERE result_id=$1),'audit',(SELECT count(*) FROM public.audit_event WHERE entity_id=$1 AND outcome='SUCCESS')) v`,
        [root],
      )
    ).v;
  let sqlDenies = 0;
  async function rejected(
    c: Client,
    fn: () => Promise<unknown>,
    codeOrMessage?: RegExp,
  ) {
    const before = await snapshot();
    if (codeOrMessage) await assert.rejects(transact(c, fn), codeOrMessage);
    else await assert.rejects(transact(c, fn));
    assert.deepEqual(await snapshot(), before);
    sqlDenies++;
  }
  type Decision =
    | { kind: 'UNKNOWN' }
    | { kind: 'NEW_CHOICE'; offer: Offer }
    | { kind: 'REBIND'; receipt: A02ChoiceReceipt; parentBindingRef: string };
  let currentDraft = String(old.draft),
    generation = 3,
    draftNo = 3,
    calcNo = 0,
    lastCalc: string | null = null;
  async function audit(
    action: string,
    reason: string,
    changes: unknown,
    atRoot = root,
  ) {
    await runtime.query(
      `INSERT INTO public.audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,'Costing',$4,'SUCCESS',$5,$6,$7::jsonb)`,
      [id(), actor, action, atRoot, reason, id(), j(changes)],
    );
  }
  async function draft(
    decisions: readonly Decision[],
    fault?: { appendAfterCas?: boolean; afterCas?: () => Promise<void> },
  ) {
    const draftId = id(),
      newGeneration = generation + 1,
      newNo = draftNo + 1;
    const input = await transact(runtime, async () => {
      await assertA02RuntimeTarget(adapter(runtime), receipt);
      const at = await stamp();
      await runtime.query(
        `INSERT INTO m5dev.draft_version(id,costing_id,no,parent_draft_id,technical_basis_ref,technical_basis_digest,seller_profile_ref,seller_ref,currency,input_digest,created_by,created_at,root_version_at_creation,cost_basis_policy_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'DST',$9,$10,$11,$12,$13)`,
        [
          draftId,
          root,
          newNo,
          currentDraft,
          tech,
          techDigest,
          sellerProfile,
          seller,
          digest(['synthetic', draftId]),
          actor,
          at,
          newGeneration,
          policy,
        ],
      );
      const rows: A02ProcurementInput['occurrences'][number][] = [];
      const pending: (() => Promise<void>)[] = [];
      for (const [idx, o] of required.entries()) {
        const decision = decisions[idx]!,
          bindingRef = id();
        let r: A02ChoiceReceipt | null = null;
        await runtime.query(
          `INSERT INTO m5dev.occurrence(costing_id,draft_id,occurrence_ref,ordinal,product_ref,product_version_ref,quantity,unit) VALUES($1,$2,$3,$4,$5,$6,$7,'PCS')`,
          [
            root,
            draftId,
            o.occurrenceRef,
            o.ordinal,
            o.productRef,
            o.productVersionRef,
            o.quantity,
          ],
        );
        if (decision.kind === 'NEW_CHOICE') {
          const x = decision.offer;
          r = {
            receiptRef: id(),
            originalDraftVersionRef: draftId,
            costingRef: root,
            technicalBasisRef: tech,
            occurrenceRef: o.occurrenceRef,
            sellerFinancialProfileVersionRef: sellerProfile,
            costBasisPolicyVersionRef: policy,
            requestedQuantity: o.quantity,
            requestedUnit: 'PCS',
            source: x.source,
            unitConfirmation: { ...x.unit, receiptRef: id() },
            billingConfirmation: { ...x.billing, receiptRef: id() },
            amountBasisConfirmation: { ...x.basis, receiptRef: id() },
            fxConfirmation: { ...x.fx, receiptRef: id() },
          };
          await runtime.query(
            `INSERT INTO m5dev.a02_choice_receipt(id,costing_id,draft_id,occurrence_ref,offer_revision_ref,receipt_snapshot,selected_by,selected_at,reason) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,'explicit fixture choice')`,
            [
              r.receiptRef,
              root,
              draftId,
              o.occurrenceRef,
              x.source.offerRevisionRef,
              j(r),
              actor,
              at,
            ],
          );
        } else if (decision.kind === 'REBIND') r = decision.receipt;
        const insertBinding = async () => {
          await runtime.query(
            `INSERT INTO m5dev.a02_choice_binding(id,costing_id,draft_id,occurrence_ref,mode,receipt_id,parent_binding_id,decided_by,decided_at,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'explicit fixture choice')`,
            [
              bindingRef,
              root,
              draftId,
              o.occurrenceRef,
              decision.kind,
              r?.receiptRef ?? null,
              decision.kind === 'REBIND' ? decision.parentBindingRef : null,
              actor,
              at,
            ],
          );
        };
        if (fault?.appendAfterCas && idx === 1) pending.push(insertBinding);
        else await insertBinding();
        rows.push({
          ...o,
          bindingRef,
          choice:
            decision.kind === 'UNKNOWN'
              ? { kind: 'UNKNOWN' }
              : decision.kind === 'REBIND'
                ? {
                    kind: 'A02_CHOICE',
                    mode: 'REBIND',
                    parentBindingRef: decision.parentBindingRef,
                    receipt: r!,
                  }
                : { kind: 'A02_CHOICE', mode: 'NEW_CHOICE', receipt: r! },
        });
      }
      await runtime.query(
        'UPDATE m5dev.costing_root SET version=$1,current_draft_id=$2,current_calculation_id=NULL WHERE id=$3 AND version=$4',
        [newGeneration, draftId, root, generation],
      );
      for (const append of pending) await append();
      await fault?.afterCas?.();
      await runtime.query(
        `INSERT INTO m5dev.command_receipt(actor_id,action,scope_id,key,request_digest,result_id,result_version,result_draft_id,created_at) VALUES($1,'SUCCESSOR',$2,$3,$4,$2,$5,$6,$7)`,
        [
          actor,
          root,
          id(),
          digest(['successor', draftId]),
          newGeneration,
          draftId,
          at,
        ],
      );
      await audit('m5.costing.draft.saved', 'DRAFT_SAVED', {
        inquiryId: inquiry,
        draftVersionId: draftId,
        version: newGeneration,
        occurrenceCount: rows.length,
        newChoiceCount: decisions.filter((x) => x.kind === 'NEW_CHOICE').length,
        rebindCount: decisions.filter((x) => x.kind === 'REBIND').length,
        unknownCount: decisions.filter((x) => x.kind === 'UNKNOWN').length,
      });
      return {
        kind: 'A02_PROCUREMENT_ONLY_V1',
        costingRef: root,
        draftVersionRef: draftId,
        technicalBasisRef: tech,
        sellerFinancialProfileVersionRef: sellerProfile,
        calculationCurrency: 'DST',
        costBasisPolicyVersionRef: policy,
        occurrences: rows,
      } as const satisfies A02ProcurementInput;
    });
    generation = newGeneration;
    draftNo = newNo;
    currentDraft = draftId;
    return input;
  }
  type Fault =
    | 'digest'
    | 'line'
    | 'partialKnown'
    | 'scope'
    | 'noAudit'
    | 'noCommand'
    | 'noLines';
  async function persist(
    input: A02ProcurementInput,
    at: string,
    fault?: Fault,
    afterCas?: () => Promise<void>,
  ) {
    const calcId = id(),
      newNo = calcNo + 1,
      newGeneration = generation + 1;
    let result = structuredClone(calculateA02Procurement(input));
    if (fault === 'line') {
      const line = result.lines[0]!,
        bad = {
          ...line,
          result: { ...line.result!, targetExtension: pair('999') },
        };
      result = { ...result, lines: [bad, ...result.lines.slice(1)] };
    }
    if (fault === 'partialKnown') {
      const line = result.lines[0]!,
        issue = {
          code: 'ARITHMETIC_LIMIT' as const,
          stage: 'ARITHMETIC' as const,
          affectedRef: line.occurrenceRef,
          inputPath: 'occurrences[0].choice.receipt',
        };
      result = {
        ...result,
        state: 'INCOMPLETE',
        scope: { ...result.scope, exactCost: null },
        issues: [issue],
        lines: [
          { ...line, state: 'INCOMPLETE', result: null, issues: [issue] },
          ...result.lines.slice(1),
        ],
      };
    }
    if (fault === 'scope')
      result = { ...result, scope: { ...result.scope, exactCost: pair('1') } };
    await runtime.query(
      `INSERT INTO m5dev.calculation_version(id,costing_id,draft_id,no,parent_calculation_id,root_generation,algorithm_version,input_digest,input_snapshot,result_snapshot,state,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13)`,
      [
        calcId,
        root,
        input.draftVersionRef,
        newNo,
        lastCalc,
        newGeneration,
        result.algorithmVersion,
        fault === 'digest' ? '0'.repeat(64) : digest(input),
        j(input),
        j(result),
        result.state,
        actor,
        at,
      ],
    );
    for (const l of fault === 'noLines' ? [] : result.lines)
      await runtime.query(
        `INSERT INTO m5dev.calculation_line(calculation_id,costing_id,draft_id,occurrence_ref,ordinal,binding_ref,receipt_ref,line_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [
          calcId,
          root,
          input.draftVersionRef,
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
        input.draftVersionRef,
        policy,
        result.scope.exactCost?.numerator ?? null,
        result.scope.exactCost?.denominator ?? null,
        j(result.scope),
      ],
    );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=$1,current_calculation_id=$2 WHERE id=$3 AND version=$4',
      [newGeneration, calcId, root, generation],
    );
    await afterCas?.();
    if (fault !== 'noCommand')
      await runtime.query(
        `INSERT INTO m5dev.calculation_command_receipt(actor_id,scope_id,key,request_digest,result_id,result_version,result_draft_id,result_calculation_id,created_at) VALUES($1,$2,$3,$4,$2,$5,$6,$7,$8)`,
        [
          actor,
          root,
          id(),
          digest(['calculate', input.draftVersionRef]),
          newGeneration,
          input.draftVersionRef,
          calcId,
          at,
        ],
      );
    if (fault !== 'noAudit' && fault !== 'noCommand')
      await audit('m5.costing.calculated', 'PROCUREMENT_CALCULATED', {
        inquiryId: inquiry,
        draftVersionId: input.draftVersionRef,
        calculationVersionId: calcId,
        version: newGeneration,
        occurrenceCount: result.lines.length,
        calculatedCount: result.lines.filter((x) => x.state === 'CALCULATED')
          .length,
        incompleteCount: result.lines.filter((x) => x.state === 'INCOMPLETE')
          .length,
        state: result.state,
      });
    return { calcId, result, newNo, newGeneration };
  }
  async function calculate(input: A02ProcurementInput) {
    const x = await transact(runtime, async () =>
      persist(input, await stamp()),
    );
    lastCalc = x.calcId;
    calcNo = x.newNo;
    generation = x.newGeneration;
    return x;
  }
  const first = await draft([
    { kind: 'NEW_CHOICE', offer: offers[0] },
    { kind: 'UNKNOWN' },
  ]);
  const partial = await calculate(first);
  assert.equal(partial.result.state, 'INCOMPLETE');
  assert.equal(partial.result.scope.exactCost, null);
  assert.deepEqual(
    partial.result.lines[0]?.result?.targetExtension,
    pair('30'),
  );
  const firstChoice = first.occurrences[0]!.choice;
  assert.equal(firstChoice.kind, 'A02_CHOICE');
  if (firstChoice.kind !== 'A02_CHOICE') throw Error('choice missing');
  const second = await draft([
    {
      kind: 'REBIND',
      receipt: firstChoice.receipt,
      parentBindingRef: first.occurrences[0]!.bindingRef,
    },
    { kind: 'NEW_CHOICE', offer: offers[1] },
  ]);
  assert.equal(
    (
      await one(
        owner,
        'SELECT current_calculation_id FROM m5dev.costing_root WHERE id=$1',
        [root],
      )
    ).current_calculation_id,
    null,
  );
  for (const fault of [
    'digest',
    'line',
    'partialKnown',
    'scope',
    'noAudit',
    'noCommand',
    'noLines',
  ] as const)
    await rejected(
      runtime,
      async () => persist(second, await stamp(), fault),
      /A02_|constraint/,
    );
  const exact = await calculate(second);
  assert.equal(exact.result.state, 'CALCULATED');
  assert.deepEqual(exact.result.scope.exactCost, pair('333', '11'));
  const repeat = await calculate(second);
  assert.notEqual(repeat.calcId, exact.calcId);
  assert.deepEqual(repeat.result, exact.result);
  const stored = await one(
    runtime,
    'SELECT result_snapshot,input_digest FROM m5dev.calculation_version WHERE id=$1',
    [exact.calcId],
  );
  assert.deepEqual(stored.result_snapshot, exact.result);
  assert.equal(stored.input_digest, digest(second));
  assert.equal(generation, 8);
  assert.equal(draftNo, 5);
  assert.equal(calcNo, 3);
  for (const [table, column] of [
    ['a02_choice_receipt', 'id'],
    ['a02_choice_binding', 'id'],
    ['calculation_version', 'id'],
    ['calculation_line', 'calculation_id'],
    ['calculation_scope', 'calculation_id'],
    ['calculation_command_receipt', 'result_id'],
  ] as const) {
    await rejected(
      runtime,
      () => runtime.query(`UPDATE m5dev.${table} SET ${column}=${column}`),
      /permission denied/,
    );
    await rejected(
      runtime,
      () => runtime.query(`DELETE FROM m5dev.${table}`),
      /permission denied/,
    );
    await rejected(
      runtime,
      () => runtime.query(`TRUNCATE m5dev.${table}`),
      /permission denied/,
    );
  }
  await rejected(
    fixture,
    () =>
      fixture.query(
        "UPDATE m5dev.fixture_a02_offer_revision SET expires_at=expires_at+interval '1 hour'",
      ),
    /permission denied/,
  );
  await rejected(
    runtime,
    () =>
      runtime.query(
        'UPDATE m5dev.fixture_a02_offer_revision SET revision_ref=revision_ref',
      ),
    /A01_FIXTURE_RUNTIME_IMMUTABLE/,
  );
  await rejected(
    runtime,
    () =>
      runtime.query(
        'UPDATE m5dev.costing_root SET version=version+1 WHERE id=$1',
        [root],
      ),
    /A02_ROOT_CALCULATION_CONFLICT/,
  );
  // Same valid final returned pairs can hide an out-of-bound billing quotient.
  // AS_CONVERTED yields a valid exact line; a 0.1 multiple requires a 4097
  // digit quotient before multiplication, so the pure and native checks deny.
  const huge = structuredClone(firstChoice.receipt) as A02ChoiceReceipt;
  const hugeReceipt: A02ChoiceReceipt = {
    ...huge,
    source: { ...huge.source, quotedAmount: '1', currency: 'DST' },
    unitConfirmation: {
      kind: 'EXPLICIT_CONVERSION',
      requestedUnit: 'PCS',
      priceUnit: 'PACK',
      priceUnitsPerRequestedUnit: pair('1' + '0'.repeat(4095)),
      receiptRef: huge.unitConfirmation.receiptRef,
      evidenceRef: huge.unitConfirmation.evidenceRef,
    },
    billingConfirmation: {
      kind: 'AS_CONVERTED',
      receiptRef: huge.billingConfirmation.receiptRef,
      evidenceRef: huge.billingConfirmation.evidenceRef,
    },
    fxConfirmation: {
      kind: 'IDENTICAL_CURRENCY',
      fromCurrency: 'DST',
      toCurrency: 'DST',
      receiptRef: huge.fxConfirmation.receiptRef,
      evidenceRef: huge.fxConfirmation.evidenceRef,
    },
  };
  const hugeOccurrence = {
    ...first.occurrences[0]!,
    choice: {
      kind: 'A02_CHOICE' as const,
      mode: 'NEW_CHOICE' as const,
      receipt: hugeReceipt,
    },
  };
  const hugeInput = { ...first, occurrences: [hugeOccurrence] };
  const hugeResult = calculateA02Procurement(hugeInput);
  assert.equal(hugeResult.state, 'CALCULATED');
  const hidden = {
    ...hugeReceipt,
    billingConfirmation: {
      kind: 'MINIMUM_AND_MULTIPLE' as const,
      minimumPriceUnits: '0',
      multiplePriceUnits: '0.1',
      receiptRef: hugeReceipt.billingConfirmation.receiptRef,
      evidenceRef: hugeReceipt.billingConfirmation.evidenceRef,
    },
  };
  const hiddenResult = calculateA02Procurement({
    ...hugeInput,
    occurrences: [
      {
        ...hugeOccurrence,
        choice: { ...hugeOccurrence.choice, receipt: hidden },
      },
    ],
  });
  assert.equal(hiddenResult.issues[0]?.code, 'ARITHMETIC_LIMIT');
  const boundCases = await one(
    runtime,
    'SELECT m5dev.a02_line_math($1::jsonb,$2::jsonb,$3,$4) AS valid,m5dev.a02_line_math($1::jsonb,$5::jsonb,$3,$4) AS hidden',
    [
      j(hugeResult.lines[0]?.result),
      j(hugeReceipt),
      hugeOccurrence.occurrenceRef,
      hugeOccurrence.bindingRef,
      j(hidden),
    ],
  );
  assert.deepEqual(boundCases, { valid: true, hidden: false });
  const runtimePid = (await one(runtime, 'SELECT pg_backend_pid() pid')).pid;
  async function waitExpiredWhileLocked(expiry: string) {
    let waited = false;
    for (let i = 0; i < 320; i++) {
      const x = await one(
        owner,
        `SELECT clock_timestamp()>=$2::timestamptz expired,EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock') blocked`,
        [runtimePid, expiry],
      );
      if (x.blocked) waited = true;
      if (x.expired) {
        assert(waited, 'actual runtime lock wait not witnessed');
        return;
      }
      await sleep(25);
    }
    assert.fail('native cutoff/lock witness timeout');
  }
  // Reuse a new short-lived offer in a successor, then intentionally hold the
  // source lock over its cutoff; backdated native transaction timestamp cannot
  // pass the actual post-lock freshness check.
  const short = await seed(0, true);
  const raceInput = await draft([
    { kind: 'NEW_CHOICE', offer: short },
    { kind: 'UNKNOWN' },
  ]);
  await fixture.query('BEGIN');
  await fixture.query(
    'UPDATE m5dev.fixture_a02_offer_revision SET is_current=is_current WHERE revision_ref=$1',
    [short.source.offerRevisionRef],
  );
  const beforeRace = await snapshot();
  const racing = transact(runtime, async () =>
    persist(raceInput, await stamp()),
  ).then(
    () => ({ code: 'UNEXPECTED_SUCCESS' }),
    (e: unknown) => e as { code?: string },
  );
  await waitExpiredWhileLocked(short.source.expiresAt);
  await fixture.query('COMMIT');
  assert.equal((await racing).code, '40001');
  assert.deepEqual(await snapshot(), beforeRace);
  sqlDenies++;
  // Two-source successor: first A is selected before its expiry, B is held by
  // fixture transaction until A expires. Receipt and binding for B remain valid;
  // the final common source clock at root CAS rejects the whole successor.
  const earlyA = await seed(0, true);
  await fixture.query('BEGIN');
  await fixture.query(
    'UPDATE m5dev.fixture_a02_offer_revision SET is_current=is_current WHERE revision_ref=$1',
    [offers[1].source.offerRevisionRef],
  );
  const beforeMulti = await snapshot();
  const multi = draft([
    { kind: 'NEW_CHOICE', offer: earlyA },
    { kind: 'NEW_CHOICE', offer: offers[1] },
  ]).then(
    () => ({ code: 'UNEXPECTED_SUCCESS' }),
    (e: unknown) => e as { code?: string; message?: string },
  );
  await waitExpiredWhileLocked(earlyA.source.expiresAt);
  await fixture.query('COMMIT');
  const multiOutcome = await multi;
  assert.equal(multiOutcome.code, '40001');
  assert.match(
    ('message' in multiOutcome ? multiOutcome.message : undefined) ?? '',
    /A02_SOURCE_STALE/,
  );
  assert.deepEqual(await snapshot(), beforeMulti);
  sqlDenies++;
  const beforeOrdering = await snapshot();
  await assert.rejects(
    draft([{ kind: 'NEW_CHOICE', offer: offers[0] }, { kind: 'UNKNOWN' }], {
      appendAfterCas: true,
    }),
    /A02_BINDING_ACTOR_CONFLICT/,
  );
  assert.deepEqual(await snapshot(), beforeOrdering);
  sqlDenies++;
  // All binding locks and root CAS alone are not a durable command. If the
  // selected source expires before the command seal, DB rejects and rolls back
  // even a direct writer pausing deliberately after CAS.
  const beforeSeal = await snapshot(),
    shortSeal = await seed(0, true);
  await assert.rejects(
    draft([{ kind: 'NEW_CHOICE', offer: shortSeal }, { kind: 'UNKNOWN' }], {
      afterCas: async () => {
        for (let i = 0; i < 320; i++) {
          if (
            (
              await one(
                owner,
                'SELECT clock_timestamp()>=$1::timestamptz expired',
                [shortSeal.source.expiresAt],
              )
            ).expired
          )
            return;
          await sleep(25);
        }
        assert.fail('native seal cutoff timeout');
      },
    }),
    /A02_SOURCE_STALE/,
  );
  assert.deepEqual(await snapshot(), beforeSeal);
  sqlDenies++;
  // Symmetric calculation seal: expiry after native lines/scope and root CAS
  // but before command receipt must also roll back all immutable writes.
  const shortCalc = await seed(0, true);
  const sealInput = await draft([
    { kind: 'NEW_CHOICE', offer: shortCalc },
    { kind: 'UNKNOWN' },
  ]);
  await rejected(
    runtime,
    async () =>
      persist(sealInput, await stamp(), undefined, async () => {
        for (let i = 0; i < 320; i++) {
          if (
            (
              await one(
                owner,
                'SELECT clock_timestamp()>=$1::timestamptz expired',
                [shortCalc.source.expiresAt],
              )
            ).expired
          )
            return;
          await sleep(25);
        }
        assert.fail('native calc seal cutoff timeout');
      }),
    /A02_CALCULATION_SOURCE_STALE/,
  );

  assert.equal(
    (
      await one(
        owner,
        'SELECT count(*)::int n FROM m5dev.calculation_version WHERE costing_id=$1',
        [root],
      )
    ).n,
    3,
  );
  return {
    sqlDenies,
    exactKnownScope: '333/11',
    partialKnownLine: '30/1',
    calculationVersions: 3,
    repeatedDigestDistinct: true,
    finalRootGeneration: generation,
    finalDraftOrdinal: draftNo,
    stalePostLockDenied: true,
    multiSourceSealDenied: true,
    postCasAppendDenied: true,
    commandSealExpiryDenied: true,
    calcCommandSealExpiryDenied: true,
    hiddenBillingQuotientDenied: true,
    oldHistoryPreserved: true,
  };
}
