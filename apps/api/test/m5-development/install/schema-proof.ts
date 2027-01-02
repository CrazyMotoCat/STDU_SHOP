/** Independent native A01 schema proof on an explicitly owned, fresh baseline.
 * No connection construction, CLI, real records or production execution path.
 * Caller owns all three live clients and stops only its disposable cluster. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import {
  assertM5DevFixtureTarget,
  assertM5DevOwnerTarget,
  assertM5DevRuntimeTarget,
  installM5DevSchema,
  type M5DevInstanceReceipt,
} from './ownership.js';

const one = async (client: Client, sql: string, params: unknown[] = []) => {
  const result = await client.query(sql, params);
  assert.equal(result.rows.length, 1);
  return result.rows[0]!;
};
const noopDigest = 'a'.repeat(64);
async function tx(client: Client, fn: () => Promise<void>) {
  await client.query('BEGIN');
  try {
    await fn();
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  }
}
async function refused(client: Client, fn: () => Promise<void>) {
  await assert.rejects(tx(client, fn));
}
const runtimeAdapter = (c: Client) => ({
  async $queryRawUnsafe<T>(sql: string): Promise<T> {
    return (await c.query(sql)).rows as T;
  },
});

export async function runM5DevSchemaProof(
  owner: Client,
  runtime: Client,
  fixture: Client,
  receipt: M5DevInstanceReceipt,
) {
  // Before any A01 DDL, check actual target and prove wrong identity, role and
  // a legal unexpected schema formerly hidden by SQL wildcard are rejected.
  await assertM5DevOwnerTarget(owner, receipt);
  const oldRegistry = (
    await owner.query('SELECT code FROM public.permission ORDER BY code')
  ).rows;
  const oldGrants = (
    await one(owner, 'SELECT count(*)::int AS n FROM public.role_permission')
  ).n;
  assert.equal(
    (await one(owner, "SELECT to_regnamespace('m5dev') IS NULL AS absent"))
      .absent,
    true,
  );
  for (const bad of [
    { ...receipt, databaseOid: String(Number(receipt.databaseOid) + 1) },
    { ...receipt, systemIdentifier: receipt.systemIdentifier + '0' },
    { ...receipt, postmasterStartedAt: '2020-01-01T00:00:00.000000Z' },
    { ...receipt, port: receipt.port === 65535 ? 65534 : receipt.port + 1 },
  ])
    await assert.rejects(
      installM5DevSchema(owner, bad),
      /A01_OWNED_TARGET_UNVERIFIED/,
    );
  await assert.rejects(
    installM5DevSchema(runtime, receipt),
    /A01_OWNED_TARGET_UNVERIFIED/,
  );
  assert.equal(
    (await one(owner, "SELECT to_regnamespace('m5dev') IS NULL AS absent"))
      .absent,
    true,
  );
  await owner.query('CREATE SCHEMA pgx_a01_probe');
  try {
    await assert.rejects(
      installM5DevSchema(owner, receipt),
      /A01_OWNED_TARGET_UNVERIFIED/,
    );
  } finally {
    await owner.query('DROP SCHEMA pgx_a01_probe');
  } // this test's own empty schema only
  assert.deepEqual(
    (await owner.query('SELECT code FROM public.permission ORDER BY code'))
      .rows,
    oldRegistry,
  );
  const actor = randomUUID(),
    inquiry = randomUUID();
  await owner.query(
    "INSERT INTO public.staff_user(id,email,email_normalized,display_name,password_hash,state) VALUES($1,$2,$2,'A01 synthetic SQL actor','$argon2id$synthetic-schema-proof-not-login','ACTIVE')",
    [actor, `${actor}@example.invalid`],
  );
  await owner.query(
    "INSERT INTO public.inquiry(id,public_reference,kind,status,contact_snapshot,kind_details,upload_profile_code,assigned_manager_user_id) VALUES($1,$2,'EQUIPMENT','TRIAGE','{}','{}','MVP_SAFE',$3)",
    [inquiry, inquiry.replace(/-/g, ''), actor],
  );

  // Exact R1-002 role audit predecessor matrix, including previously allowed
  // supplier/inquiry extensions and unknown/private M5 names, addition/removal.
  const sourceCodes = [
    ...oldRegistry.map((x) => String(x.code)),
    'unknown.invalid',
    'pricing.costings.read',
    'pricing.costings.write',
    'pricing.procurement.select',
  ];
  const oldRoleAudit = async () =>
    (
      await owner.query(
        `SELECT code,public.audit_event_valid_r1_002('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',a) AS add_retained,
      public.audit_event_valid_r1_002('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',r) AS remove_retained,
      public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',a) AS add_wrapper,
      public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',r) AS remove_wrapper
     FROM (SELECT code,jsonb_build_object('roleId',$2::text,'addedPermissions',jsonb_build_array(code),'removedPermissions','[]'::jsonb,'affectedUserCount',0) AS a,
       jsonb_build_object('roleId',$2::text,'addedPermissions','[]'::jsonb,'removedPermissions',jsonb_build_array(code),'affectedUserCount',0) AS r
       FROM unnest($1::text[]) u(code)) p ORDER BY code`,
        [sourceCodes, actor],
      )
    ).rows;
  const baseline = await oldRoleAudit();
  const oldChecks = (
    await owner.query(
      "SELECT conname,pg_get_expr(conbin,conrelid) AS expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND contype='c' ORDER BY conname",
    )
  ).rows;
  async function oldAuditProbes() {
    const verdicts = [];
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
          "INSERT INTO public.audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,$4,$5,$6,$7,$8,$9::jsonb)",
          [
            randomUUID(),
            actor,
            action,
            entity,
            entity ? actor : null,
            outcome,
            reason,
            randomUUID(),
            JSON.stringify(changes),
          ],
        );
        accepted = true;
      } catch {
        /* rolled back regardless */
      } finally {
        await owner.query('ROLLBACK');
      }
      verdicts.push(accepted);
    }
    return verdicts;
  }
  const oldRows = await oldAuditProbes();
  assert.ok(oldRows.includes(true) && oldRows.includes(false));
  await installM5DevSchema(owner, receipt);
  assert.equal(
    (await one(owner, 'SELECT count(*)::int AS n FROM public.permission')).n,
    oldRegistry.length + 3,
  );
  assert.equal(
    (await one(owner, 'SELECT count(*)::int AS n FROM public.role_permission'))
      .n,
    oldGrants,
  );
  assert.deepEqual(await oldRoleAudit(), baseline);
  assert.deepEqual(await oldAuditProbes(), oldRows);
  const newChecks = (
    await owner.query(
      "SELECT conname,pg_get_expr(conbin,conrelid) AS expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND contype='c' ORDER BY conname",
    )
  ).rows;
  assert.equal(newChecks.length, oldChecks.length);
  for (const old of oldChecks) {
    const after = newChecks.find((x) => x.conname === old.conname);
    assert.ok(after);
    if (
      ['audit_event_entity_type_check', 'audit_event_registry_check'].includes(
        old.conname,
      )
    )
      assert.match(after.expr, /CASE/);
    else assert.equal(after.expr, old.expr);
  }
  await assertM5DevRuntimeTarget(runtimeAdapter(runtime), receipt);
  await assertM5DevFixtureTarget(fixture, receipt);
  await assert.rejects(
    assertM5DevRuntimeTarget(runtimeAdapter(runtime), {
      ...receipt,
      markerNonce: '0'.repeat(64),
    }),
    /A01_OWNED_TARGET_UNVERIFIED/,
  );
  await assert.rejects(
    assertM5DevRuntimeTarget(runtimeAdapter(fixture), receipt),
    /A01_OWNED_TARGET_UNVERIFIED/,
  );
  await assert.rejects(
    installM5DevSchema(owner, receipt),
    /A01_OWNED_TARGET_UNVERIFIED/,
  );

  const basis = randomUUID(),
    sellerProfile = randomUUID(),
    seller = randomUUID(),
    product = randomUUID(),
    productVersion = randomUUID();
  const occ = [
    { id: randomUUID(), ordinal: 1, quantity: '2' },
    { id: randomUUID(), ordinal: 2, quantity: '3' },
  ];
  const refs = {
    offer: randomUUID(),
    rev: randomUUID(),
    supplier: randomUUID(),
    supplierVersion: randomUUID(),
    match: randomUUID(),
    basisRev: randomUUID(),
    unit: randomUUID(),
    billing: randomUUID(),
    amountBasis: randomUUID(),
    fx: randomUUID(),
  };
  const stamps = await one(
    fixture,
    `SELECT m5dev.utc_text(clock_timestamp()-interval '1 hour') AS observed,m5dev.utc_text(clock_timestamp()-interval '30 minutes') AS recorded,m5dev.utc_text(clock_timestamp()+interval '1 hour') AS expiry`,
  );
  await tx(fixture, async () => {
    await fixture.query(
      'INSERT INTO m5dev.fixture_basis(id,inquiry_id,digest,is_current) VALUES($1,$2,$3,true)',
      [basis, inquiry, noopDigest],
    );
    await fixture.query(
      "INSERT INTO m5dev.fixture_seller_profile(id,seller_ref,currency,is_current) VALUES($1,$2,'DST',true)",
      [sellerProfile, seller],
    );
    for (const o of occ)
      await fixture.query(
        "INSERT INTO m5dev.fixture_occurrence(basis_id,occurrence_ref,ordinal,product_ref,product_version_ref,quantity,unit) VALUES($1,$2,$3,$4,$5,$6,'PCS')",
        [basis, o.id, o.ordinal, product, productVersion, o.quantity],
      );
    await fixture.query(
      `INSERT INTO m5dev.fixture_offer_revision(revision_ref,offer_ref,supplier_ref,supplier_version_ref,seller_profile_ref,product_ref,product_version_ref,effective_match_ref,monetary_basis_revision_ref,amount,currency,unit,source_observed_at,recorded_at,expires_at,cutoff_at,is_current,supplier_active,offer_active,match_current,unit_evidence_ref,billing_evidence_ref,amount_basis_evidence_ref,fx_evidence_ref)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'50','DST','PCS',$10,$11,$12,$12,true,true,true,true,$13,$14,$15,$16)`,
      [
        refs.rev,
        refs.offer,
        refs.supplier,
        refs.supplierVersion,
        sellerProfile,
        product,
        productVersion,
        refs.match,
        refs.basisRev,
        stamps.observed,
        stamps.recorded,
        stamps.expiry,
        refs.unit,
        refs.billing,
        refs.amountBasis,
        refs.fx,
      ],
    );
  });
  const root = randomUUID(),
    draft1 = randomUUID(),
    draft2 = randomUUID(),
    draft3 = randomUUID();
  async function stamp(): Promise<string> {
    return String(
      (await one(runtime, 'SELECT m5dev.utc_text(clock_timestamp()) AS at')).at,
    );
  }
  async function insertDraft(
    id: string,
    no: number,
    parent: string | null,
    at: string,
    profile = sellerProfile,
    entity = seller,
  ) {
    await runtime.query(
      "INSERT INTO m5dev.draft_version(id,costing_id,no,parent_draft_id,technical_basis_ref,technical_basis_digest,seller_profile_ref,seller_ref,currency,input_digest,created_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'DST',$9,$10,$11)",
      [
        id,
        root,
        no,
        parent,
        basis,
        noopDigest,
        profile,
        entity,
        noopDigest,
        actor,
        at,
      ],
    );
    for (const o of occ)
      await runtime.query(
        "INSERT INTO m5dev.occurrence(costing_id,draft_id,occurrence_ref,ordinal,product_ref,product_version_ref,quantity,unit) VALUES($1,$2,$3,$4,$5,$6,$7,'PCS')",
        [root, id, o.id, o.ordinal, product, productVersion, o.quantity],
      );
  }
  function snap(o: (typeof occ)[number]) {
    return {
      offerRef: refs.offer,
      offerRevisionRef: refs.rev,
      supplierRef: refs.supplier,
      supplierVersionRef: refs.supplierVersion,
      sellerFinancialProfileVersionRef: sellerProfile,
      productRef: product,
      productVersionRef: productVersion,
      effectiveMatchRef: refs.match,
      monetaryBasisRevisionRef: refs.basisRev,
      quotedAmount: '50',
      currency: 'DST',
      priceUnit: 'PCS',
      requestedUnit: 'PCS',
      requestedQuantity: o.quantity,
      sourceObservedAt: stamps.observed,
      recordedAt: stamps.recorded,
      expiresAt: stamps.expiry,
      cutoffAt: stamps.expiry,
      unitConfirmation: {
        kind: 'IDENTICAL',
        priceUnit: 'PCS',
        requestedUnit: 'PCS',
        evidenceRef: refs.unit,
      },
      billingConfirmation: { kind: 'AS_CONVERTED', evidenceRef: refs.billing },
      amountBasisConfirmation: {
        sourceBasis: 'EXPLICIT_NO_COMPONENT',
        operation: 'WHOLE_QUOTED',
        evidenceRef: refs.amountBasis,
      },
      fxConfirmation: {
        kind: 'IDENTICAL_CURRENCY',
        fromCurrency: 'DST',
        toCurrency: 'DST',
        evidenceRef: refs.fx,
      },
    };
  }
  async function receiptFor(
    draft: string,
    o: (typeof occ)[number],
    at: string,
    id = randomUUID(),
  ) {
    await runtime.query(
      'INSERT INTO m5dev.choice_receipt(id,costing_id,draft_id,occurrence_ref,offer_ref,offer_revision_ref,source_snapshot,selected_by,selected_at,reason) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)',
      [
        id,
        root,
        draft,
        o.id,
        refs.offer,
        refs.rev,
        JSON.stringify(snap(o)),
        actor,
        at,
        'Synthetic selection',
      ],
    );
    return id;
  }
  async function bind(
    draft: string,
    o: (typeof occ)[number],
    mode: string,
    at: string,
    r: string | null = null,
    parent: string | null = null,
    reason = 'NOT_SELECTED',
  ) {
    const id = randomUUID();
    await runtime.query(
      'INSERT INTO m5dev.choice_binding(id,costing_id,draft_id,occurrence_ref,mode,receipt_id,parent_binding_id,decided_by,decided_at,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [id, root, draft, o.id, mode, r, parent, actor, at, reason],
    );
    return id;
  }
  async function command(
    draft: string,
    no: number,
    at: string,
    key = randomUUID(),
  ) {
    await runtime.query(
      'INSERT INTO m5dev.command_receipt(actor_id,action,scope_id,key,request_digest,result_id,result_version,result_draft_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [
        actor,
        no === 1 ? 'CREATE' : 'SUCCESSOR',
        no === 1 ? inquiry : root,
        key,
        noopDigest,
        root,
        no,
        draft,
        at,
      ],
    );
  }
  async function audit(
    draft: string,
    no: number,
    fresh: number,
    rebind: number,
    unknown: number,
  ) {
    await runtime.query(
      "INSERT INTO public.audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,'STAFF',$2,$3,'Costing',$4,'SUCCESS',$5,$6,$7::jsonb)",
      [
        randomUUID(),
        actor,
        no === 1 ? 'm5.costing.created' : 'm5.costing.draft.saved',
        root,
        no === 1 ? 'COSTING_CREATED' : 'DRAFT_SAVED',
        randomUUID(),
        JSON.stringify({
          inquiryId: inquiry,
          draftVersionId: draft,
          version: no,
          occurrenceCount: 2,
          newChoiceCount: fresh,
          rebindCount: rebind,
          unknownCount: unknown,
        }),
      ],
    );
  }
  const initialAt = await stamp();
  await tx(runtime, async () => {
    await runtime.query(
      'INSERT INTO m5dev.costing_root(id,inquiry_id,version,current_draft_id,created_by,created_at) VALUES($1,$2,1,$3,$4,$5)',
      [root, inquiry, draft1, actor, initialAt],
    );
    await insertDraft(draft1, 1, null, initialAt);
    for (const o of occ) await bind(draft1, o, 'UNKNOWN', initialAt);
    await command(draft1, 1, initialAt);
    await audit(draft1, 1, 0, 0, 2);
  });
  const nextAt = await stamp();
  let firstReceipt = '',
    firstBinding = '';
  await tx(runtime, async () => {
    await insertDraft(draft2, 2, draft1, nextAt);
    firstReceipt = await receiptFor(draft2, occ[0]!, nextAt);
    firstBinding = await bind(
      draft2,
      occ[0]!,
      'NEW_CHOICE',
      nextAt,
      firstReceipt,
      null,
      'Synthetic selection',
    );
    await bind(draft2, occ[1]!, 'UNKNOWN', nextAt);
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=2,current_draft_id=$2 WHERE id=$1 AND version=1',
      [root, draft2],
    );
    await command(draft2, 2, nextAt);
    await audit(draft2, 2, 1, 0, 1);
  });
  const finalAt = await stamp();
  let secondReceipt = '',
    thirdFirstBinding = '',
    thirdSecondBinding = '';
  await tx(runtime, async () => {
    await insertDraft(draft3, 3, draft2, finalAt);
    secondReceipt = await receiptFor(draft3, occ[1]!, finalAt);
    thirdFirstBinding = await bind(
      draft3,
      occ[0]!,
      'REBIND',
      finalAt,
      firstReceipt,
      firstBinding,
      'Explicit retention',
    );
    thirdSecondBinding = await bind(
      draft3,
      occ[1]!,
      'NEW_CHOICE',
      finalAt,
      secondReceipt,
      null,
      'Synthetic selection',
    );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=3,current_draft_id=$2 WHERE id=$1 AND version=2',
      [root, draft3],
    );
    await command(draft3, 3, finalAt);
    await audit(draft3, 3, 1, 1, 0);
  });
  const state = async () =>
    one(
      owner,
      `SELECT (SELECT version FROM m5dev.costing_root WHERE id=$1) AS version,
    (SELECT count(*)::int FROM m5dev.draft_version) AS drafts,(SELECT count(*)::int FROM m5dev.choice_receipt) AS receipts,
    (SELECT count(*)::int FROM m5dev.choice_binding) AS bindings,(SELECT count(*)::int FROM m5dev.command_receipt) AS commands,
    (SELECT count(*)::int FROM public.audit_event WHERE action IN ('m5.costing.created','m5.costing.draft.saved') AND outcome='SUCCESS') AS successes`,
      [root],
    );
  const stable = await state();
  assert.deepEqual(stable, {
    version: 3,
    drafts: 3,
    receipts: 2,
    bindings: 6,
    commands: 3,
    successes: 3,
  });
  const retained = await one(
    owner,
    'SELECT source_snapshot,selected_by::text, m5dev.utc_text(selected_at) AS at FROM m5dev.choice_receipt WHERE id=$1',
    [firstReceipt],
  );
  assert.deepEqual(retained.source_snapshot, snap(occ[0]!));
  assert.equal(retained.at, nextAt);
  // Direct SQL cannot append to finalized UNKNOWN or suppress/duplicate audits.
  await refused(runtime, async () => {
    await receiptFor(draft1, occ[0]!, initialAt);
  });
  await refused(runtime, async () => {
    await receiptFor(draft2, occ[1]!, nextAt);
  });
  await refused(runtime, async () => {
    await command(draft3, 3, finalAt);
  });
  await refused(runtime, async () => {
    await audit(draft3, 3, 1, 1, 0);
  });
  await refused(runtime, async () => {
    await audit(randomUUID(), 4, 0, 2, 0);
  });
  async function missingAudit(incorrect: boolean) {
    const d = randomUUID(),
      at = await stamp();
    await insertDraft(d, 4, draft3, at);
    await bind(
      d,
      occ[0]!,
      'REBIND',
      at,
      firstReceipt,
      thirdFirstBinding,
      'Retain first',
    );
    await bind(
      d,
      occ[1]!,
      'REBIND',
      at,
      secondReceipt,
      thirdSecondBinding,
      'Retain second',
    );
    await runtime.query(
      'UPDATE m5dev.costing_root SET version=4,current_draft_id=$2 WHERE id=$1 AND version=3',
      [root, d],
    );
    await command(d, 4, at);
    if (incorrect) await audit(d, 4, 1, 1, 0);
  }
  await refused(runtime, () => missingAudit(false));
  await refused(runtime, () => missingAudit(true));
  const otherProfile = randomUUID(),
    otherSeller = randomUUID();
  await fixture.query(
    "INSERT INTO m5dev.fixture_seller_profile(id,seller_ref,currency,is_current) VALUES($1,$2,'DST',true)",
    [otherProfile, otherSeller],
  );
  const otherAt = await stamp();
  await refused(runtime, () =>
    insertDraft(randomUUID(), 4, draft3, otherAt, otherProfile, otherSeller),
  );
  await refused(fixture, async () => {
    await fixture.query(
      "INSERT INTO m5dev.fixture_occurrence(basis_id,occurrence_ref,ordinal,product_ref,product_version_ref,quantity,unit) VALUES($1,$2,3,$3,$4,'1','PCS')",
      [basis, randomUUID(), product, productVersion],
    );
  });
  await refused(fixture, async () => {
    await fixture.query(
      'INSERT INTO m5dev.fixture_basis(id,inquiry_id,digest,is_current) VALUES($1,$2,$3,true)',
      [randomUUID(), inquiry, noopDigest],
    );
  });
  await refused(fixture, async () => {
    await fixture.query(
      "UPDATE m5dev.fixture_offer_revision SET expires_at=expires_at+interval '1 hour',cutoff_at=cutoff_at+interval '1 hour' WHERE revision_ref=$1",
      [refs.rev],
    );
  });
  await refused(runtime, async () => {
    await runtime.query('UPDATE m5dev.fixture_basis SET id=id WHERE id=$1', [
      basis,
    ]);
  });
  await refused(runtime, async () => {
    await runtime.query(
      'UPDATE m5dev.choice_receipt SET reason=reason WHERE id=$1',
      [firstReceipt],
    );
  });
  await refused(runtime, async () => {
    await runtime.query('DELETE FROM m5dev.choice_binding WHERE id=$1', [
      thirdFirstBinding,
    ]);
  });
  await refused(runtime, async () => {
    await runtime.query('TRUNCATE m5dev.draft_version');
  });
  await refused(runtime, async () => {
    await runtime.query('UPDATE m5dev.costing_root SET version=5 WHERE id=$1', [
      root,
    ]);
  });
  await refused(runtime, async () => {
    await runtime.query(
      'UPDATE m5dev.instance_marker SET marker_digest=marker_digest',
    );
  });
  await tx(runtime, async () => {
    await runtime.query(
      'SELECT revision_ref FROM m5dev.fixture_offer_revision WHERE revision_ref=$1 FOR SHARE',
      [refs.rev],
    );
  });
  const reasonRows = (
    await runtime.query(
      'SELECT v,m5dev.reason_text(v) AS valid FROM unnest($1::text[]) AS v',
      [
        [
          'yes',
          'я'.repeat(160),
          'x'.repeat(161),
          ' padded',
          'tail ',
          '\u00adbad',
          'x\u200dy',
          '\u00a0start',
          'end\u202f',
        ],
      ],
    )
  ).rows;
  assert.deepEqual(
    reasonRows.map((x) => x.valid),
    [true, true, false, false, false, false, false, false, false],
  );
  assert.deepEqual(await state(), stable);
  assert.deepEqual(
    await one(
      owner,
      'SELECT source_snapshot,selected_by::text,m5dev.utc_text(selected_at) AS at FROM m5dev.choice_receipt WHERE id=$1',
      [firstReceipt],
    ),
    retained,
  );

  return {
    predecessorRolePermissionCodes: sourceCodes.length,
    predecessorPermissionProbeValues: sourceCodes.length * 4,
    predecessorAuditRowCases: oldRows.length,
    predecessorChecks: oldChecks.length,
    nativeDrafts: stable.drafts,
    nativeReceipts: stable.receipts,
    nativeBindings: stable.bindings,
    exactSuccessAudit: stable.successes,
    wrongTargetAndNoDdl: true,
    immutableAndRollback: true,
  };
}
