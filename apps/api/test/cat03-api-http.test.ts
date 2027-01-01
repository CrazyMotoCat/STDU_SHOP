import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { PrivateFileStorage } from '../src/storage/private-file-storage.js';
import { CatalogDocumentStorage } from '../src/catalog-document/storage.js';
import { CatalogDocumentReads } from '../src/catalog-document/read.service.js';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { Redis } from 'ioredis';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApiApp } from '../src/app.factory.js';
import { IdentityCrypto } from '../src/identity/crypto.js';
const lab = process.env.CAT03_LAB_ID;
const enabled = process.env.CAT03_HTTP_TEST === '1';
const admitted = process.env.CAT03_HTTP_ADMITTED_TEST === '1';
const closedCurrent = process.env.CAT03_HTTP_CLOSED_CURRENT_TEST === '1';
const realScanner = process.env.CAT03_REAL_SCANNER_TEST === '1';
const origin = 'http://127.0.0.1:3000';
const password = 'CAT03 synthetic fixture ' + randomBytes(12).toString('hex');
const permissions = [
  'catalog.products.read',
  'catalog.references.read',
  'catalog.products.write',
  'catalog.products.submit',
  'catalog.products.publish',
  'catalog.categories.write',
  'catalog.brands.write',
  'catalog.products.documents.v2.read',
  'catalog.products.documents.v2.write',
  'catalog.products.documents.v2.approve',
  'catalog.products.documents.v2.revoke',
  'audit.read',
];
type Json = {
  data: Record<string, unknown> | unknown[];
  meta?: Record<string, unknown>;
  code?: string;
};
type Result = { status: number; body: Json; headers: Headers };
let base = '',
  owner: Client,
  app: Awaited<ReturnType<typeof createApiApp>> | undefined;
function checkSafe(url: string, role: string) {
  const u = new URL(url);
  expect(u.hostname).toBe('127.0.0.1');
  expect(u.username).toBe(role);
  expect(u.pathname).toBe('/stdu_cat03_test_' + lab);
  expect(Number(u.port)).toBeGreaterThan(1024);
  expect(u.port).not.toBe('5432');
  return u;
}
class Agent {
  cookies = new Map<string, string>();
  async request(
    method: string,
    path: string,
    body?: BodyInit,
    headers: Record<string, string> = {},
  ) {
    const h = new Headers({ Origin: origin, ...headers });
    if (this.cookies.size)
      h.set(
        'Cookie',
        [...this.cookies].map(([k, v]) => k + '=' + v).join('; '),
      );
    const result = await fetch(base + path, { method, headers: h, body });
    for (const raw of result.headers.getSetCookie()) {
      const pair = raw.split(';')[0]!;
      const i = pair.indexOf('=');
      if (i > 0) {
        const value = pair.slice(i + 1);
        if (value) this.cookies.set(pair.slice(0, i), value);
        else this.cookies.delete(pair.slice(0, i));
      }
    }
    return result;
  }
  async json(
    method: string,
    path: string,
    body?: unknown,
    csrf = false,
  ): Promise<Result> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrf) headers['X-CSRF-Token'] = await this.csrf();
    const r = await this.request(
      method,
      path,
      body === undefined ? undefined : JSON.stringify(body),
      headers,
    );
    const raw = await r.text();
    return {
      status: r.status,
      body: raw ? JSON.parse(raw) : {},
      headers: r.headers,
    };
  }
  async csrf() {
    const r = await this.json('GET', '/v1/staff/auth/csrf');
    expect(r.status).toBe(200);
    return (r.body.data as Record<string, string>).token!;
  }
  async login(email: string) {
    return this.json('POST', '/v1/staff/auth/login', { email, password }, true);
  }
}
const value = (r: Result) => r.body.data as Record<string, unknown>;
async function actor(codes: string[]) {
  const id = randomUUID(),
    role = randomUUID(),
    email = id + '@example.invalid',
    hash = await new IdentityCrypto().hashPassword(password, email);
  await owner.query('BEGIN');
  try {
    await owner.query(
      "INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,state) VALUES($1,$2,$2,'Synthetic CAT03',$3,'ACTIVE')",
      [id, email, hash],
    );
    await owner.query(
      "INSERT INTO role(id,code,name,state) VALUES($1,$2,'Synthetic CAT03','ACTIVE')",
      [role, 'cat03-' + role.slice(0, 8)],
    );
    const result = await owner.query(
      'INSERT INTO role_permission(role_id,permission_id) SELECT $1,id FROM permission WHERE code=ANY($2::text[])',
      [role, codes],
    );
    expect(result.rowCount).toBe(codes.length);
    await owner.query(
      'INSERT INTO user_role(staff_user_id,role_id) VALUES($1,$2)',
      [id, role],
    );
    await owner.query('COMMIT');
  } catch (e) {
    await owner.query('ROLLBACK');
    throw e;
  }
  const a = new Agent();
  expect((await a.login(email)).status).toBe(200);
  return { a, id };
}
// This fixture is intentionally not an eligibility claim. It is an exact
// synthetic transport object; the real scanner gate stays closed in this suite.
const bytes = Buffer.from(
  '%PDF-1.4\n% synthetic CAT-03 transport, not a clean verdict\n%%EOF\n',
);
function parts(source = 'TEST.1', pdf = bytes) {
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }),
    'synthetic.pdf',
  );
  form.append('sourceKind', 'OWNED');
  form.append('sourceRef', source);
  form.append('publicationRightsRef', 'TEST.RIGHTS');
  return form;
}
async function upload(
  a: Agent,
  path: string,
  key: string,
  source = 'TEST.1',
  pdf = bytes,
) {
  const rsp = await a.request('POST', path, parts(source, pdf), {
    'Idempotency-Key': key,
    'X-CSRF-Token': await a.csrf(),
  });
  return {
    status: rsp.status,
    body: (await rsp.json()) as Json,
    headers: rsp.headers,
  };
}
async function assertClosedCurrentPolicy() {
  expect(
    (
      await owner.query(
        'SELECT profile_version,active,ready_until,signature_set_fingerprint,signature_db_date FROM catalog_document_policy_readiness',
      )
    ).rows,
  ).toEqual([
    {
      profile_version: 'PDF-PASSIVE-1',
      active: false,
      ready_until: null,
      signature_set_fingerprint: null,
      signature_db_date: null,
    },
  ]);
  expect(
    (
      await owner.query(
        "SELECT rolcanlogin FROM pg_roles WHERE rolname='stdu_catalog_document_scanner'",
      )
    ).rows,
  ).toEqual([{ rolcanlogin: false }]);
}
function boundaries(r: { headers: Headers }) {
  expect(r.headers.get('Cache-Control')).toBe('no-store');
  expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(r.headers.get('X-Request-Id')).toMatch(/^[a-f0-9-]{36}$/);
}
describe.skipIf(!enabled)(
  'CAT-03 real mounted Nest and PostgreSQL quarantine invariants',
  () => {
    let full: Agent,
      reader: Agent,
      fullId: string,
      product: string,
      productSlug: string;
    beforeAll(async () => {
      expect(lab).toMatch(/^[a-f0-9]{16}$/);
      expect(!realScanner || admitted).toBe(true);
      expect(!(closedCurrent && admitted)).toBe(true);
      const own = checkSafe(process.env.MIGRATION_DATABASE_URL!, 'lab_owner'),
        staff = checkSafe(process.env.STAFF_DATABASE_URL!, 'stdu_runtime');
      expect(own.port).toBe(staff.port);
      expect(process.env.DATABASE_URL).toBe(process.env.STAFF_DATABASE_URL);
      const redisUrl = new URL(process.env.REDIS_URL!);
      expect(redisUrl.hostname).toBe('127.0.0.1');
      expect(redisUrl.port).not.toBe('6379');
      const redis = new Redis(process.env.REDIS_URL!);
      try {
        expect(await redis.get('cat03-test:run-id')).toBe(lab);
      } finally {
        redis.disconnect();
      }
      expect(process.env.FILE_STORAGE_ROOT).toBe(
        join(process.env.CAT03_LAB_RUN_DIR!, 'files'),
      );
      if (closedCurrent) {
        const runDir = process.env.CAT03_LAB_RUN_DIR!;
        expect(runDir.endsWith('/cat03-' + lab)).toBe(true);
        expect(await realpath(runDir)).toBe(runDir);
        const files = process.env.FILE_STORAGE_ROOT!;
        expect(await realpath(files)).toBe(files);
        expect((await lstat(files)).isDirectory()).toBe(true);
        expect(await readdir(files)).toEqual([]);
        for (const flag of [
          'INQUIRY_PUBLIC_ENABLED',
          'SUPPLIER_INGESTION_WORKER_ENABLED',
          'SUPPLIER_INGESTION_CREATE_ENABLED',
          'SUPPLIER_INGESTION_CLEAR_ENABLED',
          'SUPPLIER_INGESTION_RECONCILE_CREATE_ENABLED',
          'SUPPLIER_INGESTION_RECONCILE_UPDATE_ENABLED',
          'SEC_API_02_SYNTHETIC_SCAN_ENABLED',
        ])
          expect(process.env[flag]).toBe('false');
      }
      owner = new Client({ connectionString: own.toString() });
      await owner.connect();
      const guard = await owner.query(
        "SELECT id,current_database() db,current_user actor,current_setting('TimeZone') zone FROM cat03_test_guard.lab_identity",
      );
      expect(guard.rows).toEqual([
        {
          id: lab,
          db: 'stdu_cat03_test_' + lab,
          actor: 'lab_owner',
          zone: process.env.CAT03_LAB_ZONE,
        },
      ]);
      if (closedCurrent) {
        expect(
          (
            await owner.query(
              "SELECT session_user::text AS actor,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname='cat03_test_guard') AS marker_owner",
            )
          ).rows,
        ).toEqual([
          {
            actor: 'lab_owner',
            address: '127.0.0.1',
            port: Number(own.port),
            marker_owner: 'lab_owner',
          },
        ]);
        expect(
          (
            await owner.query(
              "SELECT (SELECT count(*)::int FROM file_object WHERE purpose='CATALOG_DOCUMENT') AS objects,(SELECT count(*)::int FROM catalog_document_asset) AS assets,(SELECT count(*)::int FROM catalog_document_upload_command) AS commands,(SELECT count(*)::int FROM catalog_document_scan_job) AS jobs,(SELECT count(*)::int FROM catalog_document_eligibility) AS eligible,(SELECT count(*)::int FROM catalog_document_publication_attestation) AS attestations,(SELECT count(*)::int FROM catalog_revision_document) AS links,(SELECT count(*)::int FROM audit_event WHERE action=ANY(cat03_actions())) AS events",
            )
          ).rows,
        ).toEqual([
          {
            objects: 0,
            assets: 0,
            commands: 0,
            jobs: 0,
            eligible: 0,
            attestations: 0,
            links: 0,
            events: 0,
          },
        ]);
      }
      const floor = await owner.query(
        "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='public.file_object'::regclass AND conname='file_object_cat03_floor_check'",
      );
      if (!admitted && !closedCurrent) {
        // Historical Stage B remains a separate, unchanged compatibility profile.
        expect(floor.rows).toHaveLength(1);
        expect(floor.rows[0].definition).toContain("purpose = 'LEGACY'::text");
        expect(
          (
            await owner.query(
              "SELECT active FROM catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1'",
            )
          ).rows,
        ).toEqual([{ active: false }]);
      } else {
        // Both Stage C profiles require the exact actual migration ledger and
        // replacement gate. The suite never activates or relaxes either gate.
        // Admitted mode still requires its separately approved synthetic lab.
        expect(floor.rows).toHaveLength(0);
        const names = [
          '20261227160000_cat03_compat_floor',
          '20261227161000_cat03_document_domain',
          '20261227162000_cat03_runtime_gate',
        ];
        const checks = await Promise.all(
          names.map(async (migration_name) => ({
            migration_name,
            checksum: createHash('sha256')
              .update(
                await readFile(
                  new URL(
                    '../prisma/migrations/' + migration_name + '/migration.sql',
                    import.meta.url,
                  ),
                ),
              )
              .digest('hex'),
          })),
        );
        expect(checks[2]!.checksum).toBe(
          '1997087f5423901978d7e7723228cda0987f46f32f26d568f36bfbd9d6c2938f',
        );
        const ledger = await owner.query(
          'SELECT migration_name,checksum FROM _prisma_migrations WHERE migration_name=ANY($1::text[]) AND finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
          [names],
        );
        expect(ledger.rows).toEqual(checks);
        const trigger = await owner.query(
          "SELECT tgenabled FROM pg_trigger WHERE tgrelid='public.file_object'::regclass AND tgname='cat03_typed_runtime_gate' AND NOT tgisinternal",
        );
        expect(trigger.rows).toEqual([{ tgenabled: 'O' }]);
        expect(
          (
            await owner.query(
              "SELECT active FROM catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1'",
            )
          ).rows,
        ).toEqual([{ active: admitted }]);
        if (closedCurrent) {
          await assertClosedCurrentPolicy();
          expect(
            (
              await owner.query(
                "SELECT has_schema_privilege('stdu_runtime','cat03_test_guard','USAGE') AS allowed",
              )
            ).rows,
          ).toEqual([{ allowed: false }]);
        }
      }
      app = await createApiApp();
      await app.listen(0, '127.0.0.1');
      base =
        'http://127.0.0.1:' +
        (app.getHttpServer().address() as AddressInfo).port;
      const u = await actor(permissions);
      full = u.a;
      fullId = u.id;
      reader = (
        await actor([
          'catalog.products.read',
          'catalog.products.documents.v2.read',
        ])
      ).a;
      const category = await full.json(
        'POST',
        '/v1/staff/catalog/categories',
        { slug: 'cat03-' + lab, name: 'Synthetic CAT-03 category' },
        true,
      );
      expect(category.status).toBe(201);
      productSlug = 'doc-' + lab;
      const created = await full.json(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: productSlug,
          categoryId: value(category).id,
          displayName: 'Synthetic transport product',
          manufacturerName: 'CAT03 fixture',
          originalPartNumber: 'TEST-' + lab,
        },
        true,
      );
      expect(created.status).toBe(201);
      product = value(created).id as string;
    }, 60000);
    afterAll(async () => {
      await app?.close();
      await owner?.end();
    }, 30000);
    it.skipIf(admitted)(
      closedCurrent
        ? 'Stage C current remains closed: upload creates no typed asset or audit SUCCESS, closed HEAD and strict JSON'
        : 'Stage B remains closed: upload creates no typed asset or audit SUCCESS, closed HEAD and strict JSON',
      async () => {
        const path =
          '/v2/staff/catalog/products/' + product + '/document-files';
        const before = await owner.query(
          'SELECT count(*)::int count FROM catalog_document_asset WHERE product_id=$1',
          [product],
        );
        expect((await new Agent().json('GET', path)).status).toBe(401);
        expect((await upload(reader, path, 'reader-denied-0001')).status).toBe(
          403,
        );
        const noCsrf = await full.request('POST', path, parts(), {
          'Idempotency-Key': 'no-csrf-test-0001',
        });
        expect(noCsrf.status).toBe(403);
        const attempted = await upload(full, path, 'closed-floor-test-0001');
        expect(attempted.status).toBe(503);
        boundaries(attempted);
        expect(
          (
            await owner.query(
              'SELECT count(*)::int count FROM catalog_document_asset WHERE product_id=$1',
              [product],
            )
          ).rows,
        ).toEqual(before.rows);
        expect(
          (
            await owner.query(
              "SELECT count(*)::int count FROM audit_event WHERE action='catalog.document.uploaded' AND outcome='SUCCESS'",
            )
          ).rows[0].count,
        ).toBe(0);
        expect(
          (
            await owner.query(
              'SELECT count(*)::int count FROM catalog_document_upload_command WHERE product_id=$1',
              [product],
            )
          ).rows[0].count,
        ).toBe(0);
        expect(
          (
            await owner.query(
              "SELECT count(*)::int count FROM file_object WHERE purpose='CATALOG_DOCUMENT'",
            )
          ).rows[0].count,
        ).toBe(0);
        const ns = join(
          process.env.FILE_STORAGE_ROOT!,
          'catalog-document-quarantine',
        );
        expect(
          await readdir(ns).catch((e: NodeJS.ErrnoException) =>
            e.code === 'ENOENT' ? [] : Promise.reject(e),
          ),
        ).toEqual([]);
        const asset = randomUUID(),
          head = await new Agent().request(
            'HEAD',
            path + '/' + asset + '/content',
          );
        expect(head.status).toBe(405);
        expect((await head.arrayBuffer()).byteLength).toBe(0);
        expect(
          (await reader.json('GET', path + '?limit=1&limit=2')).status,
        ).toBe(400);
        const huge = await full.request(
          'PUT',
          '/v2/staff/catalog/products/' + product + '/draft-documents',
          '{}' + ' '.repeat(131072),
          {
            'Content-Type': 'application/json',
            'X-CSRF-Token': await full.csrf(),
          },
        );
        expect(huge.status).toBe(400);
        boundaries(huge);
        const legacy = '/v1/staff/catalog/products/' + product;
        const draft = await full.json('GET', legacy);
        expect(draft.status).toBe(200);
        const submit = await full.json(
          'POST',
          legacy + '/submit',
          { expectedVersion: value(draft).version },
          true,
        );
        expect(submit.status, JSON.stringify(submit.body)).toBe(200);
        const pending = await full.json('GET', legacy);
        expect(pending.status).toBe(200);
        const publish = await full.json(
          'POST',
          legacy + '/review',
          {
            expectedVersion: value(pending).version,
            revisionId: value(pending).pendingRevisionId,
            decision: 'PUBLISH',
          },
          true,
        );
        expect(publish.status, JSON.stringify(publish.body)).toBe(200);
        const pub = '/v2/public/catalog/products/' + productSlug + '/documents';
        const list = await new Agent().json('GET', pub);
        expect(list.status, JSON.stringify(list.body)).toBe(200);
        expect(list.body.data).toEqual([]);
        boundaries(list);
        const deniedHead = await new Agent().request(
          'HEAD',
          pub + '/' + randomUUID() + '/content',
          undefined,
          { Range: 'bytes=0-4', 'If-None-Match': '*' },
        );
        expect(deniedHead.status).toBe(404);
        expect((await deniedHead.arrayBuffer()).byteLength).toBe(0);
        boundaries(deniedHead);
        if (closedCurrent) {
          expect(
            (
              await owner.query(
                'SELECT (SELECT count(*)::int FROM catalog_document_scan_job) AS jobs, (SELECT count(*)::int FROM catalog_document_eligibility) AS eligible, (SELECT count(*)::int FROM catalog_document_publication_attestation) AS attestations, (SELECT count(*)::int FROM catalog_revision_document) AS links',
              )
            ).rows,
          ).toEqual([{ jobs: 0, eligible: 0, attestations: 0, links: 0 }]);
          await assertClosedCurrentPolicy();
        }
      },
      60000,
    );
    it.skipIf(!admitted || realScanner)(
      'exact upload and replay, no fabricated eligibility or cross-product bytes, role and HEAD boundary',
      async () => {
        const path =
          '/v2/staff/catalog/products/' + product + '/document-files';
        const empty = await full.json('GET', path);
        expect(empty.status).toBe(200);
        expect(empty.body.data).toEqual([]);
        boundaries(empty);
        expect((await new Agent().json('GET', path)).status).toBe(401);
        expect((await upload(reader, path, 'reader-denied-0001')).status).toBe(
          403,
        );
        const uploaded = await upload(full, path, 'synthetic-test-0001');
        expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(202);
        boundaries(uploaded);
        const tooLarge = await full.request(
          'PUT',
          '/v2/staff/catalog/products/' + product + '/draft-documents',
          '{}' + ' '.repeat(131072),
          {
            'Content-Type': 'application/json',
            'X-CSRF-Token': await full.csrf(),
          },
        );
        expect(tooLarge.status).toBe(400);
        boundaries(tooLarge);
        const invalidQuery = await full.json('GET', path + '?limit=1&limit=2');
        expect(invalidQuery.status).toBe(400);
        const asset = value(uploaded).assetId as string;
        expect(value(uploaded)).toEqual({
          assetId: asset,
          status: 'QUARANTINED',
        });
        const replay = await upload(full, path, 'synthetic-test-0001');
        expect(replay.status).toBe(202);
        expect(replay.body.data).toEqual(uploaded.body.data);
        const changed = await upload(
          full,
          path,
          'synthetic-test-0001',
          'TEST.2',
        );
        expect(changed.status, JSON.stringify(changed.body)).toBe(409);
        expect(changed.body.code).toBe('IDEMPOTENCY_CONFLICT');
        const rows = await owner.query(
          "SELECT o.purpose,v.safety_state,encode(v.sha256,'hex') hash,j.status FROM catalog_document_asset a JOIN file_object o ON o.id=a.file_object_id JOIN file_version v ON v.id=a.file_version_id JOIN catalog_document_scan_job j ON j.asset_id=a.id WHERE a.product_id=$1",
          [product],
        );
        expect(rows.rowCount).toBe(1);
        expect(rows.rows[0]).toMatchObject({
          purpose: 'CATALOG_DOCUMENT',
          safety_state: 'UNCHECKED',
          status: 'PENDING',
        });
        const list = await reader.json('GET', path + '?limit=1');
        expect(list.status).toBe(200);
        expect(list.body.data).toHaveLength(1);
        expect((list.body.data as Record<string, unknown>[])[0]).toMatchObject({
          assetId: asset,
          status: 'QUARANTINED',
        });
        const staffPath = path + '/' + asset + '/content';
        const read = await reader.request('GET', staffPath);
        expect(read.status).toBe(404);
        boundaries(read);
        expect(read.headers.get('Content-Type')).not.toBe('application/pdf');
        const head = await new Agent().request('HEAD', staffPath);
        expect(head.status).toBe(405);
        expect((await head.arrayBuffer()).byteLength).toBe(0);
        expect(
          (
            await full.json(
              'GET',
              '/v2/staff/catalog/products/' +
                randomUUID() +
                '/document-files/' +
                asset +
                '/content',
            )
          ).status,
        ).toBe(404);
        expect(
          (
            await new Agent().json(
              'GET',
              '/v2/public/catalog/products/' + productSlug + '/documents',
            )
          ).status,
        ).toBe(404);
        const hist = await full.json(
          'GET',
          '/v2/staff/catalog/products/' + product + '/document-audit',
        );
        expect(hist.status).toBe(200);
        expect(
          (hist.body.data as Record<string, unknown>[]).filter(
            (e) =>
              e.action === 'catalog.document.uploaded' &&
              e.outcome === 'SUCCESS',
          ),
        ).toHaveLength(1);
        expect(JSON.stringify(hist.body)).not.toContain('TEST.RIGHTS');
        expect(
          (
            await reader.json(
              'GET',
              '/v2/staff/catalog/products/' + product + '/document-audit',
            )
          ).status,
        ).toBe(403);
        const revoked = await full.json(
          'POST',
          path + '/' + asset + '/revoke',
          { reason: 'Synthetic withdrawal' },
          true,
        );
        expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
        const again = await full.json(
          'POST',
          path + '/' + asset + '/revoke',
          { reason: 'Synthetic withdrawal' },
          true,
        );
        expect(again.status).toBe(200);
        expect(again.body.data).toEqual(revoked.body.data);
        expect(
          (
            await full.json(
              'POST',
              path + '/' + asset + '/revoke',
              { reason: 'Different synthetic withdrawal' },
              true,
            )
          ).status,
        ).toBe(409);
        expect(
          (
            await owner.query(
              'SELECT status FROM catalog_document_scan_job WHERE asset_id=$1',
              [asset],
            )
          ).rows[0].status,
        ).toBe('STOPPED');
        expect(
          (
            await owner.query(
              "SELECT count(*)::int count FROM audit_event WHERE entity_id=$1 AND action='catalog.document.revoked' AND outcome='SUCCESS'",
              [asset],
            )
          ).rows[0].count,
        ).toBe(1);
        expect((await reader.request('GET', staffPath)).status).toBe(404);
      },
      60000,
    );
    it.skipIf(!admitted || realScanner)(
      'success audit outage rolls back owned staged bytes and all admission rows',
      async () => {
        const path =
          '/v2/staff/catalog/products/' + product + '/document-files';
        const ns = join(
            process.env.FILE_STORAGE_ROOT!,
            'catalog-document-quarantine',
          ),
          before = (await readdir(ns)).sort();
        const count = async () =>
          Number(
            (
              await owner.query(
                'SELECT count(*) count FROM catalog_document_asset WHERE product_id=$1',
                [product],
              )
            ).rows[0].count,
          );
        const n = await count();
        await owner.query(`CREATE FUNCTION cat03_test_guard.fail_upload_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
   IF NEW.action='catalog.document.uploaded' AND NEW.outcome='SUCCESS' THEN RAISE EXCEPTION 'SYNTHETIC_AUDIT_OUTAGE'; END IF; RETURN NEW; END $$;
   CREATE TRIGGER cat03_test_upload_audit BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION cat03_test_guard.fail_upload_audit()`);
        try {
          const failed = await upload(
            full,
            path,
            'synthetic-test-audit-failure',
          );
          expect(failed.status).toBe(503);
          expect(failed.body.code).toBe('AUDIT_UNAVAILABLE');
          expect(await count()).toBe(n);
          expect((await readdir(ns)).sort()).toEqual(before);
        } finally {
          await owner.query(
            'DROP TRIGGER cat03_test_upload_audit ON audit_event; DROP FUNCTION cat03_test_guard.fail_upload_audit()',
          );
        }
      },
      60000,
    );
    it.skipIf(!admitted || realScanner)(
      'quarantined draft binding is revision-specific and cannot be published through V1 or V2',
      async () => {
        const prefix = '/v2/staff/catalog/products/' + product;
        const legacy = '/v1/staff/catalog/products/' + product;
        const u = await upload(
          full,
          prefix + '/document-files',
          'synthetic-test-binding-0001',
        );
        expect(u.status).toBe(202);
        const asset = value(u).assetId;
        const initial = await full.json('GET', legacy);
        expect(initial.status).toBe(200);
        const change = await full.json(
          'PUT',
          prefix + '/draft-documents',
          {
            expectedVersion: value(initial).version,
            baseRevisionId: value(initial).currentDraftRevisionId,
            items: [
              {
                assetId: asset,
                kind: 'PASSPORT',
                displayName: 'Synthetic passport',
                sortOrder: 0,
              },
            ],
          },
          true,
        );
        expect(change.status, JSON.stringify(change.body)).toBe(200);
        const draft = await full.json('GET', legacy);
        expect(draft.status).toBe(200);
        const revision = String(value(draft).currentDraftRevisionId);
        const bindings = await reader.json(
          'GET',
          prefix + '/revisions/' + revision + '/documents',
        );
        expect(bindings.status).toBe(200);
        expect(
          (bindings.body.data as Record<string, unknown>[])[0],
        ).toMatchObject({
          assetId: asset,
          kind: 'PASSPORT',
          status: 'QUARANTINED',
          publicationRightsStatus: 'NOT_ATTESTED',
        });
        const submit = await full.json(
          'POST',
          legacy + '/submit',
          { expectedVersion: value(draft).version },
          true,
        );
        expect(submit.status, JSON.stringify(submit.body)).toBe(200);
        const pending = await full.json('GET', legacy);
        expect(pending.status).toBe(200);
        const decision = {
          expectedVersion: value(pending).version,
          revisionId: value(pending).pendingRevisionId,
          decision: 'PUBLISH',
        };
        const v1 = await full.json('POST', legacy + '/review', decision, true);
        expect(v1.status).toBe(409);
        expect(v1.body.code).toBe('PUBLICATION_NOT_READY');
        const v2 = await full.json(
          'POST',
          prefix + '/review-documents',
          {
            ...decision,
            attestations: [
              {
                assetId: asset,
                confirmRights: true,
                rightsRef: 'TEST.RIGHTS',
                confirmationRef: 'TEST.OWNER',
                rightsTerm: 'PERPETUAL',
                rightsValidUntil: null,
              },
            ],
          },
          true,
        );
        expect(v2.status, JSON.stringify(v2.body)).toBe(409);
        expect(v2.body.code).toBe('PUBLICATION_NOT_READY');
        const after = await full.json('GET', legacy);
        expect(value(after).version).toBe(value(pending).version);
        expect(value(after).publishedRevisionId).toBeNull();
        expect(
          (
            await new Agent().json(
              'GET',
              '/v2/public/catalog/products/' + productSlug + '/documents',
            )
          ).status,
        ).toBe(404);
      },
      60000,
    );
    it.skipIf(!admitted || !realScanner)(
      'actual scanner broker admits exact synthetic bytes; publish GET/HEAD and terminal revoke',
      async () => {
        // Requires separately approved, already-activated C in the marked
        // disposable lab. Never activate policy or write an eligibility verdict.
        expect(
          (
            await owner.query(
              "SELECT active FROM catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1'",
            )
          ).rows,
        ).toEqual([{ active: true }]);
        const common = [
          'catalog.products.read',
          'catalog.products.documents.v2.read',
        ];
        const writer = await actor([
          ...common,
          'catalog.products.write',
          'catalog.products.submit',
          'catalog.products.documents.v2.write',
        ]);
        const publisher = await actor([
          ...common,
          'catalog.products.publish',
          'catalog.products.documents.v2.approve',
        ]);
        const revoker = await actor([
          ...common,
          'catalog.products.documents.v2.revoke',
        ]);
        // A distinct V1-only owner creates real synthetic LEGACY originals
        // and binds them via existing HTTP. The V2 writer has no unrelated
        // file-read/owner grants; both V1 metadata sets must carry forward.
        const legacyWriter = await actor([
          'catalog.products.read',
          'catalog.products.write',
          'catalog.products.submit',
          'catalog.products.media.write',
          'catalog.products.documents.write',
          'files.metadata.read',
        ]);
        const makeLegacy = async (
          content: Buffer,
          mime: string,
          name: string,
        ) => {
          const stored = await app!
            .get(PrivateFileStorage)
            .write(Readable.from([content]));
          expect(stored.sha256).toBe(
            createHash('sha256').update(content).digest('hex'),
          );
          expect(stored.size).toBe(content.length);
          const object = randomUUID(),
            version = randomUUID();
          await owner.query(
            "INSERT INTO file_object(id,owner_staff_user_id,display_name,visibility,state) VALUES($1,$2,$3,'PRIVATE','ACTIVE')",
            [object, legacyWriter.id, name],
          );
          await owner.query(
            "INSERT INTO file_version(id,file_object_id,number,storage_key,sha256,size_bytes,mime_type,original_filename,safety_state,created_by_user_id) VALUES($1,$2,1,$3,$4,$5,$6,$7,'SAFE',$8)",
            [
              version,
              object,
              stored.key,
              Buffer.from(stored.sha256, 'hex'),
              stored.size,
              mime,
              name,
              legacyWriter.id,
            ],
          );
          expect(
            (
              await owner.query('SELECT purpose FROM file_object WHERE id=$1', [
                object,
              ])
            ).rows,
          ).toEqual([{ purpose: 'LEGACY' }]);
          return version;
        };
        const pdf = Buffer.from(
            'JVBERi0xLjQKJeLjz9MKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgID4+CmVuZG9iagoyIDAgb2JqCjw8IC9UeXBlIC9QYWdlcyAvS2lkcyBbMyAwIFJdIC9Db3VudCAxID4+CmVuZG9iagozIDAgb2JqCjw8IC9UeXBlIC9QYWdlIC9QYXJlbnQgMiAwIFIgL01lZGlhQm94IFswIDAgMjAwIDIwMF0gL0NvbnRlbnRzIDQgMCBSIC9SZXNvdXJjZXMgPDwgPj4gID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggMzQgPj4Kc3RyZWFtCnEgMSAwIDAgMSAwIDAgY20gMCAwIDEwIDEwIHJlIFMgUQoKZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgNQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA2NSAwMDAwMCBuIAowMDAwMDAwMTIyIDAwMDAwIG4gCjAwMDAwMDAyMjcgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA1IC9Sb290IDEgMCBSICA+PgpzdGFydHhyZWYKMzExCiUlRU9GCg==',
            'base64',
          ),
          sha = createHash('sha256').update(pdf).digest('hex');
        expect(pdf.length).toBe(475);
        expect(sha).toBe(
          '25ca442ea9abf316218d3b698478a10c115cb3b3c3e67e079f7dfbdcbe31c408',
        );
        const prefix = '/v2/staff/catalog/products/' + product,
          path = prefix + '/document-files',
          legacy = '/v1/staff/catalog/products/' + product;
        const photo = await makeLegacy(
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP9sAAAAASUVORK5CYII=',
            'base64',
          ),
          'image/png',
          'synthetic.png',
        );
        const document = await makeLegacy(
          pdf,
          'application/pdf',
          'synthetic-legacy.pdf',
        );
        let oldProduct = await legacyWriter.a.json('GET', legacy);
        expect(oldProduct.status).toBe(200);
        const photoBind = await legacyWriter.a.json(
          'PUT',
          legacy + '/media',
          {
            expectedVersion: value(oldProduct).version,
            items: [
              {
                fileVersionId: photo,
                altText: 'Legacy synthetic photo',
                caption: null,
                sortOrder: 0,
                isPrimary: true,
              },
            ],
          },
          true,
        );
        expect(photoBind.status, JSON.stringify(photoBind.body)).toBe(200);
        oldProduct = await legacyWriter.a.json('GET', legacy);
        const docBind = await legacyWriter.a.json(
          'PUT',
          legacy + '/documents',
          {
            expectedVersion: value(oldProduct).version,
            items: [
              {
                fileVersionId: document,
                documentKind: 'DATASHEET',
                displayName: 'Legacy synthetic document',
                locale: null,
                sortOrder: 0,
              },
            ],
          },
          true,
        );
        expect(docBind.status, JSON.stringify(docBind.body)).toBe(200);
        expect((await writer.a.json('GET', legacy + '/media')).status).toBe(
          403,
        );
        expect((await writer.a.json('GET', legacy + '/documents')).status).toBe(
          403,
        );
        const legacySet = async (revision: string) => ({
          media: (
            await owner.query(
              'SELECT file_version_id::text,alt_text,caption,sort_order,is_primary FROM product_media WHERE product_revision_id=$1 ORDER BY sort_order,file_version_id',
              [revision],
            )
          ).rows,
          documents: (
            await owner.query(
              'SELECT file_version_id::text,document_kind,display_name,locale,sort_order FROM product_document_version WHERE product_revision_id=$1 ORDER BY sort_order,file_version_id',
              [revision],
            )
          ).rows,
        });
        const expectedLegacy = {
          media: [
            {
              file_version_id: photo,
              alt_text: 'Legacy synthetic photo',
              caption: null,
              sort_order: 0,
              is_primary: true,
            },
          ],
          documents: [
            {
              file_version_id: document,
              document_kind: 'DATASHEET',
              display_name: 'Legacy synthetic document',
              locale: null,
              sort_order: 0,
            },
          ],
        };
        const afterLegacy = await legacyWriter.a.json('GET', legacy);
        expect(
          await legacySet(String(value(afterLegacy).currentDraftRevisionId)),
        ).toEqual(expectedLegacy);
        const uploaded = await upload(
          writer.a,
          path,
          'real-worker-synthetic-0001',
          'TEST.1',
          pdf,
        );
        expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(202);
        const asset = String(value(uploaded).assetId),
          staffPath = path + '/' + asset + '/content';
        expect((await reader.request('GET', staffPath)).status).toBe(404);
        // A genuine worker process must have no DB/storage credentials or
        // private volume. Use a separate Linux mount/PID/user namespace with
        // only the reviewed scanner source and pinned dependencies read-only.
        // execFile replaces the worker environment; the random lab bearer is
        // inherited in that minimal environment, never a command-line value.
        expect(process.platform).toBe('linux');
        expect(process.version).toBe('v24.19.0');
        const env: NodeJS.ProcessEnv = {
          PATH: '/work/node/bin:/work/python/bin:/usr/bin:/bin',
          TZ: 'UTC',
          CAT03_WORKER_TOKEN: process.env.CAT03_WORKER_TOKEN,
          CAT03_PRIVATE_BROKER_PORT: process.env.CAT03_PRIVATE_BROKER_PORT,
          CAT03_CLAMD_PORT: process.env.CAT03_CLAMD_PORT,
          CAT03_SCANNER_PYTHONPATH: '/work/scanner:/work/wheels',
          CAT03_SCANNER_PYTHON: '/work/python/bin/python3',
        };
        expect(env.CAT03_WORKER_TOKEN).toMatch(/^[a-f0-9]{64}$/);
        expect(Number(env.CAT03_PRIVATE_BROKER_PORT)).toBeGreaterThan(1024);
        expect(Number(env.CAT03_CLAMD_PORT)).toBeGreaterThan(1024);
        const repo = fileURLToPath(new URL('../../../', import.meta.url));
        const sandbox = [
          '--unshare-user',
          '--uid',
          '0',
          '--gid',
          '0',
          '--unshare-pid',
          '--unshare-ipc',
          '--unshare-uts',
          '--die-with-parent',
          '--new-session',
          '--cap-drop',
          'ALL',
          '--ro-bind',
          '/usr',
          '/usr',
          '--ro-bind',
          '/lib',
          '/lib',
          '--ro-bind',
          '/lib64',
          '/lib64',
          '--ro-bind',
          '/bin',
          '/bin',
          '--ro-bind',
          '/etc/ld.so.cache',
          '/etc/ld.so.cache',
          '--proc',
          '/proc',
          '--dev',
          '/dev',
          '--tmpfs',
          '/tmp',
          '--dir',
          '/work',
          '--ro-bind',
          join(repo, 'services/catalog-document-scanner'),
          '/work/scanner',
          '--ro-bind',
          join(repo, 'scripts/cat03-worker-client.mjs'),
          '/work/client.mjs',
          '--ro-bind',
          '/workspace/shared/stdu-cat03-av-tools/python',
          '/work/wheels',
          '--ro-bind',
          '/workspace/shared/stdu-r1-018-tools/node/node-v24.19.0-linux-x64',
          '/work/node',
          '--ro-bind',
          '/opt/codex/runtimes/codex-primary-runtime/dependencies/python',
          '/work/python',
          '--chdir',
          '/work',
        ];
        const exec = promisify(execFile);
        const probe = await exec(
          '/usr/bin/bwrap',
          [
            ...sandbox,
            '/work/node/bin/node',
            '-e',
            `const fs=require('node:fs');const deny=['/workspace/shared/stdu-cat03-lab/runs','/home/agent'];const secrets=['DATABASE_URL','MIGRATION_DATABASE_URL','STAFF_DATABASE_URL','CAT03_SCANNER_DATABASE_URL','FILE_STORAGE_ROOT','STDU_RUNTIME_PASSWORD'];const mounts=fs.readFileSync('/proc/self/mountinfo','utf8').trim().split('\\n').map(l=>l.split(' '));const ro=['/work/scanner','/work/client.mjs','/work/wheels','/work/node','/work/python'];if(deny.some(p=>fs.existsSync(p))||secrets.some(k=>Object.hasOwn(process.env,k))||ro.some(p=>!mounts.some(m=>m[4]===p&&m[5].split(',').includes('ro'))))process.exit(1);console.log('CAT03 namespace probe passed')`,
          ],
          { env, timeout: 15000, maxBuffer: 16384 },
        );
        expect(probe.stdout.trim()).toBe('CAT03 namespace probe passed');
        await exec(
          '/usr/bin/bwrap',
          [...sandbox, '/work/node/bin/node', '/work/client.mjs', '--once'],
          { env, timeout: 210000, maxBuffer: 16384 },
        );
        const result = await owner.query(
          "SELECT e.verdict,e.reason,e.profile_version,e.parser_version,e.qpdf_version,e.av_version,encode(e.sha256,'hex') sha,e.size_bytes::int size,(e.valid_until>clock_timestamp()) live,(e.signature_db_date<=e.checked_at AND e.valid_until<=least(e.checked_at+interval '24 hours',e.signature_db_date+interval '24 hours')) provenance,encode(e.signature_set_fingerprint,'hex') fingerprint,j.status,j.attempt_count FROM catalog_document_asset a JOIN catalog_document_eligibility e ON e.id=a.current_eligibility_id AND e.asset_id=a.id JOIN catalog_document_scan_job j ON j.asset_id=a.id WHERE a.id=$1",
          [asset],
        );
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({
          verdict: 'ELIGIBLE',
          reason: 'STRUCTURAL_AND_AV_OK',
          profile_version: 'PDF-PASSIVE-1',
          parser_version: '10.19.0',
          qpdf_version: '12.4.4',
          av_version: '1.4.7',
          sha,
          size: 475,
          live: true,
          provenance: true,
          status: 'COMPLETE',
          attempt_count: 1,
        });
        expect(result.rows[0].fingerprint).toMatch(/^[a-f0-9]{64}$/);
        const guestBefore = await new Agent().json(
          'GET',
          '/v2/public/catalog/products/' + productSlug + '/documents',
        );
        expect(guestBefore.status).toBe(404);
        const staffGet = await reader.request('GET', staffPath);
        expect(staffGet.status).toBe(200);
        expect(Buffer.from(await staffGet.arrayBuffer())).toEqual(pdf);
        boundaries(staffGet);
        let current = await writer.a.json('GET', legacy);
        expect(current.status).toBe(200);
        const bindInput = () => ({
          expectedVersion: value(current).version,
          baseRevisionId: value(current).currentDraftRevisionId,
          items: [
            {
              assetId: asset,
              kind: 'PASSPORT',
              displayName: 'Synthetic passport',
              sortOrder: 0,
            },
          ],
        });
        // A syntactically valid UUID of a different version still receives the
        // appropriate object/CAS decision on the exact new V2 interface.
        const absentUuid = '77777777-7777-7777-8777-777777777777';
        const absentProduct = await writer.a.json(
          'PUT',
          '/v2/staff/catalog/products/' + absentUuid + '/draft-documents',
          bindInput(),
          true,
        );
        expect(absentProduct.status, JSON.stringify(absentProduct.body)).toBe(
          404,
        );
        expect(absentProduct.body.code).toBe('NOT_FOUND');
        const staleBase = await writer.a.json(
          'PUT',
          prefix + '/draft-documents',
          { ...bindInput(), baseRevisionId: absentUuid },
          true,
        );
        expect(staleBase.status, JSON.stringify(staleBase.body)).toBe(409);
        expect(staleBase.body.code).toBe('VERSION_CONFLICT');
        const absentPublish = await publisher.a.json(
          'POST',
          '/v2/staff/catalog/products/' + absentUuid + '/review-documents',
          {
            expectedVersion: value(current).version,
            revisionId: value(current).currentDraftRevisionId,
            decision: 'PUBLISH',
            attestations: [
              {
                assetId: asset,
                confirmRights: true,
                rightsRef: 'TEST.RIGHTS',
                confirmationRef: 'TEST.OWNER',
                rightsTerm: 'PERPETUAL',
                rightsValidUntil: null,
              },
            ],
          },
          true,
        );
        expect(absentPublish.status, JSON.stringify(absentPublish.body)).toBe(
          404,
        );
        expect(absentPublish.body.code).toBe('NOT_FOUND');
        // V2-only attach must not silently refresh V1 snapshots after a
        // category metadata edit. First prove atomic failure, then use an
        // explicit normal V1 PATCH to create the refreshed draft.
        const beforeCategory = await owner.query(
          'SELECT r.category_id::text id,r.category_name_snapshot snapshot,c.name actual FROM catalog_product_revision r JOIN category c ON c.id=r.category_id WHERE r.id=$1',
          [value(current).currentDraftRevisionId],
        );
        expect(beforeCategory.rows).toHaveLength(1);
        expect(beforeCategory.rows[0].snapshot).toBe(
          beforeCategory.rows[0].actual,
        );
        const categoryPath =
            '/v1/staff/catalog/categories/' + String(beforeCategory.rows[0].id),
          cat = await full.json('GET', categoryPath);
        expect(cat.status).toBe(200);
        const renamed = 'Synthetic renamed CAT03 category';
        const rename = await full.json(
          'PATCH',
          categoryPath,
          { expectedVersion: value(cat).version, name: renamed },
          true,
        );
        expect(rename.status, JSON.stringify(rename.body)).toBe(200);
        const snapshots = async () =>
          (
            await owner.query(
              'SELECT to_jsonb(p) root,to_jsonb(r) revision,(SELECT count(*)::int FROM catalog_revision_document d WHERE d.product_id=p.id) bindings FROM catalog_product p JOIN catalog_product_revision r ON r.id=p.current_draft_revision_id AND r.product_id=p.id WHERE p.id=$1',
              [product],
            )
          ).rows;
        const beforeAttach = await snapshots();
        expect(beforeAttach).toHaveLength(1);
        expect(beforeAttach[0].bindings).toBe(0);
        expect(beforeAttach[0].revision.category_name_snapshot).toBe(
          beforeCategory.rows[0].snapshot,
        );
        expect(beforeAttach[0].revision.category_name_snapshot).not.toBe(
          renamed,
        );
        const drift = await writer.a.json(
          'PUT',
          prefix + '/draft-documents',
          bindInput(),
          true,
        );
        expect(drift.status, JSON.stringify(drift.body)).toBe(409);
        expect(drift.body.code).toBe('PUBLICATION_NOT_READY');
        expect(await snapshots()).toEqual(beforeAttach);
        const refresh = await legacyWriter.a.json(
          'PATCH',
          legacy,
          {
            expectedVersion: value(current).version,
            baseRevisionId: value(current).currentDraftRevisionId,
            summary: 'Explicit synthetic V1 snapshot refresh',
          },
          true,
        );
        expect(refresh.status, JSON.stringify(refresh.body)).toBe(200);
        current = await writer.a.json('GET', legacy);
        expect(current.status).toBe(200);
        const refreshed = await snapshots();
        expect(refreshed[0].revision.category_name_snapshot).toBe(renamed);
        expect(refreshed[0].bindings).toBe(0);
        const binding = await writer.a.json(
          'PUT',
          prefix + '/draft-documents',
          bindInput(),
          true,
        );
        expect(binding.status, JSON.stringify(binding.body)).toBe(200);
        const draft = await writer.a.json('GET', legacy);
        expect(
          await legacySet(String(value(draft).currentDraftRevisionId)),
        ).toEqual(expectedLegacy);
        const submit = await writer.a.json(
          'POST',
          legacy + '/submit',
          { expectedVersion: value(draft).version },
          true,
        );
        expect(submit.status).toBe(200);
        const pending = await publisher.a.json('GET', legacy);
        const decision = {
          expectedVersion: value(pending).version,
          revisionId: value(pending).pendingRevisionId,
          decision: 'PUBLISH',
        };
        expect(
          (await publisher.a.json('POST', legacy + '/review', decision, true))
            .status,
        ).toBe(409);
        const [deadline] = (
          await owner.query(
            "SELECT to_char((clock_timestamp()+interval '1 day') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS until",
          )
        ).rows;
        const publishBody = {
          ...decision,
          attestations: [
            {
              assetId: asset,
              confirmRights: true,
              rightsRef: 'TEST.RIGHTS',
              confirmationRef: 'TEST.OWNER',
              rightsTerm: 'FINITE',
              rightsValidUntil: deadline!.until,
            },
          ],
        };
        expect(
          (
            await writer.a.json(
              'POST',
              prefix + '/review-documents',
              publishBody,
              true,
            )
          ).status,
        ).toBe(403);
        expect(
          (
            await revoker.a.json(
              'POST',
              prefix + '/review-documents',
              publishBody,
              true,
            )
          ).status,
        ).toBe(403);
        expect(
          (
            await publisher.a.json(
              'PUT',
              prefix + '/draft-documents',
              {
                expectedVersion: value(pending).version,
                baseRevisionId: value(draft).currentDraftRevisionId,
                items: [],
              },
              true,
            )
          ).status,
        ).toBe(403);
        const publish = await publisher.a.json(
          'POST',
          prefix + '/review-documents',
          publishBody,
          true,
        );
        expect(publish.status, JSON.stringify(publish.body)).toBe(200);
        const decisionRequestId = publish.body.meta?.requestId;
        expect(decisionRequestId).toBeTruthy();
        const coCommit = await owner.query(
          "SELECT action,actor_user_id::text actor,request_id::text request,changes->>'revisionId' revision,changes->>'version' version FROM audit_event WHERE request_id=$1 AND outcome='SUCCESS' AND action IN('catalog.product.reviewed','catalog.document.publication_attested') ORDER BY action",
          [decisionRequestId],
        );
        expect(coCommit.rows).toHaveLength(2);
        expect(coCommit.rows.map((r) => r.action)).toEqual([
          'catalog.document.publication_attested',
          'catalog.product.reviewed',
        ]);
        for (const row of coCommit.rows)
          expect(row).toMatchObject({
            actor: publisher.id,
            request: decisionRequestId,
            revision: decision.revisionId,
            version: String(value(publish).version),
          });
        const att = await owner.query(
          'SELECT actor_id::text actor,request_id::text request,product_version version,rights_term term,(rights_valid_until=$2::timestamptz) exact_until FROM catalog_document_publication_attestation WHERE asset_id=$1',
          [asset, deadline!.until],
        );
        expect(att.rows).toEqual([
          {
            actor: publisher.id,
            request: decisionRequestId,
            version: value(publish).version,
            term: 'FINITE',
            exact_until: true,
          },
        ]);
        const publicPath =
            '/v2/public/catalog/products/' + productSlug + '/documents',
          guest = new Agent();
        const list = await guest.json('GET', publicPath);
        expect(list.status).toBe(200);
        expect(list.body.data).toHaveLength(1);
        const publicDoc = (list.body.data as Record<string, unknown>[])[0]!;
        expect(Object.keys(publicDoc).sort()).toEqual([
          'displayName',
          'downloadPath',
          'id',
          'kind',
        ]);
        expect(publicDoc.kind).toBe('PASSPORT');
        const legacyPublic = await guest.json(
          'GET',
          '/v1/public/catalog/products/' + productSlug,
        );
        expect(legacyPublic.status).toBe(200);
        expect(JSON.stringify(legacyPublic.body)).not.toContain(
          String(publicDoc.id),
        );
        expect(JSON.stringify(legacyPublic.body)).not.toContain('TEST.RIGHTS');
        const download = String(publicDoc.downloadPath),
          get = await guest.request('GET', download, undefined, {
            Range: 'bytes=0-4',
            'If-None-Match': '*',
          });
        expect(get.status).toBe(200);
        expect(Buffer.from(await get.arrayBuffer())).toEqual(pdf);
        expect(get.headers.get('Content-Type')).toBe('application/pdf');
        expect(get.headers.get('Content-Length')).toBe('475');
        expect(get.headers.get('ETag')).toBeNull();
        expect(get.headers.get('Content-Disposition')).toBe(
          'attachment; filename="document-' + publicDoc.id + '.pdf"',
        );
        boundaries(get);
        const head = await guest.request('HEAD', download);
        expect(head.status).toBe(200);
        expect(head.headers.get('Content-Length')).toBe('475');
        expect(head.headers.get('Content-Type')).toBe(
          get.headers.get('Content-Type'),
        );
        expect(head.headers.get('Content-Disposition')).toBe(
          get.headers.get('Content-Disposition'),
        );
        expect(head.headers.get('ETag')).toBeNull();
        expect((await head.arrayBuffer()).byteLength).toBe(0);
        boundaries(head);
        // DOC-02: ordinary legacy product writer, with *no* V2 permissions,
        // carries the exact immutable asset into a fresh revision-specific ID.
        // No second scanner verdict; the original eligible record remains exact.
        const originalRevision = String(decision.revisionId),
          oldDocId = String(publicDoc.id);
        const immutableAttestation = async () =>
          (
            await owner.query(
              'SELECT to_jsonb(a) AS snapshot FROM catalog_document_publication_attestation a WHERE a.public_document_id=$1',
              [oldDocId],
            )
          ).rows;
        const immutableEligibility = async () =>
          (
            await owner.query(
              'SELECT a.current_eligibility_id::text id,to_jsonb(e) AS eligibility,to_jsonb(j) AS job FROM catalog_document_asset a JOIN catalog_document_eligibility e ON e.id=a.current_eligibility_id AND e.asset_id=a.id JOIN catalog_document_scan_job j ON j.asset_id=a.id WHERE a.id=$1',
              [asset],
            )
          ).rows;
        const originalAttestation = await immutableAttestation(),
          originalEligibility = await immutableEligibility();
        expect(originalAttestation).toHaveLength(1);
        expect(originalEligibility).toHaveLength(1);
        const oldLegacySet = await legacySet(originalRevision);
        expect(oldLegacySet).toEqual(expectedLegacy);
        const baseProduct = await legacyWriter.a.json('GET', legacy);
        expect(baseProduct.status).toBe(200);
        expect(value(baseProduct).publishedRevisionId).toBe(originalRevision);
        const edit = await legacyWriter.a.json(
          'PATCH',
          legacy,
          {
            expectedVersion: value(baseProduct).version,
            baseRevisionId: originalRevision,
            summary: 'Synthetic second published revision',
          },
          true,
        );
        expect(edit.status, JSON.stringify(edit.body)).toBe(200);
        const secondDraft = await legacyWriter.a.json('GET', legacy);
        expect(secondDraft.status).toBe(200);
        const secondRevision = String(
          value(secondDraft).currentDraftRevisionId,
        );
        expect(secondRevision).not.toBe(originalRevision);
        expect(value(secondDraft).publishedRevisionId).toBe(originalRevision);
        expect(await legacySet(secondRevision)).toEqual(oldLegacySet);
        expect(await legacySet(originalRevision)).toEqual(oldLegacySet);
        const revisionDocs =
          prefix + '/revisions/' + secondRevision + '/documents';
        expect((await legacyWriter.a.json('GET', revisionDocs)).status).toBe(
          403,
        );
        const copied = await reader.json('GET', revisionDocs);
        expect(copied.status).toBe(200);
        expect(copied.body.data).toHaveLength(1);
        const newBinding = (copied.body.data as Record<string, unknown>[])[0]!;
        expect(newBinding).toMatchObject({
          assetId: asset,
          kind: 'PASSPORT',
          displayName: 'Synthetic passport',
          sortOrder: 0,
          status: 'ELIGIBLE',
          publicationRightsStatus: 'NOT_ATTESTED',
          rightsValidUntil: null,
        });
        const secondDocId = String(newBinding.publicDocumentId);
        expect(secondDocId).toMatch(
          /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
        );
        expect(secondDocId).not.toBe(oldDocId);
        expect(
          (
            await owner.query(
              'SELECT count(*)::int count FROM catalog_document_publication_attestation WHERE public_document_id=$1',
              [secondDocId],
            )
          ).rows[0].count,
        ).toBe(0);
        expect(await immutableAttestation()).toEqual(originalAttestation);
        expect(await immutableEligibility()).toEqual(originalEligibility);
        const stillOriginal = async () => {
          const before = await guest.json('GET', publicPath);
          expect(before.status).toBe(200);
          expect(before.body.data).toEqual(list.body.data);
          const response = await guest.request('GET', download);
          expect(response.status).toBe(200);
          expect(Buffer.from(await response.arrayBuffer())).toEqual(pdf);
          boundaries(response);
          expect(
            (
              await guest.request(
                'GET',
                publicPath + '/' + secondDocId + '/content',
              )
            ).status,
          ).toBe(404);
        };
        await stillOriginal();
        const secondSubmit = await legacyWriter.a.json(
          'POST',
          legacy + '/submit',
          { expectedVersion: value(secondDraft).version },
          true,
        );
        expect(secondSubmit.status, JSON.stringify(secondSubmit.body)).toBe(
          200,
        );
        const secondPending = await publisher.a.json('GET', legacy);
        expect(value(secondPending).pendingRevisionId).toBe(secondRevision);
        expect(value(secondPending).publishedRevisionId).toBe(originalRevision);
        await stillOriginal();
        const secondDecision = {
          expectedVersion: value(secondPending).version,
          revisionId: secondRevision,
          decision: 'PUBLISH',
        };
        const legacyVeto = await publisher.a.json(
          'POST',
          legacy + '/review',
          secondDecision,
          true,
        );
        expect(legacyVeto.status).toBe(409);
        expect(legacyVeto.body.code).toBe('PUBLICATION_NOT_READY');
        expect(await immutableAttestation()).toEqual(originalAttestation);
        expect(await immutableEligibility()).toEqual(originalEligibility);
        const secondPublish = await publisher.a.json(
          'POST',
          prefix + '/review-documents',
          {
            ...secondDecision,
            attestations: [
              {
                assetId: asset,
                confirmRights: true,
                rightsRef: 'TEST.RIGHTS',
                confirmationRef: 'TEST.OWNER.2',
                rightsTerm: 'PERPETUAL',
                rightsValidUntil: null,
              },
            ],
          },
          true,
        );
        expect(secondPublish.status, JSON.stringify(secondPublish.body)).toBe(
          200,
        );
        const secondRequest = secondPublish.body.meta?.requestId;
        expect(secondRequest).toBeTruthy();
        const newAttestation = await owner.query(
          'SELECT asset_id::text asset,eligibility_id::text eligibility,actor_id::text actor,request_id::text request,product_revision_id::text revision,product_version version,rights_term term,rights_valid_until until FROM catalog_document_publication_attestation WHERE public_document_id=$1',
          [secondDocId],
        );
        expect(newAttestation.rows).toEqual([
          {
            asset,
            eligibility: originalEligibility[0].id,
            actor: publisher.id,
            request: secondRequest,
            revision: secondRevision,
            version: value(secondPublish).version,
            term: 'PERPETUAL',
            until: null,
          },
        ]);
        const secondAudit = await owner.query(
          "SELECT action,actor_user_id::text actor,changes->>'revisionId' revision,changes->>'version' version FROM audit_event WHERE request_id=$1 AND outcome='SUCCESS' AND action IN('catalog.product.reviewed','catalog.document.publication_attested') ORDER BY action",
          [secondRequest],
        );
        expect(secondAudit.rows).toEqual(
          [
            'catalog.document.publication_attested',
            'catalog.product.reviewed',
          ].map((action) => ({
            action,
            actor: publisher.id,
            revision: secondRevision,
            version: String(value(secondPublish).version),
          })),
        );
        expect(await immutableAttestation()).toEqual(originalAttestation);
        expect(await immutableEligibility()).toEqual(originalEligibility);
        expect(await legacySet(secondRevision)).toEqual(oldLegacySet);
        expect(await legacySet(originalRevision)).toEqual(oldLegacySet);
        const secondList = await guest.json('GET', publicPath);
        expect(secondList.status).toBe(200);
        const secondDownload = publicPath + '/' + secondDocId + '/content';
        expect(secondList.body.data).toEqual([
          {
            id: secondDocId,
            kind: 'PASSPORT',
            displayName: 'Synthetic passport',
            downloadPath: secondDownload,
          },
        ]);
        const secondGet = await guest.request(
          'GET',
          secondDownload,
          undefined,
          { Range: 'bytes=0-4', 'If-None-Match': '*' },
        );
        expect(secondGet.status).toBe(200);
        expect(Buffer.from(await secondGet.arrayBuffer())).toEqual(pdf);
        expect(secondGet.headers.get('Content-Type')).toBe('application/pdf');
        expect(secondGet.headers.get('Content-Length')).toBe('475');
        expect(secondGet.headers.get('ETag')).toBeNull();
        expect(secondGet.headers.get('Content-Disposition')).toBe(
          'attachment; filename="document-' + secondDocId + '.pdf"',
        );
        boundaries(secondGet);
        const secondHead = await guest.request('HEAD', secondDownload);
        expect(secondHead.status).toBe(200);
        expect((await secondHead.arrayBuffer()).byteLength).toBe(0);
        expect(secondHead.headers.get('Content-Length')).toBe('475');
        expect(secondHead.headers.get('Content-Type')).toBe(
          secondGet.headers.get('Content-Type'),
        );
        expect(secondHead.headers.get('Content-Disposition')).toBe(
          secondGet.headers.get('Content-Disposition'),
        );
        expect(secondHead.headers.get('ETag')).toBeNull();
        boundaries(secondHead);
        for (const m of ['GET', 'HEAD']) {
          const previous = await guest.request(m, download, undefined, {
            Range: 'bytes=0-4',
            'If-None-Match': '*',
          });
          expect(previous.status).toBe(404);
          boundaries(previous);
          if (m === 'HEAD')
            expect((await previous.arrayBuffer()).byteLength).toBe(0);
          else
            expect(previous.headers.get('Content-Type')).not.toBe(
              'application/pdf',
            );
        }
        console.log(
          'CAT03 DOC-02 exact immutable carry-forward, second attestation and old public ID invalidation PASS',
        );
        // DOC-03 deterministic real HTTP race, split by actual DB timezone.
        // Both variants delegate to the production provider and verify real
        // bytes. Only the test pauses at an observed boundary; no mocked
        // authorization, file content, worker result or DB clock.
        let entered!: () => void, release!: () => void;
        const reached = new Promise<void>((r) => {
            entered = r;
          }),
          gate = new Promise<void>((r) => {
            release = r;
          });
        let once = false;
        const pause = async () => {
          if (!once) {
            once = true;
            entered();
            await gate;
          }
        };
        const postAuth = process.env.CAT03_LAB_ZONE === 'Asia/Vladivostok';
        let restore: () => void;
        if (postAuth) {
          // TypeScript-private method, accessed only by this isolated test.
          const reads = app!.get(CatalogDocumentReads) as unknown as {
            publicDescriptor(
              slug: string,
              doc: string,
              final?: boolean,
            ): Promise<unknown>;
          };
          const original = reads.publicDescriptor.bind(reads);
          const spy = vi
            .spyOn(reads, 'publicDescriptor')
            .mockImplementation(async (s, d, final) => {
              const actual = await original(s, d, final);
              if (final && d === secondDocId) await pause();
              return actual;
            });
          restore = () => spy.mockRestore();
        } else {
          const storage = app!.get(CatalogDocumentStorage),
            original = storage.reserveRead.bind(storage);
          const spy = vi
            .spyOn(storage, 'reserveRead')
            .mockImplementation(() => {
              const actual = original();
              return {
                release: actual.release,
                readVerified: async (key, hash, size) => {
                  const verified = await actual.readVerified(key, hash, size);
                  await pause();
                  return verified;
                },
              };
            });
          restore = () => spy.mockRestore();
        }
        const racing = guest.request('GET', secondDownload);
        let timer: ReturnType<typeof setTimeout> | undefined,
          revoke: Result | undefined;
        try {
          await Promise.race([
            reached,
            racing.then(() => {
              throw new Error('CAT03 response ended before actual barrier');
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('CAT03 barrier not reached')),
                30000,
              );
            }),
          ]);
          revoke = await revoker.a.json(
            'POST',
            path + '/' + asset + '/revoke',
            { reason: 'Synthetic terminal withdrawal' },
            true,
          );
          expect(revoke.status, JSON.stringify(revoke.body)).toBe(200);
        } finally {
          if (timer) clearTimeout(timer);
          release();
          restore();
        }
        const raced = await racing;
        boundaries(raced);
        if (postAuth) {
          expect(raced.status).toBe(200);
          expect(Buffer.from(await raced.arrayBuffer())).toEqual(pdf);
        } else {
          expect(raced.status).toBe(404);
          expect(raced.headers.get('Content-Type')).not.toBe('application/pdf');
        }
        console.log(
          'CAT03 DOC-03 actual HTTP revoke race ' +
            (postAuth
              ? 'after final authorization'
              : 'after verified bytes before final authorization') +
            ' PASS',
        );
        expect(revoke).toBeDefined();
        const repeated = await revoker.a.json(
          'POST',
          path + '/' + asset + '/revoke',
          { reason: 'Synthetic terminal withdrawal' },
          true,
        );
        expect(repeated.status).toBe(200);
        expect(repeated.body.data).toEqual(revoke!.body.data);
        expect(
          (
            await revoker.a.json(
              'POST',
              path + '/' + asset + '/revoke',
              { reason: 'Different synthetic terminal withdrawal' },
              true,
            )
          ).status,
        ).toBe(409);
        expect(await immutableAttestation()).toEqual(originalAttestation);
        expect(await legacySet(originalRevision)).toEqual(oldLegacySet);
        expect(await legacySet(secondRevision)).toEqual(oldLegacySet);
        const counts = await owner.query(
          'SELECT (SELECT count(*)::int FROM catalog_document_asset WHERE product_id=$1) assets,(SELECT count(*)::int FROM catalog_document_eligibility WHERE asset_id=$2) eligibilities,(SELECT count(*)::int FROM catalog_document_publication_attestation WHERE asset_id=$2) attestations',
          [product, asset],
        );
        expect(counts.rows).toEqual([
          { assets: 1, eligibilities: 1, attestations: 2 },
        ]);
        const source = await owner.query(
          "SELECT f.storage_key,encode(f.sha256,'hex') sha FROM catalog_document_asset a JOIN file_version f ON f.id=a.file_version_id WHERE a.id=$1",
          [asset],
        );
        expect(source.rows).toHaveLength(1);
        const retained = source.rows[0].storage_key as string;
        expect(retained).toMatch(/^[a-f0-9]{64}$/);
        expect(source.rows[0].sha).toBe(sha);
        expect(
          await readFile(
            join(
              process.env.FILE_STORAGE_ROOT!,
              'catalog-document-quarantine',
              retained,
            ),
          ),
        ).toEqual(pdf);
        expect((await reader.request('GET', staffPath)).status).toBe(404);
        const hist = await full.json('GET', prefix + '/document-audit');
        expect(hist.status).toBe(200);
        expect(JSON.stringify(hist.body)).not.toContain('TEST.RIGHTS');
        expect(JSON.stringify(hist.body)).not.toContain('TEST.OWNER');
        // DOC-P04: exact µs / UUID tie keyset in the new scoped audit view.
        // Insert only explicitly synthetic DENIED events; scanner/rights and all
        // SUCCESS events remain the real independently observed workflow above.
        const tiedIds = [
          'a1030000-0000-4000-8000-000000000001',
          'a1030000-0000-4000-8000-000000000002',
          'a1030000-0000-4000-8000-000000000003',
          'a1030000-0000-4000-8000-000000000004',
        ];
        const instants = [
          '2027-01-01T00:00:00.123456Z',
          '2027-01-01T00:00:00.123456Z',
          '2027-01-01T00:00:00.123457Z',
          '2027-01-01T00:00:00.123455Z',
        ];
        for (let i = 0; i < tiedIds.length; i++)
          await owner.query(
            "INSERT INTO audit_event(id,occurred_at,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1,$2::timestamptz,'STAFF',$3,'catalog.document.revoked','CatalogDocumentAsset',$4,'DENIED','NOT_FOUND',$5,'{}'::jsonb)",
            [tiedIds[i], instants[i], revoker.id, asset, randomUUID()],
          );
        const expectedAudit = (
          await owner.query(
            "SELECT id::text AS \"eventId\",to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS \"occurredAt\" FROM audit_event WHERE action IN ('catalog.document.uploaded','catalog.document.eligibility_finalized','catalog.document.draft_bound','catalog.document.publication_attested','catalog.document.revoked') AND ((entity_type='CatalogProduct' AND entity_id=$1) OR (entity_type='CatalogDocumentAsset' AND entity_id=$2)) ORDER BY occurred_at DESC,id DESC",
            [product, asset],
          )
        ).rows;
        expect(
          expectedAudit
            .filter((row) => tiedIds.includes(row.eventId))
            .map((row) => row.eventId),
        ).toEqual([tiedIds[2], tiedIds[1], tiedIds[0], tiedIds[3]]);
        let firstCursor: string | undefined;
        for (const limit of [1, 2, 50]) {
          const actual: { eventId: unknown; occurredAt: unknown }[] = [];
          const cursors = new Set<string>();
          let cursor: string | null = null;
          do {
            const page = await full.json(
              'GET',
              prefix +
                '/document-audit?limit=' +
                limit +
                (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
            );
            expect(page.status, JSON.stringify(page.body)).toBe(200);
            for (const event of page.body.data as Record<string, unknown>[]) {
              expect(event.occurredAt).toMatch(
                /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/,
              );
              actual.push({
                eventId: event.eventId,
                occurredAt: event.occurredAt,
              });
            }
            cursor = page.body.meta?.nextCursor as string | null;
            expect(cursor === null || typeof cursor === 'string').toBe(true);
            if (cursor) {
              expect(cursors.has(cursor)).toBe(false);
              cursors.add(cursor);
              if (!firstCursor) firstCursor = cursor;
            }
            expect(cursors.size).toBeLessThan(expectedAudit.length + 1);
          } while (cursor);
          expect(actual).toEqual(expectedAudit);
          expect(new Set(actual.map((row) => row.eventId)).size).toBe(
            expectedAudit.length,
          );
        }
        expect(firstCursor).toBeTruthy();
        expect(
          (await full.json('GET', prefix + '/document-audit?cursor=invalid%21'))
            .status,
        ).toBe(400);
        expect(
          (
            await full.json(
              'GET',
              path + '?cursor=' + encodeURIComponent(firstCursor!),
            )
          ).status,
        ).toBe(400);
        expect(
          (
            await full.json(
              'GET',
              '/v2/staff/catalog/products/' +
                randomUUID() +
                '/document-audit?cursor=' +
                encodeURIComponent(firstCursor!),
            )
          ).status,
        ).toBe(400);
        const after = await guest.json('GET', publicPath);
        expect(after.status).toBe(200);
        expect(after.body.data).toEqual([]);
        for (const closedPath of [download, secondDownload])
          for (const m of ['GET', 'HEAD']) {
            const denied = await guest.request(m, closedPath, undefined, {
              Range: 'bytes=0-4',
              'If-None-Match': '*',
            });
            expect(denied.status).toBe(404);
            boundaries(denied);
            if (m === 'HEAD')
              expect((await denied.arrayBuffer()).byteLength).toBe(0);
            else
              expect(denied.headers.get('Content-Type')).not.toBe(
                'application/pdf',
              );
          }
      },
      240000,
    );
    it.skipIf(
      !admitted ||
        realScanner ||
        process.env.CAT03_LEDGER_RECOVERY_TEST !== '1',
    )(
      'DOC-04 explicit synthetic restart ledger recovery uses actual DB proof and preserves uncertain bytes',
      async () => {
        const path =
          '/v2/staff/catalog/products/' + product + '/document-files';
        const ns = join(
          process.env.FILE_STORAGE_ROOT!,
          'catalog-document-quarantine',
        );
        const storage = app!.get(CatalogDocumentStorage);
        const cli = async (key: string, optIn = lab!) => {
          const env = {
            PATH: process.env.PATH,
            LANG: 'C.UTF-8',
            NODE_ENV: 'test',
            TZ: process.env.CAT03_LAB_ZONE,
            CAT03_LAB_ID: lab,
            CAT03_LAB_RUN_DIR: process.env.CAT03_LAB_RUN_DIR,
            CAT03_SYNTHETIC_LAB_RECONCILE: optIn,
            CAT03_LEDGER_KEY: key,
            FILE_STORAGE_ROOT: process.env.FILE_STORAGE_ROOT,
            MIGRATION_DATABASE_URL: process.env.MIGRATION_DATABASE_URL,
            STAFF_DATABASE_URL: process.env.STAFF_DATABASE_URL,
          };
          const out = await promisify(execFile)(
            process.execPath,
            [
              '--import',
              'tsx',
              fileURLToPath(
                new URL(
                  '../scripts/cat03-synthetic-ledger-reconcile.ts',
                  import.meta.url,
                ),
              ),
            ],
            { env, timeout: 30000 },
          ).then(
            (v) => ({
              code: 0,
              stdout: v.stdout.trim(),
              stderr: v.stderr.trim(),
            }),
            (e: { code: number; stdout: string; stderr: string }) => ({
              code: e.code,
              stdout: e.stdout.trim(),
              stderr: e.stderr.trim(),
            }),
          );
          expect(out.stdout + out.stderr).not.toContain(key);
          expect(out.stdout + out.stderr).not.toContain(
            process.env.FILE_STORAGE_ROOT!,
          );
          return out;
        };
        const aliases = (key: string) => [
          key,
          '.stage-' + key,
          '.ledger-' + key,
        ];
        const owns = async (key: string) =>
          (await readdir(ns)).filter((v) => aliases(key).includes(v)).sort();
        // Pause the real upload after actual staging. Recovery must see BUSY
        // while the actual writer holds the shared DB transaction lock.
        let staged!: (key: string) => void, release!: () => void;
        const reached = new Promise<string>((r) => {
          staged = r;
        });
        const gate = new Promise<void>((r) => {
          release = r;
        });
        const original = storage.stage.bind(storage);
        const stage = vi
          .spyOn(storage, 'stage')
          .mockImplementation(async (data) => {
            const pending = await original(data);
            staged(pending.key);
            await gate;
            return pending;
          });
        // Simulate process loss immediately after the actual DB COMMIT: close
        // the in-memory receipt without cleaning the persisted private ledger.
        // The separate CLI uses a fresh process, actual DB, and exact bytes.
        const finish = vi
          .spyOn(storage, 'finish')
          .mockImplementation(async (p) => {
            await storage.abandon(p);
          });
        const pending = upload(full, path, 'synthetic-ledger-restart-001');
        let timer: ReturnType<typeof setTimeout> | undefined;
        let key: string;
        try {
          key = await Promise.race([
            reached,
            pending.then(() => {
              throw new Error('upload exited before staging barrier');
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('staging barrier timeout')),
                30000,
              );
            }),
          ]);
          expect(await cli(key)).toEqual({
            code: 1,
            stdout: 'CAT03 synthetic ledger reconciliation BUSY',
            stderr: '',
          });
          expect(await owns(key)).toEqual(
            ['.ledger-' + key, '.stage-' + key].sort(),
          );
        } catch (error) {
          release();
          await pending.catch(() => {});
          stage.mockRestore();
          finish.mockRestore();
          throw error;
        } finally {
          if (timer) clearTimeout(timer);
          release();
        }
        const uploaded = await pending.finally(() => {
          stage.mockRestore();
          finish.mockRestore();
        });
        expect(uploaded.status).toBe(202);
        const asset = String(value(uploaded).assetId);
        const proof = await owner.query(
          'SELECT f.storage_key FROM catalog_document_asset a JOIN file_version f ON f.id=a.file_version_id WHERE a.id=$1',
          [asset],
        );
        expect(proof.rows).toEqual([{ storage_key: key! }]);
        expect(await owns(key!)).toEqual(aliases(key!).sort());
        expect((await cli(key!, 'wrong')).code).toBe(1);
        expect(await owns(key!)).toEqual(aliases(key!).sort());
        expect(await cli(key!)).toEqual({
          code: 0,
          stdout: 'CAT03 synthetic ledger reconciliation COMMITTED_CLEANED',
          stderr: '',
        });
        expect(await owns(key!)).toEqual([key!]);
        expect(
          await storage.readVerified(
            key!,
            createHash('sha256').update(bytes).digest(),
            bytes.length,
          ),
        ).toEqual(bytes);
        expect(await cli(key!)).toEqual({
          code: 0,
          stdout: 'CAT03 synthetic ledger reconciliation NO_LEDGER',
          stderr: '',
        });
        const replay = await upload(full, path, 'synthetic-ledger-restart-001');
        expect(replay.status).toBe(202);
        expect(replay.body.data).toEqual(uploaded.body.data);
        // A truly unreferenced staged+linked original in this marked lab is
        // eligible for exact ownership-only recovery, never a generic sweep.
        const orphan = await storage.stage(bytes);
        await storage.commit(orphan);
        await storage.abandon(orphan);
        expect(await owns(orphan.key)).toEqual(aliases(orphan.key).sort());
        expect(await cli(orphan.key)).toEqual({
          code: 0,
          stdout: 'CAT03 synthetic ledger reconciliation ORPHAN_CLEANED',
          stderr: '',
        });
        expect(await owns(orphan.key)).toEqual([]);
        // A conflicting LEGACY reference is never mistaken for absence.
        const collision = await storage.stage(bytes);
        await storage.commit(collision);
        await storage.abandon(collision);
        const object = randomUUID(),
          version = randomUUID();
        await owner.query(
          "INSERT INTO file_object(id,owner_staff_user_id,display_name,visibility,state) VALUES($1,$2,'Synthetic collision','PRIVATE','ACTIVE')",
          [object, fullId],
        );
        await owner.query(
          "INSERT INTO file_version(id,file_object_id,number,storage_key,sha256,size_bytes,mime_type,original_filename,safety_state,created_by_user_id) VALUES($1,$2,1,$3,$4,$5,'application/pdf','synthetic-collision.pdf','SAFE',$6)",
          [
            version,
            object,
            collision.key,
            collision.sha256,
            collision.size,
            fullId,
          ],
        );
        expect(await cli(collision.key)).toEqual({
          code: 1,
          stdout: 'CAT03 synthetic ledger reconciliation RETAINED',
          stderr: '',
        });
        expect(await owns(collision.key)).toEqual(
          aliases(collision.key).sort(),
        );
        expect(
          await storage.readVerified(
            collision.key,
            collision.sha256,
            collision.size,
          ),
        ).toEqual(bytes);
        expect(
          await storage.readVerified(
            key!,
            createHash('sha256').update(bytes).digest(),
            bytes.length,
          ),
        ).toEqual(bytes);
        console.log(
          'CAT03 DOC-04 actual separate-process ledger recovery busy/exact commit/absent/collision PASS',
        );
      },
      180000,
    );
    it('actual session revocation denies the next typed staff request', async () => {
      await owner.query(
        "UPDATE staff_session SET revoked_at=clock_timestamp(),revocation_reason='LOGOUT' WHERE staff_user_id=$1 AND revoked_at IS NULL",
        [fullId],
      );
      expect(
        (
          await full.json(
            'GET',
            '/v2/staff/catalog/products/' + product + '/document-files',
          )
        ).status,
      ).toBe(401);
    });
  },
);
