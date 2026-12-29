/** Actual disposable SQL invariants without fabricating a qualified source,
 * published product or APPROVAL. Positive workflow is the separate real hosted
 * guest/scan/extract/catalog/staff/browser acceptance. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeTechnicalLines } from '../dist/specifications/engineering-technical-lines.js';
import { buildLiveEngineeringLines } from '../dist/specifications/live-engineering.js';

export async function proveEngineeringDenials(
  owner,
  { staff, session, inquiry, run, projection },
) {
  const one = async (sql, args = []) => (await owner.query(sql, args)).rows[0];
  const acl = await one(`SELECT
  NOT has_table_privilege('stdu_runtime','m46.technical_revision','SELECT,INSERT,UPDATE,DELETE') AS no_direct_revision,
  NOT has_table_privilege('stdu_runtime','m46.technical_event','SELECT,INSERT,UPDATE,DELETE') AS no_direct_event,
  NOT has_function_privilege('stdu_runtime','m46.engineering_candidate(jsonb,jsonb,jsonb,uuid,uuid,bigint)','EXECUTE') AS no_pure_writer,
  NOT has_function_privilege('stdu_runtime','m46.engineering_targets(uuid[])','EXECUTE') AS no_unscoped_target,
  NOT has_function_privilege('stdu_scan_worker','m46.append_technical_command(uuid,uuid,integer,uuid,uuid,uuid,integer,jsonb,jsonb)','EXECUTE') AS scanner_no_approval,
  NOT has_function_privilege('stdu_m46_processor','m46.engineering_context(uuid,uuid,integer,uuid,uuid,uuid,integer,jsonb)','EXECUTE') AS processor_no_review,
  EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='m46' AND indexname='m46_unique_discussion_id') AS unique_discussion`);
  assert.ok(Object.values(acl).every((x) => x === true));
  const read = await one(
    "SELECT m46.read_engineering($1,$2,1,$3,$4,'CURRENT',NULL,NULL,0,1,NULL,NULL) AS value",
    [staff, session, inquiry, run],
  );
  assert.equal(read.value.data.status, 'NONE');
  assert.equal(read.value.data.approval, null);
  assert.equal(read.value.data.version, 0);
  assert.equal(
    (
      await one(
        "SELECT m46.read_engineering($1,$2,1,$3,$4,'CURRENT',NULL,NULL,0,1,NULL,NULL) AS value",
        [staff, session, randomUUID(), run],
      )
    ).value.error,
    'NOT_FOUND',
  );
  const cmd = {
    kind: 'CREATE',
    planId: randomUUID(),
    revisionDigest: null,
    reason: 'Synthetic negative unauthorized command',
  };
  const req = randomUUID();
  assert.equal(
    (
      await one(
        'SELECT m46.engineering_context($1,$2,1,$3,$4,$5,0,$6::jsonb) AS value',
        [staff, session, inquiry, run, req, JSON.stringify(cmd)],
      )
    ).value.error,
    'NOT_FOUND',
  );
  assert.equal(
    (
      await one(
        'SELECT m46.append_technical_command($1,$2,1,$3,$4,$5,0,$6::jsonb,NULL) AS value',
        [staff, session, inquiry, run, req, JSON.stringify(cmd)],
      )
    ).value.error,
    'NOT_FOUND',
  );
  assert.equal(
    (
      await one(
        'SELECT count(*)::int AS n FROM m46.technical_revision WHERE run_id=$1',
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
  const proof = (
    await one(
      "SELECT count(*)::int n FROM m46.spec_workflow_event WHERE actor_id=$1 AND request_id=$2 AND operation='ENGINEERING_COMMAND' AND outcome='DENIED'",
      [staff, req],
    )
  ).n;
  assert.equal(proof, 2);
  const baseline = initializeTechnicalLines(projection.plan);
  assert.deepEqual(
    (
      await one('SELECT m46.engineering_baseline($1::jsonb) AS value', [
        JSON.stringify(projection),
      ])
    ).value,
    baseline.lines,
  );
  const target = {
    productId: randomUUID(),
    revisionId: randomUUID(),
    confirmationRef: randomUUID(),
    identity: {
      brandId: randomUUID(),
      manufacturerName: 'Synthetic different manufacturer',
      originalPartNumber: 'ALT17',
      modification: null,
    },
  };
  const line = baseline.lines[0];
  const body = {
    kind: 'REVISE',
    planId: cmd.planId,
    revisionDigest: 'a'.repeat(64),
    reason: 'Choose explicit different product manually',
    resetSource: false,
    changes: [
      {
        ordinal: line.row.ordinal,
        rowDigest: line.row.candidateDigest,
        kind: 'MANUAL_SUBSTITUTION',
        productId: target.productId,
        revisionId: target.revisionId,
        quantityDecimal: '1.2300',
        unitLiteral: 'pcs',
        technicalNote: 'Synthetic note',
        reason: 'Explicit technical substitute',
      },
    ],
  };
  const request = randomUUID(),
    atMs = Date.now();
  const targets = [{ match: target }, { match: line.catalog }];
  const validated = await one(
    'SELECT m46.engineering_command_valid($1::jsonb) AS ok',
    [JSON.stringify(body)],
  );
  assert.equal(validated.ok, true);
  const projected = buildLiveEngineeringLines(
    {
      atMs,
      plan: projection.plan,
      baseline: baseline.lines,
      targets,
      reset: false,
      blockingWarnings: [...baseline.blockingSourceWarnings].sort(),
      engineerId: staff,
    },
    body,
    staff,
    request,
  );
  const sql = async (edit, offered = targets) =>
    (
      await one(
        'SELECT m46.engineering_candidate($1::jsonb,$2::jsonb,$3::jsonb,$4,$5,$6) AS value',
        [
          JSON.stringify(baseline.lines),
          JSON.stringify(edit),
          JSON.stringify(offered),
          staff,
          request,
          atMs,
        ],
      )
    ).value;
  assert.deepEqual(await sql(body), projected);
  assert.equal(projected[0].catalog.productId, target.productId);
  assert.equal(projected[0].quantityDecimal, '1.2300');
  assert.deepEqual(projected[0].row, line.row);
  assert.deepEqual(projected[0].lastManualChange.priorCatalog, line.catalog);
  const wrong = structuredClone(body);
  wrong.changes[0].rowDigest = 'b'.repeat(64);
  assert.equal(await sql(wrong), null);
  assert.equal(await sql(body, []), null);
  for (const unit of ['\u200b=1', '\u00a0=1', '\u202eabc', '\x00']) {
    if (unit.includes('\x00')) continue; // PostgreSQL JSONB rejects NUL at ingress.
    const forged = structuredClone(body);
    forged.changes[0].unitLiteral = unit;
    assert.equal(
      (
        await one('SELECT m46.engineering_command_valid($1::jsonb) AS ok', [
          JSON.stringify(forged),
        ])
      ).ok,
      false,
    );
  }
  console.log(
    'PASS M4.6.4 actual PostgreSQL engineering ACL/revoked-source/no-write/foreign and independent technical projection/cross-SKU/manual history/exact decimal/forgery/Unicode denials; no positive authority simulated.',
  );
}
