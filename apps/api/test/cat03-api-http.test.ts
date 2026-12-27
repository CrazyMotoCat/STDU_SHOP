import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Redis } from 'ioredis';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApiApp } from '../src/app.factory.js';
import { IdentityCrypto } from '../src/identity/crypto.js';
const lab = process.env.CAT03_LAB_ID;
const enabled = process.env.CAT03_HTTP_TEST === '1';
const admitted = process.env.CAT03_HTTP_ADMITTED_TEST === '1';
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
function parts(source = 'TEST.1') {
  const form = new FormData();
  form.append(
    'file',
    new Blob([bytes], { type: 'application/pdf' }),
    'synthetic.pdf',
  );
  form.append('sourceKind', 'OWNED');
  form.append('sourceRef', source);
  form.append('publicationRightsRef', 'TEST.RIGHTS');
  return form;
}
async function upload(a: Agent, path: string, key: string, source = 'TEST.1') {
  const rsp = await a.request('POST', path, parts(source), {
    'Idempotency-Key': key,
    'X-CSRF-Token': await a.csrf(),
  });
  return {
    status: rsp.status,
    body: (await rsp.json()) as Json,
    headers: rsp.headers,
  };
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
      const floor = await owner.query(
        "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='public.file_object'::regclass AND conname='file_object_cat03_floor_check'",
      );
      if (!admitted) {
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
        // The admission-mode suite never changes the compatibility gate.
        // It requires a separately approved, already activated synthetic lab.
        expect(floor.rows).toHaveLength(0);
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
      'Stage B remains closed: upload creates no typed asset or audit SUCCESS, closed HEAD and strict JSON',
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
      },
      60000,
    );
    it.skipIf(!admitted)(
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
    it.skipIf(!admitted)(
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
    it.skipIf(!admitted)(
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
