/** Direct native Q proof against one explicitly owned, independently prepared
 * genuine 06 synthetic history. Never use a real inquiry, seller or database. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import {
  evaluateA04QuoteApproval,
  evaluateA04QuoteDraft,
  type A04DisplayRefs,
  type A04QuoteApprovalInput,
  type A04QuoteContext,
  type A04QuoteDraftInput,
  type A04QuoteDraftResult,
} from '../quote-projection.js';
import type { A03MarginInput } from '../../a03/margin-assessment.js';
import {
  assertA04FixtureTarget,
  assertA04OwnerTarget,
  assertA04ReadTarget,
  type A04Receipt,
} from './ownership.js';
type Selection = Readonly<{
  inquiryId: string;
  costingId: string;
  calculationVersionRef: string;
  costingVersion: number;
  assessmentVersionRef: string;
  technicalWitnessVersionRef: string;
  sellerQuoteProfileVersionRef: string;
  displayWitnessVersionRef: string;
  terms: Readonly<{ versionRef: string; evidenceRef: string }>;
}>;
type Current = Readonly<{
  context: A04QuoteContext;
  marginInput: A03MarginInput;
}>;
type Witness = Pick<
  A04QuoteDraftInput,
  'technicalWitness' | 'sellerProfile' | 'termsWitness' | 'displayWitness'
>;
function canonical(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (x !== null && typeof x === 'object')
    return (
      '{' +
      Object.keys(x)
        .sort()
        .map(
          (k) =>
            JSON.stringify(k) +
            ':' +
            canonical((x as Record<string, unknown>)[k]),
        )
        .join(',') +
      '}'
    );
  return JSON.stringify(x);
}
const digest = (x: unknown) =>
  createHash('sha256').update(canonical(x)).digest('hex');
const j = JSON.stringify;
const id = randomUUID;
async function one<T extends Record<string, unknown>>(
  c: Client,
  sql: string,
  params: unknown[] = [],
): Promise<T> {
  const r = await c.query<T>(sql, params);
  assert.equal(r.rows.length, 1);
  assert(r.rows[0]);
  return r.rows[0];
}
async function tx<T>(c: Client, fn: () => Promise<T>): Promise<T> {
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
function maps(
  d: Pick<A04QuoteDraftInput, 'intent' | 'displayWitness'>,
): A04DisplayRefs {
  return {
    quoteRef: id(),
    parts: d.intent.parts.map((p) => ({
      partRef: p.partRef,
      displayRef: id(),
    })),
    sections: d.displayWitness.sections.map((s) => ({
      sectionRef: s.sectionRef,
      displayRef: id(),
    })),
    lines: d.displayWitness.lines.map((l) => ({
      salesLineRef: l.salesLineRef,
      displayRef: id(),
    })),
  };
}
export async function runA04SchemaProof(
  owner: Client,
  fixture: Client,
  runtime: Client,
  receipt: A04Receipt,
  a: Selection,
  b: Selection,
  manager: string,
  withoutGrant: string,
) {
  await assertA04OwnerTarget(owner, receipt);
  await assertA04FixtureTarget(fixture, receipt);
  await assertA04ReadTarget(runtime, receipt, 'stdu_runtime');
  assert.equal(a.inquiryId, b.inquiryId);
  assert.notEqual(a.costingId, b.costingId);
  const counts = () =>
    one(
      owner,
      `SELECT (SELECT count(*)::text FROM m5dev.q_package) packages,(SELECT count(*)::text FROM m5dev.q_draft_version) drafts,(SELECT count(*)::text FROM m5dev.q_revision) revisions,(SELECT count(*)::text FROM m5dev.q_command_receipt) receipts,(SELECT count(*)::text FROM m5dev.q_display_map) maps,(SELECT count(*)::text FROM m5dev.q_draft_part) draft_parts,(SELECT count(*)::text FROM m5dev.q_revision_part) revision_parts,(SELECT count(*)::text FROM public.audit_event WHERE action LIKE 'm5.quote.%' AND outcome='SUCCESS') audits`,
    );
  const historic = () =>
    one(
      owner,
      `SELECT jsonb_build_object('roots',(SELECT jsonb_agg(to_jsonb(k) ORDER BY id) FROM m5dev.costing_root k),'drafts',(SELECT jsonb_agg(to_jsonb(k) ORDER BY id) FROM m5dev.draft_version k),'calcs',(SELECT jsonb_agg(to_jsonb(k) ORDER BY id) FROM m5dev.calculation_version k),'assessments',(SELECT jsonb_agg(to_jsonb(k) ORDER BY id) FROM m5dev.m_assessment k),'decisions',(SELECT jsonb_agg(to_jsonb(k) ORDER BY id) FROM m5dev.m_decision k),'inquiry',(SELECT to_jsonb(i) FROM public.inquiry i WHERE i.id=$1)) AS v`,
      [a.inquiryId],
    );
  const old = await historic();
  let denies = 0;
  async function denied(fn: () => Promise<unknown>, pattern: RegExp) {
    const before = await counts();
    await assert.rejects(tx(runtime, fn), pattern);
    assert.deepEqual(await counts(), before);
    denies++;
  }
  const clock = async () =>
    String(
      (await one(runtime, 'SELECT m5dev.utc_text(clock_timestamp()) at')).at,
    );
  const expiry = async (seconds: number) =>
    String(
      (
        await one(
          runtime,
          'SELECT m5dev.utc_text(clock_timestamp()+make_interval(secs=>$1)) at',
          [seconds],
        )
      ).at,
    );
  async function authority(s: Selection, actor = manager) {
    const capturedAt = await clock();
    const c = (
      await one<{ value: Current }>(
        runtime,
        'SELECT m5dev.q_lock_context($1,$2,$3,$4,$5,$6::timestamptz) value',
        [
          s.inquiryId,
          s.costingId,
          s.calculationVersionRef,
          s.assessmentVersionRef,
          s.costingVersion,
          capturedAt,
        ],
      )
    ).value;
    const w = (
      await one<{ value: Witness }>(
        runtime,
        'SELECT m5dev.q_lock_witnesses($1::jsonb,$2,$3,$4,$5,$6,$7::timestamptz) value',
        [
          j(c.context),
          s.technicalWitnessVersionRef,
          s.sellerQuoteProfileVersionRef,
          s.terms.versionRef,
          s.displayWitnessVersionRef,
          actor,
          capturedAt,
        ],
      )
    ).value;
    return { ...c, ...w, capturedAt };
  }
  async function materialize(
    s: Selection,
    opts: {
      packageRef?: string;
      parent?: A04QuoteDraftInput;
      predecessor?: string;
      actor?: string;
      seconds?: number;
    } = {},
  ) {
    const v = await authority(s, opts.actor ?? manager),
      { capturedAt, ...source } = v,
      sections = v.displayWitness.sections.map((x) => x.sectionRef);
    assert(sections.length >= 1);
    const intent: A04QuoteDraftInput['intent'] = {
      managerRef: opts.actor ?? manager,
      capturedAt,
      expiresAt: await expiry(opts.seconds ?? 120),
      presentation: sections.length > 1 ? 'MIXED' : 'LINE',
      detailSectionRefs: sections.length > 1 ? [sections[0]!] : [],
      parts: sections.map((ref) => ({ partRef: id(), sectionRefs: [ref] })),
      selectedTermsVersionRef: s.terms.versionRef,
      selectedTermsEvidenceRef: s.terms.evidenceRef,
      reason: 'Explicit native fictional quote proof',
    };
    return {
      kind: 'A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1',
      packageRef: opts.packageRef ?? id(),
      quoteDraftRef: id(),
      quoteDraftNo: opts.parent ? opts.parent.quoteDraftNo + 1 : 1,
      parentDraftRef: opts.parent?.quoteDraftRef ?? null,
      predecessorRevisionRef: opts.predecessor ?? null,
      ...source,
      intent,
      displayRefs: maps({ displayWitness: v.displayWitness, intent }),
    } satisfies A04QuoteDraftInput;
  }
  async function audit(
    d: A04QuoteDraftInput,
    action: string,
    reason: string,
    generation: number,
    extra: Record<string, string> = {},
  ) {
    await runtime.query(
      `INSERT INTO public.audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,'QuotePackage',$4,'SUCCESS',$5,$6,$7::jsonb)`,
      [
        id(),
        manager,
        action,
        d.packageRef,
        reason,
        id(),
        j({
          inquiryId: d.context.inquiryRef,
          draftVersionId: d.quoteDraftRef,
          version: generation,
          partCount: d.intent.parts.length,
          sectionCount: d.displayWitness.sections.length,
          ...extra,
        }),
      ],
    );
  }
  type DraftFault =
    | 'projection'
    | 'noReceipt'
    | 'noAudit'
    | 'wrongInquiryVersion'
    | 'lateExpiry';
  async function draft(
    s: Selection,
    opts: {
      parent?: A04QuoteDraftInput;
      predecessor?: string;
      generation?: number;
      fault?: DraftFault;
      actor?: string;
    } = {},
  ) {
    const d = await materialize(s, {
      ...(opts.parent
        ? { packageRef: opts.parent.packageRef, parent: opts.parent }
        : {}),
      ...(opts.predecessor ? { predecessor: opts.predecessor } : {}),
      ...(opts.actor ? { actor: opts.actor } : {}),
      seconds: opts.fault === 'lateExpiry' ? 2 : 120,
    });
    const result = evaluateA04QuoteDraft(d),
      c = d.context,
      gen = opts.generation ?? 1;
    const inquiryVersion = Number(
      (
        await one(runtime, 'SELECT version FROM public.inquiry WHERE id=$1', [
          s.inquiryId,
        ])
      ).version,
    );
    if (!opts.parent)
      await runtime.query(
        'INSERT INTO m5dev.q_package(id,inquiry_id,version,current_draft_id,latest_approved_revision_id,created_by,created_at) VALUES($1,$2,1,$3,NULL,$4,$5)',
        [
          d.packageRef,
          c.inquiryRef,
          d.quoteDraftRef,
          d.intent.managerRef,
          d.intent.capturedAt,
        ],
      );
    const projection =
      opts.fault === 'projection'
        ? {
            ...result.projection,
            totals: { ...result.projection.totals, totalMinor: '999' },
          }
        : result.projection;
    await runtime.query(
      `INSERT INTO m5dev.q_draft_version(id,package_id,inquiry_id,inquiry_version,no,parent_draft_id,predecessor_revision_id,root_generation,costing_id,costing_draft_id,calculation_id,assessment_id,costing_generation,technical_witness_id,seller_quote_profile_id,terms_version_id,display_version_id,created_by,created_at,expires_at,algorithm_version,input_snapshot,draft_digest,projection_snapshot,projection_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb,$23,$24::jsonb,$25)`,
      [
        d.quoteDraftRef,
        d.packageRef,
        c.inquiryRef,
        inquiryVersion + (opts.fault === 'wrongInquiryVersion' ? 1 : 0),
        d.quoteDraftNo,
        d.parentDraftRef,
        d.predecessorRevisionRef,
        gen,
        c.costingRef,
        c.draftVersionRef,
        c.calculationVersionRef,
        c.assessmentVersionRef,
        c.costingGeneration,
        d.technicalWitness.witnessVersionRef,
        d.sellerProfile.versionRef,
        d.termsWitness.versionRef,
        d.displayWitness.versionRef,
        d.intent.managerRef,
        d.intent.capturedAt,
        d.intent.expiresAt,
        result.algorithmVersion,
        j(d),
        result.draftDigest,
        j(projection),
        result.projectionDigest,
      ],
    );
    if (opts.parent)
      await runtime.query(
        'UPDATE m5dev.q_package SET version=$1,current_draft_id=$2 WHERE id=$3 AND version=$4',
        [gen, d.quoteDraftRef, d.packageRef, gen - 1],
      );
    if (opts.fault === 'lateExpiry')
      await runtime.query('SELECT pg_sleep(2.1)');
    const action = !opts.parent
      ? 'CREATE'
      : opts.predecessor
        ? 'NEW_REVISION'
        : 'SUCCESSOR';
    if (opts.fault !== 'noReceipt')
      await runtime.query(
        `INSERT INTO m5dev.q_command_receipt(actor_id,scope_kind,scope_id,key,action,request_digest,result_package_id,result_version,result_draft_id,result_revision_id,result_status,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,'DRAFT',$10)`,
        [
          d.intent.managerRef,
          action === 'CREATE' ? 'INQUIRY' : 'QUOTE',
          action === 'CREATE' ? c.inquiryRef : d.packageRef,
          id(),
          action,
          digest(['native-q-proof', d.quoteDraftRef]),
          d.packageRef,
          gen,
          d.quoteDraftRef,
          d.intent.capturedAt,
        ],
      );
    if (opts.fault !== 'noAudit')
      await audit(
        d,
        action === 'CREATE'
          ? 'm5.quote.created'
          : action === 'NEW_REVISION'
            ? 'm5.quote.revision.draft.created'
            : 'm5.quote.draft.saved',
        action === 'CREATE'
          ? 'QUOTE_DRAFT_CREATED'
          : action === 'NEW_REVISION'
            ? 'QUOTE_REVISION_DRAFT_CREATED'
            : 'QUOTE_DRAFT_SAVED',
        gen,
        opts.predecessor ? { predecessorRevisionId: opts.predecessor } : {},
      );
    return { d, result, gen };
  }
  async function approve(
    d: A04QuoteDraftInput,
    result: A04QuoteDraftResult,
    generation: number,
    revisionNo = 1,
    fault?: 'noAudit' | 'projection',
  ) {
    const approvedAt = await clock(),
      input: A04QuoteApprovalInput = {
        kind: 'A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1',
        draft: d,
        expectedDraftDigest: result.draftDigest,
        approvalRef: id(),
        revisionNo,
        approvedBy: manager,
        approvedAt,
        currentContext: d.context,
        displayRefs: maps(d),
      },
      approved = evaluateA04QuoteApproval(input),
      { draft: _, ...intent } = input;
    void _;
    await runtime.query(
      `INSERT INTO m5dev.q_revision(id,package_id,inquiry_id,draft_id,revision_no,predecessor_revision_id,root_generation,approved_by,approved_at,algorithm_version,draft_digest,approval_intent_snapshot,projection_snapshot,projection_digest,approval_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15)`,
      [
        input.approvalRef,
        d.packageRef,
        d.context.inquiryRef,
        d.quoteDraftRef,
        revisionNo,
        d.predecessorRevisionRef,
        generation,
        manager,
        approvedAt,
        approved.algorithmVersion,
        approved.draftDigest,
        j(intent),
        j(
          fault === 'projection'
            ? {
                ...approved.projection,
                publicTerms: 'TEST_ONLY Different terms',
              }
            : approved.projection,
        ),
        approved.projectionDigest,
        approved.approvalDigest,
      ],
    );
    await runtime.query(
      'UPDATE m5dev.q_package SET version=$1,latest_approved_revision_id=$2 WHERE id=$3 AND version=$4',
      [generation, input.approvalRef, d.packageRef, generation - 1],
    );
    await runtime.query(
      `INSERT INTO m5dev.q_command_receipt(actor_id,scope_kind,scope_id,key,action,request_digest,result_package_id,result_version,result_draft_id,result_revision_id,result_status,created_at) VALUES($1,'QUOTE',$2,$3,'APPROVE',$4,$2,$5,$6,$7,'APPROVED_PRIVATE',$8)`,
      [
        manager,
        d.packageRef,
        id(),
        digest(['native-approve-proof', input.approvalRef]),
        generation,
        d.quoteDraftRef,
        input.approvalRef,
        approvedAt,
      ],
    );
    if (fault !== 'noAudit')
      await audit(
        d,
        'm5.quote.approved',
        'QUOTE_PRIVATE_APPROVED',
        generation,
        { revisionId: input.approvalRef },
      );
    return { id: input.approvalRef, approved };
  }
  await denied(
    () =>
      runtime.query(
        'UPDATE m5dev.costing_root SET version=version WHERE id=$1',
        [a.costingId],
      ),
    /permission denied/,
  );
  await denied(() => draft(a, { fault: 'projection' }), /A04_DRAFT_PROJECTION/);
  await denied(
    () => draft(a, { fault: 'wrongInquiryVersion' }),
    /A04_INQUIRY_VERSION_CHANGED/,
  );
  await denied(() => draft(a, { fault: 'noAudit' }), /A04_.*INCOMPLETE/);
  await denied(
    () => draft(a, { fault: 'noReceipt' }),
    /no rows|A04_.*INCOMPLETE|query returned no rows/,
  );
  // Direct persisted actor authority, not a forged session.
  const knownWitness = (
    await one<{ engineer: string }>(
      owner,
      'SELECT engineer_id::text engineer FROM m5dev.fixture_q_technical_version WHERE id=$1',
      [a.technicalWitnessVersionRef],
    )
  ).engineer;
  await denied(
    () =>
      runtime.query("SELECT m5dev.q_actor_allowed($1,$2,'CREATE',$3)", [
        withoutGrant,
        a.inquiryId,
        knownWitness,
      ]),
    /A04_ACTOR_FORBIDDEN/,
  );
  await denied(
    () => draft(a, { fault: 'lateExpiry' }),
    /A04_.*EXPIRED|A04_DRAFT_INPUT/,
  );
  const first = await tx(runtime, () => draft(a));
  assert.equal(
    (
      await one(runtime, 'SELECT m5dev.q_children_complete($1,NULL) ok', [
        first.d.quoteDraftRef,
      ])
    ).ok,
    true,
  );
  await denied(
    () => approve(first.d, first.result, 2, 1, 'projection'),
    /A04_APPROVAL_PROJECTION/,
  );
  await denied(
    () => approve(first.d, first.result, 2, 1, 'noAudit'),
    /A04_.*INCOMPLETE/,
  );
  const approved = await tx(runtime, () => approve(first.d, first.result, 2));
  const saved = await one(
    owner,
    'SELECT to_jsonb(r) v FROM m5dev.q_revision r WHERE id=$1',
    [approved.id],
  );
  assert.equal(
    (
      await one(runtime, 'SELECT m5dev.q_children_complete($1,$2) ok', [
        first.d.quoteDraftRef,
        approved.id,
      ])
    ).ok,
    true,
  );
  await denied(
    () =>
      runtime.query(
        'UPDATE m5dev.q_revision SET revision_no=revision_no WHERE id=$1',
        [approved.id],
      ),
    /permission denied/,
  );
  await denied(
    () =>
      runtime.query('DELETE FROM m5dev.q_display_map WHERE draft_id=$1', [
        first.d.quoteDraftRef,
      ]),
    /permission denied/,
  );
  const next = await tx(runtime, () =>
    draft(b, { parent: first.d, predecessor: approved.id, generation: 3 }),
  );
  assert.notEqual(
    next.d.sellerProfile.sellerRef,
    first.d.sellerProfile.sellerRef,
  );
  const approvedNext = await tx(runtime, () =>
    approve(next.d, next.result, 4, 2),
  );
  assert.notEqual(approvedNext.id, approved.id);
  assert.deepEqual(
    await one(
      owner,
      'SELECT to_jsonb(r) v FROM m5dev.q_revision r WHERE id=$1',
      [approved.id],
    ),
    saved,
  );
  // Source lineage: retire original independent legal source, no revival, no
  // skipped version, and no replacement row for another seller in same root.
  const legal = await one<{ v: Record<string, unknown> }>(
    fixture,
    'SELECT to_jsonb(r) v FROM m5dev.fixture_q_legal_version r WHERE id=$1',
    [first.d.sellerProfile.legalIdentityVersionRef],
  );
  const oldLegal = legal.v;
  await fixture.query(
    'UPDATE m5dev.fixture_q_legal_version SET is_current=false WHERE id=$1',
    [oldLegal.id],
  );
  await assert.rejects(
    fixture.query(
      'UPDATE m5dev.fixture_q_legal_version SET is_current=true WHERE id=$1',
      [oldLegal.id],
    ),
    /A04_FIXTURE_IMMUTABLE/,
  );
  denies++;
  async function insertLegal(no: number, sellerRef: string) {
    const newId = id(),
      snap = {
        ...(oldLegal.legal_snapshot as Record<string, unknown>),
        versionRef: newId,
        sellerRef,
        evidenceRef: id(),
        confirmedAt: String(
          (await one(fixture, 'SELECT m5dev.utc_text(clock_timestamp()) at'))
            .at,
        ),
      };
    await fixture.query(
      'INSERT INTO m5dev.fixture_q_legal_version(id,root_ref,version_no,seller_ref,valid_from,valid_until,is_current,legal_snapshot,legal_digest) VALUES($1,$2,$3,$4,$5,$6,true,$7::jsonb,$8)',
      [
        newId,
        oldLegal.root_ref,
        no,
        sellerRef,
        oldLegal.valid_from,
        oldLegal.valid_until,
        j(snap),
        digest(snap),
      ],
    );
  }
  await assert.rejects(
    insertLegal(Number(oldLegal.version_no) + 2, String(oldLegal.seller_ref)),
    /A04_FIXTURE_LINEAGE/,
  );
  denies++;
  await assert.rejects(
    insertLegal(Number(oldLegal.version_no) + 1, id()),
    /A04_FIXTURE_LINEAGE_SCOPE/,
  );
  denies++;
  await insertLegal(
    Number(oldLegal.version_no) + 1,
    String(oldLegal.seller_ref),
  );
  assert.deepEqual(
    (
      await one<{ v: Record<string, unknown> }>(
        fixture,
        'SELECT to_jsonb(r) v FROM m5dev.fixture_q_legal_version r WHERE id=$1',
        [oldLegal.id],
      )
    ).v,
    { ...oldLegal, is_current: false },
  );
  assert.equal(
    (
      await one(
        fixture,
        'SELECT count(*)::int n FROM m5dev.fixture_q_legal_version WHERE root_ref=$1 AND is_current AND version_no=$2',
        [oldLegal.root_ref, Number(oldLegal.version_no) + 1],
      )
    ).n,
    1,
  );
  await denied(() => authority(a), /A04_WITNESS_STALE/);
  assert.deepEqual(
    await one(
      owner,
      'SELECT to_jsonb(r) v FROM m5dev.q_revision r WHERE id=$1',
      [approved.id],
    ),
    saved,
  );
  assert.deepEqual(await historic(), old);
  return {
    sqlDenies: denies,
    firstProjection: approved.approved.projection.totals,
    secondProjection: approvedNext.approved.projection.totals,
    independentSellerSwitch: true,
    previousHistoryInvariant: true,
    oldPermissionsDenied: true,
    sourceLineageDenied: true,
    nextVersionExplicit: true,
    mandatoryAuditAndReceipt: true,
    lateExpiryRollback: true,
    normalizedPrivateChildren: true,
    fullDomainState: 'INCOMPLETE',
    authority: 'SYNTHETIC_TEST_ONLY',
  };
}
