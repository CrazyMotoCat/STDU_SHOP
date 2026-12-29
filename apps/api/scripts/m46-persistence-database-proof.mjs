/** Called only by the disposable M4.6 PostgreSQL proof. Uses its deliberately
 * unqualified QUARANTINED document and revoked test grant. Never fakes CLEAN
 * or successful extraction; confirms the actual negative authority/constraints. */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { proveSpecificationWorkflowDenials } from './m46-match-database-proof.mjs';

export async function proveExtractionPersistenceDenials(
  owner,
  { staff, session, inquiry, doc, grant },
) {
  const one = async (sql, args = []) => (await owner.query(sql, args)).rows[0];
  const acl = await one(`SELECT
    NOT has_table_privilege('stdu_runtime','m46.extraction_result','SELECT,INSERT,UPDATE,DELETE') AS runtime_no_table,
    NOT has_table_privilege('stdu_m46_processor','m46.extraction_candidate','SELECT,INSERT,UPDATE,DELETE') AS processor_no_table,
    NOT has_table_privilege('stdu_scan_worker','m46.extraction_run','SELECT,INSERT,UPDATE,DELETE') AS scanner_no_table,
    NOT has_function_privilege('stdu_runtime','m46.store_extraction(uuid,bytea,uuid,jsonb)','EXECUTE') AS runtime_no_store,
    NOT has_function_privilege('stdu_m46_processor','m46.start_extraction(uuid,uuid,integer,uuid,uuid,uuid)','EXECUTE') AS processor_no_start,
    NOT has_function_privilege('stdu_m46_processor','m46.extraction_receipt(uuid)','EXECUTE') AS processor_no_receipt,
    NOT has_function_privilege('stdu_m46_processor','m46.step_admission_v1(uuid,bytea,text,uuid)','EXECUTE') AS processor_no_internal_admission,
    NOT has_function_privilege('stdu_m46_verifier','m46.inspect_extraction(uuid,uuid,integer,uuid,uuid)','EXECUTE') AS verifier_no_read,
    NOT has_table_privilege('stdu_runtime','m46.technical_event','INSERT,UPDATE,DELETE') AS no_fake_approval,
    NOT has_table_privilege('stdu_m46_processor','m46.match_decision','INSERT,UPDATE,DELETE') AS no_auto_decision`);
  assert.ok(Object.values(acl).every((x) => x === true));
  // Read-only independent SQL validator with genuine generated Python outputs;
  // no fixture state, grant, CLEAN or positive persistence is fabricated.
  const fixtures = JSON.parse(
    await readFile(
      new URL(
        '../test/fixtures/m46-persistence-extraction.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  for (const sample of fixtures) {
    const bytes = Buffer.from(sample.text, 'ascii');
    const sha = createHash('sha256').update(bytes).digest();
    const accepts = async (p) =>
      (
        await one('SELECT m46.csv_candidate_inventory($1::jsonb,$2,$3) AS ok', [
          JSON.stringify(p),
          sha,
          bytes.length,
        ])
      ).ok;
    assert.equal(await accepts(sample.extraction), true, sample.name);
    const wrong = structuredClone(sample.extraction);
    wrong.candidates[1].original_cells[0].value = 'changed';
    assert.equal(await accepts(wrong), false, sample.name);
    const truncated = structuredClone(sample.extraction);
    truncated.candidates.pop();
    assert.equal(await accepts(truncated), false, sample.name);
  }
  console.log(
    'PASS M4.6.2 SQL independent physical-row/cell inventory on generated Python fixtures; no scan/processing permission inferred.',
  );

  const quarantine = await one(
    'SELECT safety_state FROM inquiry_source_document WHERE id=$1',
    [doc],
  );
  assert.equal(quarantine.safety_state, 'QUARANTINED');
  const req = randomUUID();
  assert.equal(
    (
      await one('SELECT m46.start_extraction($1,$2,1,$3,$4,$5) AS value', [
        staff,
        session,
        inquiry,
        doc,
        req,
      ])
    ).value,
    null,
  );
  assert.equal(
    (
      await one(
        'SELECT outcome FROM m46.extraction_access_event WHERE request_id=$1',
        [req],
      )
    ).outcome,
    'DENIED',
  );
  assert.equal(
    (
      await one(
        'SELECT count(*)::int AS n FROM m46.extraction_run WHERE document_id=$1',
        [doc],
      )
    ).n,
    0,
  );
  // Only for negative constraint checks: the deliberately revoked grant from
  // the existing test is not a real admission. This row can never give bytes.
  const seeded = await one(
    `INSERT INTO m46.extraction_run(inquiry_id,document_id,grant_id,actor_id,request_id,sha,size_bytes,mime,policy,profile,
   job_id,job_version,scan_fingerprint,contract_version,parser_version)
  SELECT inquiry_id,document_id,id,actor_id,$2,sha,size_bytes,mime,policy,'CSV-ASCII-1',job_id,job_version,scan_fingerprint,
   'R1-011-synthetic-candidates-draft.1','specification-extraction/0.1.0' FROM m46.processing_grant WHERE id=$1 AND state='REVOKED' RETURNING id`,
    [grant, randomUUID()],
  );
  assert.ok(seeded?.id);
  const run = seeded.id;
  const bypassRequest = randomUUID();
  const bypass = await one("SELECT * FROM m46.step($1,$2,'OPEN',$3)", [
    grant,
    randomBytes(32),
    bypassRequest,
  ]);
  assert.equal(bypass.ok, false);
  assert.equal(bypass.storage_key, null);
  assert.equal(
    (
      await one(
        'SELECT outcome FROM m46.extraction_access_event WHERE request_id=$1',
        [bypassRequest],
      )
    ).outcome,
    'DENIED',
  );

  const receipt = (
    await one('SELECT m46.inspect_extraction($1,$2,1,$3,$4) AS value', [
      staff,
      session,
      inquiry,
      run,
    ])
  ).value;
  assert.deepEqual(receipt, {
    runId: run,
    documentId: doc,
    state: 'REVOKED',
    candidateCount: 0,
    result: null,
  });
  assert.equal(
    (
      await one('SELECT m46.inspect_extraction($1,$2,1,$3,$4) AS value', [
        staff,
        session,
        randomUUID(),
        run,
      ])
    ).value,
    null,
  );
  assert.equal(
    (
      await one('SELECT m46.store_extraction($1,$2,$3,$4::jsonb) AS ok', [
        grant,
        randomBytes(32),
        randomUUID(),
        JSON.stringify({}),
      ])
    ).ok,
    false,
  );
  // Opposite half-commits both fail in actual PostgreSQL at transaction end.
  // No transaction ever commits a forged COMPLETE/result.
  await assert.rejects(
    owner.query(
      "UPDATE m46.processing_grant SET state='COMPLETE' WHERE id=$1",
      [grant],
    ),
    (err) => err?.code === '23514',
  );
  await assert.rejects(
    owner.query(
      "INSERT INTO m46.extraction_result(run_id,status,header,candidate_count,digest) VALUES($1,'CANDIDATES_ONLY','{}',2,$2)",
      [run, randomBytes(32)],
    ),
    (err) => err?.code === '23514',
  );
  await assert.rejects(
    owner.query('UPDATE m46.extraction_run SET request_id=$2 WHERE id=$1', [
      run,
      randomUUID(),
    ]),
  );
  await assert.rejects(
    owner.query('DELETE FROM m46.extraction_run WHERE id=$1', [run]),
  );
  assert.equal(
    (
      await one(
        'SELECT count(*)::int AS n FROM m46.extraction_result WHERE run_id=$1',
        [run],
      )
    ).n,
    0,
  );
  assert.equal(
    (
      await one(
        'SELECT count(*)::int AS n FROM m46.extraction_candidate WHERE run_id=$1',
        [run],
      )
    ).n,
    0,
  );
  assert.equal(
    (await one('SELECT state FROM m46.processing_grant WHERE id=$1', [grant]))
      .state,
    'REVOKED',
  );
  await assert.rejects(
    owner.query(
      "UPDATE m46.extraction_access_event SET outcome='OK' WHERE request_id=$1",
      [req],
    ),
  );
  await proveSpecificationWorkflowDenials(owner, {
    staff,
    session,
    inquiry,
    doc,
    run,
  });
  console.log(
    'PASS M4.6.2 PostgreSQL: separate ACL, scoped read of revoked attempt, no unqualified extraction, atomic result/FINISH rollback both directions, immutable history/audit.',
  );
}
