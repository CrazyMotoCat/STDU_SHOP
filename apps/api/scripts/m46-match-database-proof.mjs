/** Real disposable PostgreSQL negative authority and DDL bound proof.
 * Receives only the previous negative proof's quarantined, revoked attempt.
 * No synthetic CLEAN, positive result, catalogue publication or plan is made. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildMatchProjection } from '../dist/specifications/live-match.js';
import { ungroup } from '../dist/specifications/specification-grouping.js';
import { proveEngineeringDenials } from './m46-engineering-database-proof.mjs';
export async function proveSpecificationWorkflowDenials(
  owner,
  { staff, session, inquiry, doc, run },
) {
  const one = async (sql, args = []) => (await owner.query(sql, args)).rows[0];
  const acl = await one(`SELECT
  NOT has_table_privilege('stdu_runtime','m46.match_plan','SELECT,INSERT,UPDATE,DELETE') AS no_direct_plan,
  NOT has_table_privilege('stdu_runtime','m46.match_decision','SELECT,INSERT,UPDATE,DELETE') AS no_direct_decision,
  NOT has_table_privilege('stdu_runtime','m46.duplicate_group','SELECT,INSERT,UPDATE,DELETE') AS no_direct_groups,
  NOT has_table_privilege('stdu_m46_processor','m46.duplicate_member','SELECT,INSERT,UPDATE,DELETE') AS processor_no_member,
  NOT has_table_privilege('stdu_runtime','m46.technical_event','INSERT,UPDATE,DELETE') AS no_approval,
  NOT has_function_privilege('stdu_runtime','m46.catalog_for_skus(text[])','EXECUTE') AS only_scoped_catalog,
  NOT has_function_privilege('stdu_scan_worker','m46.append_match_plan(uuid,uuid,integer,uuid,uuid,uuid,jsonb,jsonb,jsonb)','EXECUTE') AS scan_no_plan`);
  assert.ok(Object.values(acl).every((x) => x === true));
  const read = (
    await one(
      "SELECT m46.read_extractions($1,$2,1,$3,$4,'DETAIL',NULL,NULL,50) AS value",
      [staff, session, inquiry, run],
    )
  ).value;
  assert.equal(read.data.state, 'REVOKED');
  assert.equal(read.data.result, null);
  assert.equal(read.data.candidateCount, 0);
  assert.equal(
    (
      await one(
        "SELECT m46.read_extractions($1,$2,1,$3,$4,'DETAIL',NULL,NULL,50) AS value",
        [staff, session, randomUUID(), run],
      )
    ).value.error,
    'NOT_FOUND',
  );
  const req = randomUUID();
  const version = (
    await one('SELECT version FROM inquiry WHERE id=$1', [inquiry])
  ).version;
  assert.equal(
    (
      await one(
        'SELECT m46.start_extraction_command($1,$2,1,$3,$4,$5,$6) AS value',
        [staff, session, inquiry, doc, req, version + 1],
      )
    ).value.error,
    'VERSION_CONFLICT',
  );
  const valid = await one(
    'SELECT m46.start_extraction_command($1,$2,1,$3,$4,$5,$6) AS value',
    [staff, session, inquiry, doc, randomUUID(), version],
  );
  assert.equal(valid.value.error, 'NOT_FOUND');
  const cmd = JSON.stringify({
    kind: 'REFRESH',
    expectedVersion: 0,
    expectedPlanId: null,
    body: {},
  });
  assert.equal(
    (
      await one(
        'SELECT m46.match_context($1,$2,1,$3,$4,$5,$6::jsonb) AS value',
        [staff, session, inquiry, run, randomUUID(), cmd],
      )
    ).value.error,
    'NOT_FOUND',
  );
  assert.equal(
    (
      await one(
        'SELECT m46.append_match_plan($1,$2,1,$3,$4,$5,$6::jsonb,NULL,NULL) AS value',
        [staff, session, inquiry, run, randomUUID(), cmd],
      )
    ).value.error,
    'NOT_FOUND',
  );
  assert.equal(
    (
      await one(
        "SELECT m46.read_match_plan($1,$2,1,$3,$4,NULL,'HEAD',NULL,NULL,1) AS value",
        [staff, session, inquiry, run],
      )
    ).value.error,
    'NOT_FOUND',
  );
  assert.equal(
    (
      await one('SELECT m46.cancel_extraction($1,$2,1,$3,$4,$5) AS value', [
        staff,
        session,
        inquiry,
        run,
        randomUUID(),
      ])
    ).value.error,
    'NOT_FOUND',
  );
  assert.equal(
    (
      await one(
        'SELECT count(*)::int AS n FROM m46.match_plan WHERE run_id=$1',
        [run],
      )
    ).n,
    0,
  );
  assert.equal(
    (
      await one(
        'SELECT count(*)::int AS n FROM m46.technical_event WHERE run_id=$1',
        [run],
      )
    ).n,
    0,
  );
  assert.equal(
    (
      await one(
        'SELECT outcome FROM m46.spec_workflow_event WHERE request_id=$1',
        [req],
      )
    ).outcome,
    'DENIED',
  );
  await assert.rejects(
    owner.query(
      "UPDATE m46.spec_workflow_event SET outcome='OK' WHERE request_id=$1",
      [req],
    ),
  );
  const precision = await one(
    "SELECT (power(10::numeric,95)+('0.'||repeat('0',95)||'1')::numeric)::text AS value",
  );
  assert.equal(
    precision.value,
    '1' + '0'.repeat(95) + '.' + '0'.repeat(95) + '1',
  );
  for (const object of ['m46.duplicate_group', 'm46.duplicate_member']) {
    const name = object.split('.')[1] + '_quantity_decimal_check';
    const sql = (
      await one(
        'SELECT pg_get_constraintdef(oid) AS val FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2',
        [object, name],
      )
    ).val;
    assert.match(sql, /193/);
  }
  // Pure data validation of a synthetic proposal, NEVER a DB plan, scan,
  // grant, catalogue authority or positive admission. The actual catalogue
  // publication/worker/HTTP chain is independently covered in hosted CI.
  const source = JSON.parse(
    await readFile(
      new URL(
        '../test/fixtures/m46-persistence-extraction.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ).find((f) => f.name === 'positive').extraction;
  const identity = {
    brandId: randomUUID(),
    manufacturerName: 'Synthetic fixture',
    originalPartNumber: 'MX17',
    modification: null,
  };
  const item = {
    productId: randomUUID(),
    publishedRevisionId: randomUUID(),
    publicationState: 'PUBLISHED',
    activeBrand: true,
    rootIdentity: identity,
    revisionIdentity: identity,
    identityConfirmed: true,
    confirmationRef: randomUUID(),
  };
  const fakeRun = randomUUID(),
    ctx = {
      inquiryVersion: 1,
      catalog: {
        snapshot: { snapshotId: 'fixture', records: [item] },
        facts: [],
      },
      choices: [],
      extraction: source,
      previous: null,
    };
  let projection = buildMatchProjection(fakeRun, randomUUID(), staff, ctx, {
    kind: 'REFRESH',
    expectedVersion: 0,
    expectedPlanId: null,
    body: {},
  }).projection;
  for (const ord of [2, 3]) {
    const ref = ungroup(projection.plan).rows.find(
      (r) => r.ref.ordinal === ord,
    ).ref;
    const decision = {
      kind: 'MANUAL_IDENTIFICATION',
      ordinal: ord,
      rowDigest: ref.candidateDigest,
      productId: item.productId,
      revisionId: item.publishedRevisionId,
      modificationEvidence: 'CONFIRMED_NONE',
      confirmedUnitLiteral: 'pcs',
      reason: 'Synthetic pure projection',
    };
    const built = buildMatchProjection(fakeRun, randomUUID(), staff, ctx, {
      kind: decision.kind,
      expectedVersion: ord - 1,
      expectedPlanId: null,
      body: decision,
    });
    ctx.choices.push(built.decision);
    projection = built.projection;
  }
  assert.equal(projection.plan.groups[0].quantityDecimal, '3.375');
  const groupOk = async (p) =>
    (
      await one('SELECT m46.match_group_inventory($1::jsonb) AS ok', [
        JSON.stringify(p),
      ])
    ).ok;
  assert.equal(await groupOk(projection), true);
  for (const mutate of [
    (p) => {
      p.plan.groups[0].quantityDecimal = '999';
    },
    (p) => {
      p.plan.groups[0].contributions[0].memberOrdinals.pop();
    },
    (p) => {
      p.plan.groups[0].contributions[0].section.hierarchy = [
        { level: 'SECTION', label: 'forged' },
      ];
    },
    (p) => {
      p.plan.groups[0].rawUnit = 'kg';
    },
  ]) {
    const bad = structuredClone(projection);
    mutate(bad);
    assert.equal(await groupOk(bad), false);
  }
  await proveEngineeringDenials(owner, {
    staff,
    session,
    inquiry,
    run,
    projection,
  });
  console.log(
    'PASS pure PostgreSQL group inventory on exact synthetic adapter projection + tampered total/member/section/unit controls; no stored plan.',
  );
  console.log(
    'PASS M4.6.3 PostgreSQL negative workflow proof: scoped revoked receipt, exact OCC, no unqualified extraction/plan/approval, private catalogue/ACL, immutable audit, 193-character exact decimal bound.',
  );
}
