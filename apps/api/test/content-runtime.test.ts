import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Agent,
  approval,
  arr,
  contentPublish,
  contentRead,
  contentWrite,
  createBody,
  cursor,
  data,
  epochMicros,
  exactKeys,
  http,
  makeDraft,
  nextCursor,
  obj,
  openLab,
  parseCursor,
  payload,
  publicContent,
  publicOnly,
  publish,
  publishBody,
  receipt,
  save,
  slug,
  source,
  staffPages,
  str,
  waitBlocked,
  withdraw,
  type Actor,
  type Kind,
  type Lab,
  type Obj,
  type Receipt,
  type Result,
} from './content-runtime.helpers.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const enabled = process.env.R1_018_RUNTIME_TEST === '1';

let lab: Lab;
let full: Actor;
let other: Actor;
let reader: Actor;
let editor: Actor;
let publisher: Actor;
let auditor: Actor;
let auditOnly: Actor;
let unrelated: Actor;
let writeOnly: Actor;
let publishOnly: Actor;
let forced: Actor;
const kinds: Kind[] = ['SERVICE', 'PANEL', 'ARTICLE', 'CASE'];

const page = (r: Receipt | string) =>
  staffPages + '/' + (typeof r === 'string' ? r : r.id);
const pub = (s: string) => publicContent + '/' + s;
const list = (kind: Kind, tail = '') => publicContent + '?kind=' + kind + tail;
const pathFor = (kind: Kind, s: string) =>
  '/' +
  {
    SERVICE: 'engineering',
    PANEL: 'panels',
    ARTICLE: 'articles',
    CASE: 'cases',
  }[kind] +
  '/' +
  s;
const operations = (r: Receipt, s: string) => [
  { method: 'GET', path: staffPages, body: undefined, required: [contentRead] },
  {
    method: 'POST',
    path: staffPages,
    body: createBody(s, payload('ARTICLE', s)),
    required: [contentRead, contentWrite],
  },
  { method: 'GET', path: page(r), body: undefined, required: [contentRead] },
  {
    method: 'PUT',
    path: page(r) + '/draft',
    body: {
      expectedVersion: r.version,
      payload: payload('ARTICLE', s),
      sourceReference: source(s),
    },
    required: [contentRead, contentWrite],
  },
  {
    method: 'GET',
    path: page(r) + '/preview?revisionId=' + r.latestRevisionId,
    body: undefined,
    required: [contentRead],
  },
  {
    method: 'POST',
    path: page(r) + '/publish',
    body: publishBody(r),
    required: [contentRead, contentPublish],
  },
  {
    method: 'POST',
    path: page(r) + '/withdraw',
    body: {
      expectedVersion: r.version,
      publishedRevisionId: r.latestRevisionId,
      reason: 'OWNER_REQUESTED',
    },
    required: [contentRead, contentPublish],
  },
];

async function publicDetail(s: string, p: Obj, markers: string[] = []) {
  const result = http(await lab.guest.request('GET', pub(s)), 200);
  expect(data(result)).toEqual({
    slug: s,
    canonicalPath: pathFor(str(p.kind) as Kind, s),
    content: p,
  });
  publicOnly(result, markers);
  return result;
}
async function absent(s: string, kind: Kind) {
  http(await lab.guest.request('GET', pub(s)), 404, 'NOT_FOUND');
  const result = http(
    await lab.guest.request('GET', list(kind, '&pageSize=100')),
    200,
  );
  expect(arr(result.body.data).map((item) => obj(item).slug)).not.toContain(s);
  publicOnly(result);
}
async function getDetail(actor: Actor, r: Receipt | string, tail = '') {
  return data(http(await actor.agent.request('GET', page(r) + tail), 200));
}
async function preview(actor: Actor, r: Receipt) {
  return data(
    http(
      await actor.agent.request(
        'GET',
        page(r) + '/preview?revisionId=' + r.currentDraftRevisionId,
      ),
      200,
    ),
  );
}
async function snapshot(r: Receipt) {
  const root = await lab.owner.query(
    'SELECT to_jsonb(p) AS value FROM content_page p WHERE id=$1::uuid',
    [r.id],
  );
  const revisions = await lab.owner.query(
    'SELECT to_jsonb(r) AS value FROM content_revision r WHERE page_id=$1::uuid ORDER BY revision_no',
    [r.id],
  );
  const decisions = await lab.owner.query(
    'SELECT to_jsonb(d) AS value FROM content_publication_decision d WHERE page_id=$1::uuid ORDER BY version',
    [r.id],
  );
  const success = await lab.owner.query(
    "SELECT action,request_id::text,changes FROM audit_event WHERE entity_type='ContentPage' AND entity_id=$1::uuid AND outcome='SUCCESS' ORDER BY occurred_at,id",
    [r.id],
  );
  return {
    root: root.rows,
    revisions: revisions.rows,
    decisions: decisions.rows,
    success: success.rows,
  };
}
async function assertNoCreate(s: string) {
  expect(
    (
      await lab.owner.query(
        'SELECT count(*)::int AS n FROM content_page WHERE slug=$1',
        [s],
      )
    ).rows[0].n,
  ).toBe(0);
}
function exactPublicSummary(s: string, p: Obj) {
  return {
    kind: p.kind,
    slug: s,
    canonicalPath: pathFor(str(p.kind) as Kind, s),
    title: p.title,
    description: p.description,
    sortOrder: p.sortOrder,
    ...(p.kind === 'SERVICE'
      ? { overviewIntro: p.overviewIntro, overviewBullets: p.overviewBullets }
      : {}),
  };
}

// These are explicit synthetic fixtures in an owner-provisioned disposable lab only.
// Nothing here is an initial-grant operation for a real deployment.
describe.skipIf(!enabled)(
  'R1-018 frozen real Nest HTTP and PostgreSQL runtime',
  () => {
    beforeAll(async () => {
      lab = await openLab();
      full = await lab.actor(
        [contentRead, contentWrite, contentPublish, 'audit.read'],
        'full',
      );
      other = await lab.actor(
        [contentRead, contentWrite, contentPublish],
        'other',
      );
      reader = await lab.actor([contentRead], 'reader');
      editor = await lab.actor([contentRead, contentWrite], 'editor');
      publisher = await lab.actor([contentRead, contentPublish], 'publisher');
      auditor = await lab.actor([contentRead, 'audit.read'], 'auditor');
      auditOnly = await lab.actor(['audit.read'], 'audit-only');
      unrelated = await lab.actor(
        [
          'staff.users.read',
          'staff.users.create',
          'staff.users.status.write',
          'staff.sessions.revoke',
          'staff.roles.read',
          'staff.roles.write',
          'staff.roles.permissions.write',
          'staff.roles.assign',
          'sellers.read',
          'sellers.write',
          'files.metadata.read',
          'catalog.products.read',
          'catalog.products.write',
          'catalog.products.publish',
        ],
        'admin',
      );
      writeOnly = await lab.actor([contentWrite], 'write-only');
      publishOnly = await lab.actor([contentPublish], 'publish-only');
      forced = await lab.actor(
        [contentRead, contentWrite, contentPublish],
        'forced',
        true,
      );
    });
    afterAll(async () => {
      await lab?.close();
    });

    it('C18-06: actual auth cookies, all seven staff operations and permission intersections, Origin/CSRF, revoked and forced sessions', async () => {
      for (const kind of kinds) {
        const empty = http(await lab.guest.request('GET', list(kind)), 200);
        expect(empty.body.data).toEqual([]);
        expect(obj(empty.body.meta).nextCursor).toBeNull();
      }
      const s = slug('acl');
      const r = await makeDraft(full, s, payload('ARTICLE', 'acl'));
      const reqs = operations(r, slug('forbidden'));
      for (const op of reqs) {
        http(
          await lab.guest.request(op.method, op.path, op.body),
          401,
          'AUTH_REQUIRED',
        );
        for (const actor of [unrelated, writeOnly, publishOnly]) {
          const denied =
            op.method === 'GET'
              ? await actor.agent.request(op.method, op.path)
              : await actor.agent.write(op.method, op.path, op.body);
          http(denied, 403, 'FORBIDDEN');
        }
      }
      for (const op of reqs.filter((o) => o.method !== 'GET'))
        http(
          await reader.agent.write(op.method, op.path, op.body),
          403,
          'FORBIDDEN',
        );
      for (const op of reqs.filter((o) => o.required.includes(contentPublish)))
        http(
          await editor.agent.write(op.method, op.path, op.body),
          403,
          'FORBIDDEN',
        );
      for (const op of reqs.filter((o) => o.required.includes(contentWrite)))
        http(
          await publisher.agent.write(op.method, op.path, op.body),
          403,
          'FORBIDDEN',
        );
      http(await reader.agent.request('GET', staffPages), 200);
      expect((await getDetail(reader, r)).id).toBe(r.id);
      expect((await preview(reader, r)).draftRevisionId).toBe(
        r.latestRevisionId,
      );
      for (const actor of [reader, auditOnly]) {
        http(
          await actor.agent.request('GET', page(r) + '?history=AUDIT'),
          403,
          'FORBIDDEN',
        );
        http(
          await actor.agent.request(
            'GET',
            page(randomUUID()) + '?history=AUDIT',
          ),
          403,
          'FORBIDDEN',
        );
      }
      expect(
        obj((await getDetail(auditor, r, '?history=AUDIT')).history).kind,
      ).toBe('AUDIT');
      http(
        await forced.agent.request('GET', page(r)),
        403,
        'PASSWORD_CHANGE_REQUIRED',
      );

      const csrf = await editor.agent.csrf();
      const deniedCreate = createBody(
        slug('bad-origin'),
        payload('ARTICLE', 'acl'),
      );
      http(
        await editor.agent.request('POST', staffPages, deniedCreate),
        403,
        'CSRF_INVALID',
      );
      http(
        await editor.agent.request('POST', staffPages, deniedCreate, {
          csrf,
          origin: 'https://example.invalid',
        }),
        403,
        'ORIGIN_FORBIDDEN',
      );
      http(
        await editor.agent.request('POST', staffPages, deniedCreate, {
          csrf,
          origin: null,
        }),
        403,
        'ORIGIN_FORBIDDEN',
      );
      await assertNoCreate(deniedCreate.slug);

      const revoked = await lab.actor([contentRead, contentWrite], 'revoked');
      const replay = new Agent(revoked.agent.baseUrl);
      replay.importCookieHeader(revoked.agent.cookieHeader());
      expect(
        (await revoked.agent.write('POST', '/v1/staff/auth/logout', {})).status,
      ).toBe(200);
      http(await replay.request('GET', page(r)), 401, 'AUTH_REQUIRED');
      // Read+write can save; read+publish can decide precisely that draft.
      const d = await save(editor, r, payload('ARTICLE', 'acl saved'));
      const p = await publish(publisher, d);
      expect(p.state).toBe('PUBLISHED');
      await absent(s + '-missing', 'ARTICLE');
      await withdraw(publisher, p);
      const sameSlug = slug('identical');
      const samePayload = payload('ARTICLE', sameSlug);
      const first = await makeDraft(
        editor,
        sameSlug,
        samePayload,
        source(sameSlug),
      );
      const second = await save(editor, first, samePayload, source(sameSlug));
      expect(second).toMatchObject({
        version: 2,
        latestRevisionNo: 2,
        state: 'DRAFT_ONLY',
      });
      expect(second.latestRevisionId).not.toBe(first.latestRevisionId);
      const changes = await lab.owner.query(
        "SELECT changes FROM audit_event WHERE entity_id=$1::uuid AND action='content.draft.saved' AND outcome='SUCCESS'",
        [second.id],
      );
      expect(changes.rowCount).toBe(1);
      expect(obj(changes.rows[0].changes).changedFields).toEqual([]);
    });

    it('C18-07/08: strict slug, DTO/errors, nested and escaped duplicate keys, numeric grammar, exact body and JSONB limits', async () => {
      const csrf = await editor.agent.csrf();
      const submit = (body: unknown) =>
        editor.agent.request('POST', staffPages, body, { csrf });
      for (const invalid of [
        'catalog',
        'design',
        'Uppercase',
        'bad_slug',
        'a'.repeat(121),
      ]) {
        http(
          await submit(createBody(invalid, payload('ARTICLE', 'invalid'))),
          400,
          'VALIDATION_ERROR',
        );
        http(await lab.guest.request('GET', pub(invalid)), 404, 'NOT_FOUND');
      }
      const s = slug('dto');
      const p = payload('SERVICE', 'dto');
      const invalidPayloads = [
        { ...p, unexpected: 'qa-private-marker' },
        { ...p, title: '<script>qa-private-marker</script>' },
        { ...p, title: 'https://example.invalid/qa-private-marker' },
        { ...p, title: 'x\u0000y' },
        { ...p, title: '\ud800' },
        { ...p, title: '😀'.repeat(161) },
        {
          ...p,
          items: [{ title: 'x', description: 'y', extra: 'qa-private-marker' }],
        },
        { ...p, sortOrder: '1' },
        { ...p, sortOrder: 1.1 },
        { ...p, overviewBullets: Array.from({ length: 13 }, () => 'x') },
        { ...p, kind: 'PANEL' },
        {
          ...payload('PANEL', 'bad'),
          bom: [
            {
              name: 'x',
              quantity: '1',
              unit: 'шт',
              reference: { kind: 'PART_NUMBER', partNumber: 'test' },
            },
          ],
        },
        {
          ...payload('PANEL', 'bad'),
          panelMode: 'STANDARD',
          bom: [
            {
              name: 'x',
              quantity: '1.0',
              unit: 'шт',
              reference: { kind: 'PART_NUMBER', partNumber: 'test' },
            },
          ],
        },
        {
          ...payload('PANEL', 'bad'),
          panelMode: 'STANDARD',
          bom: [
            {
              name: 'x',
              quantity: '0',
              unit: 'шт',
              reference: { kind: 'PRODUCT', productSlug: 'test' },
            },
          ],
        },
        {
          ...payload('PANEL', 'bad'),
          panelMode: 'STANDARD',
          bom: [
            {
              name: 'x',
              quantity: '1',
              unit: 'шт',
              reference: {
                kind: 'PRODUCT',
                productSlug: 'test',
                partNumber: 'test',
              },
            },
          ],
        },
      ];
      for (const invalid of invalidPayloads) {
        const result = http(
          await submit(createBody(s, invalid)),
          400,
          'VALIDATION_ERROR',
        );
        expect(JSON.stringify(result.body)).not.toContain('qa-private-marker');
      }
      await assertNoCreate(s);
      const raw = JSON.stringify(createBody(s, p));
      const sendRaw = (
        value: string | Uint8Array,
        contentType = 'application/json',
        encoding?: string,
      ) =>
        editor.agent.request('POST', staffPages, undefined, {
          csrf,
          raw: value,
          contentType,
          encoding,
        });
      http(
        await sendRaw(
          raw.replace('"sortOrder":1', '"sortOrder":1.00000000000000001'),
        ),
        400,
        'VALIDATION_ERROR',
      );
      http(
        await sendRaw(
          raw.replace(
            '"payload":{',
            '"payload":{"__proto__":{"title":"qa-private-marker"},',
          ),
        ),
        400,
        'VALIDATION_ERROR',
      );
      http(
        await sendRaw(raw, 'application/json; charset=iso-8859-1'),
        415,
        'UNSUPPORTED_MEDIA_TYPE',
      );
      http(
        await sendRaw(Uint8Array.from([1, 2, 3]), 'application/json', 'gzip'),
        400,
        'VALIDATION_ERROR',
      );
      http(
        await sendRaw(raw.replace('"title":', '"title":"duplicate","title":')),
        400,
        'VALIDATION_ERROR',
      );
      http(
        await sendRaw(
          raw.replace('"title":', '"title":"duplicate","\\u0074itle":'),
        ),
        400,
        'VALIDATION_ERROR',
      );
      http(
        await sendRaw(
          raw.replace(
            '"description":"Тестовое описание раздела"',
            '"description":"duplicate","description":"Тестовое описание раздела"',
          ),
        ),
        400,
        'VALIDATION_ERROR',
      );
      http(await sendRaw(raw, 'text/plain'), 415, 'UNSUPPORTED_MEDIA_TYPE');
      http(
        await sendRaw(raw, 'application/json', 'qa-unsupported'),
        415,
        'UNSUPPORTED_MEDIA_TYPE',
      );
      http(
        await sendRaw(Uint8Array.from([0x7b, 0x22, 0xc3, 0x28, 0x22, 0x7d])),
        400,
        'VALIDATION_ERROR',
      );
      const pad = (text: string, length: number) =>
        text + ' '.repeat(length - Buffer.byteLength(text, 'utf8'));
      http(await sendRaw(pad(raw, 131073)), 413, 'FILE_TOO_LARGE');
      http(
        await sendRaw(gzipSync(pad(raw, 131073)), 'application/json', 'gzip'),
        413,
        'FILE_TOO_LARGE',
      );
      await assertNoCreate(s);
      const accepted = receipt(await sendRaw(pad(raw, 131072)), 201);
      expect(accepted.state).toBe('DRAFT_ONLY');
      const gzipText = JSON.stringify(createBody(slug('gzip-limit'), p));
      receipt(
        await sendRaw(
          gzipSync(pad(gzipText, 131072)),
          'application/json',
          'gzip',
        ),
        201,
      );

      for (const token of ['1.0', '1e0']) {
        const numericSlug = slug('numeric');
        const body = JSON.stringify(createBody(numericSlug, p)).replace(
          '"sortOrder":1',
          '"sortOrder":' + token,
        );
        receipt(await sendRaw(body), 201);
      }

      // Exact JSONB size, independently computed by PostgreSQL; every individual
      // scalar/list field remains within OpenAPI bounds. No oversized raw body.
      const big = payload('SERVICE', 'size');
      big.title = 'x';
      big.description = 'x';
      big.overviewIntro = 'x';
      big.items = Array.from({ length: 16 }, () => ({
        title: 'x',
        description: 'x',
      }));
      for (const field of ['inputs', 'options', 'documents', 'overviewBullets'])
        big[field] = Array.from({ length: 12 }, () => 'x');
      const slots: {
        get: () => string;
        set: (value: string) => void;
        max: number;
      }[] = [];
      for (const [field, max] of [
        ['title', 160],
        ['description', 500],
        ['overviewIntro', 500],
      ] as const)
        slots.push({
          get: () => str(big[field]),
          set: (value) => {
            big[field] = value;
          },
          max,
        });
      for (const item of arr(big.items)) {
        const section = obj(item);
        for (const [field, max] of [
          ['title', 160],
          ['description', 1000],
        ] as const)
          slots.push({
            get: () => str(section[field]),
            set: (value) => {
              section[field] = value;
            },
            max,
          });
      }
      for (const field of [
        'inputs',
        'options',
        'documents',
        'overviewBullets',
      ]) {
        const rows = arr(big[field]);
        for (let i = 0; i < rows.length; i++)
          slots.push({
            get: () => str(rows[i]),
            set: (value) => {
              rows[i] = value;
            },
            max: 300,
          });
      }
      const size = async () =>
        (
          await lab.owner.query(
            'SELECT octet_length($1::jsonb::text)::int AS n',
            [JSON.stringify(big)],
          )
        ).rows[0].n as number;
      let remaining = 65536 - (await size());
      for (const slot of slots) {
        const count = Math.min(
          slot.max - Array.from(slot.get()).length,
          Math.floor(remaining / 3),
        );
        slot.set(slot.get() + '界'.repeat(count));
        remaining -= count * 3;
        const ascii = Math.min(
          remaining,
          slot.max - Array.from(slot.get()).length,
        );
        // Use ASCII only for the last 0..2 bytes, preserving available 3-byte capacity.
        if (remaining < 3) {
          slot.set(slot.get() + 'x'.repeat(ascii));
          remaining -= ascii;
        }
        if (!remaining) break;
      }
      expect(remaining).toBe(0);
      expect(await size()).toBe(65536);
      receipt(await submit(createBody(slug('size-ok'), big)), 201);
      const adjustable = slots.find(
        (slot) => Array.from(slot.get()).length < slot.max,
      );
      if (!adjustable)
        throw new Error('Missing adjustable JSONB boundary slot');
      adjustable.set(adjustable.get() + 'x');
      expect(await size()).toBe(65537);
      const overSlug = slug('size-over');
      http(await submit(createBody(overSlug, big)), 400, 'VALIDATION_ERROR');
      await assertNoCreate(overSlug);
      for (const query of [
        'kind=ARTICLE&kind=CASE',
        'kind=ARTICLE&unknown=1',
        'kind=ARTICLE&pageSize=0',
        'kind=ARTICLE&pageSize=101',
        'kind=ARTICLE&pageSize=01',
        'kind=ARTICLE&pageSize=1e0',
        'kind=UNKNOWN',
        'pageSize=1',
      ])
        http(
          await lab.guest.request('GET', publicContent + '?' + query),
          400,
          'VALIDATION_ERROR',
        );
      http(
        await lab.guest.request('GET', pub(s) + '?preview=1'),
        400,
        'VALIDATION_ERROR',
      );
    });

    it('C18-09/10/12/16: all four template lifecycles, saved preview, immutable published pointer, withdrawal, old draft unavailable, audience separation', async () => {
      for (const kind of kinds) {
        const s = slug(kind.toLowerCase());
        const original = payload(kind, s);
        const ref = source(s);
        const proof = approval(s);
        const blank = { ...original, title: '', description: '' };
        let r = await makeDraft(editor, s, blank, null);
        await absent(s, kind);
        const before = await preview(publisher, r);
        expect(before).toMatchObject({
          readyForReview: false,
          draftRevisionId: r.latestRevisionId,
          version: r.version,
        });
        expect(arr(before.issues).length).toBeGreaterThan(0);
        http(
          await publisher.agent.write(
            'POST',
            page(r) + '/publish',
            publishBody(r, proof),
          ),
          409,
          'PUBLICATION_NOT_READY',
        );
        r = await save(editor, r, original, ref);
        expect(r).toMatchObject({
          state: 'DRAFT_ONLY',
          version: 2,
          latestRevisionNo: 2,
        });
        const firstRevision = r.latestRevisionId;
        const saved = await preview(publisher, r);
        expect(saved).toMatchObject({
          readyForReview: true,
          draftRevisionId: firstRevision,
          version: r.version,
          content: original,
          canonicalPath: pathFor(kind, s),
        });
        expect(saved.issues).toEqual([]);
        // Explicit correct malformed-vs-not-ready-vs-stale precedence.
        const wrongConfirmation = {
          ...publishBody(r, proof),
          confirmFactsAndRights: false,
        };
        http(
          await publisher.agent.write(
            'POST',
            page(r) + '/publish',
            wrongConfirmation,
          ),
          400,
          'VALIDATION_ERROR',
        );
        http(
          await publisher.agent.write('POST', page(r) + '/publish', {
            ...publishBody(r, proof),
            engineeringApprovalReference: 'not-standard',
          }),
          400,
          'VALIDATION_ERROR',
        );
        http(
          await publisher.agent.write('POST', page(r) + '/publish', {
            ...publishBody(r, proof),
            expectedVersion: r.version - 1,
            draftRevisionId: randomUUID(),
          }),
          409,
          'VERSION_CONFLICT',
        );
        r = await publish(publisher, r, proof);
        expect(r).toMatchObject({
          state: 'PUBLISHED',
          version: 3,
          currentDraftRevisionId: null,
          publishedRevisionId: firstRevision,
          latestRevisionId: firstRevision,
        });
        await publicDetail(s, original, [ref, proof, r.id, firstRevision]);
        // The encoded alias targets the actual published slug, not an unknown page.
        http(
          await lab.guest.request('GET', publicContent + '/%71' + s.slice(1)),
          404,
          'NOT_FOUND',
        );
        http(
          await lab.guest.request('GET', publicContent + '/' + s + '%2fhidden'),
          404,
          'NOT_FOUND',
        );

        const sameWithStaffCookie = http(
          await full.agent.request('GET', pub(s)),
          200,
        );
        expect(data(sameWithStaffCookie)).toEqual({
          slug: s,
          canonicalPath: pathFor(kind, s),
          content: original,
        });
        publicOnly(sameWithStaffCookie, [ref, proof, r.id, firstRevision]);
        const summaryList = http(
          await lab.guest.request('GET', list(kind, '&pageSize=100')),
          200,
        );
        expect(arr(summaryList.body.data)).toContainEqual(
          exactPublicSummary(s, original),
        );
        publicOnly(summaryList, [ref, proof, r.id, firstRevision]);

        const changed = {
          ...original,
          title: 'Синтетическое изменение ' + s,
          sortOrder: 9,
          seoTitle: 'Тест SEO',
          seoDescription: 'Описание SEO',
        };
        r = await save(editor, r, changed, source(s + '-second'));
        expect(r).toMatchObject({
          state: 'PUBLISHED_WITH_DRAFT',
          version: 4,
          latestRevisionNo: 3,
          publishedRevisionId: firstRevision,
        });
        expect(r.latestRevisionId).not.toBe(firstRevision);
        expect((await preview(publisher, r)).content).toEqual(changed);
        await publicDetail(s, original, [str(changed.title), 'Тест SEO']);
        const detail = await getDetail(reader, r);
        expect(obj(detail.latestRevision).payload).toEqual(changed);
        expect(obj(detail.publishedRevision).payload).toEqual(original);
        expect(JSON.stringify(detail)).not.toContain(proof);
        http(
          await reader.agent.request('GET', page(r) + '?history=AUDIT'),
          403,
          'FORBIDDEN',
        );
        const audit = obj(
          (await getDetail(auditor, r, '?history=AUDIT')).history,
        );
        const successfulPublish = arr(audit.items)
          .map(obj)
          .find(
            (event) =>
              event.action === 'content.page.published' &&
              event.outcome === 'SUCCESS',
          );
        expect(successfulPublish).toBeDefined();
        expect(obj(successfulPublish).attestation).toMatchObject({
          action: 'PUBLISH',
          revisionId: firstRevision,
          version: 3,
          ownerApprovalReference: proof,
          confirmedFactsAndRights: true,
        });
        expect(JSON.stringify(obj(successfulPublish).changes)).not.toContain(
          proof,
        );
        const oldDraftId = r.latestRevisionId;
        r = await withdraw(publisher, r);
        expect(r).toMatchObject({
          state: 'WITHDRAWN',
          version: 5,
          currentDraftRevisionId: null,
          publishedRevisionId: null,
          latestRevisionId: oldDraftId,
        });
        await absent(s, kind);
        http(
          await publisher.agent.request(
            'GET',
            page(r) + '/preview?revisionId=' + oldDraftId,
          ),
          409,
          'INVALID_STATE_TRANSITION',
        );
        http(
          await publisher.agent.write('POST', page(r) + '/publish', {
            expectedVersion: r.version,
            draftRevisionId: oldDraftId,
            ownerApprovalReference: proof,
            confirmFactsAndRights: true,
            engineeringApprovalReference: null,
          }),
          409,
          'INVALID_STATE_TRANSITION',
        );
        r = await save(editor, r, changed, source(s + '-fresh'));
        expect(r.state).toBe('WITHDRAWN_WITH_DRAFT');
        http(
          await publisher.agent.write('POST', page(r) + '/publish', {
            ...publishBody(r, proof),
            draftRevisionId: oldDraftId,
          }),
          409,
          'VERSION_CONFLICT',
        );
        r = await publish(publisher, r, proof + '-fresh');
        expect(r).toMatchObject({
          state: 'PUBLISHED',
          version: 7,
          latestRevisionNo: 4,
          publishedRevisionId: r.latestRevisionId,
        });
        await publicDetail(s, changed);
        const rows = await lab.owner.query(
          'SELECT revision_no FROM content_revision WHERE page_id=$1::uuid ORDER BY revision_no',
          [r.id],
        );
        expect(rows.rows.map((row) => row.revision_no)).toEqual([1, 2, 3, 4]);
        http(
          await editor.agent.write(
            'POST',
            staffPages,
            createBody(s, payload(kind === 'ARTICLE' ? 'CASE' : 'ARTICLE', s)),
          ),
          409,
          'SLUG_CONFLICT',
        );
        await withdraw(publisher, r);
      }
    });

    it('C18-11: four real concurrent HTTP CAS pairs blocked at PostgreSQL page root; exactly one commit', async () => {
      for (const pair of [
        ['publish', 'publish'],
        ['save', 'save'],
        ['save', 'publish'],
        ['withdraw', 'publish'],
      ] as const) {
        const label = pair.join('-');
        let r = await makeDraft(full, slug(label), payload('ARTICLE', label));
        if (pair[0] === 'withdraw') {
          r = await publish(full, r);
          r = await save(full, r, payload('ARTICLE', label + ' second'));
        }
        const before = await snapshot(r);
        const aToken = await full.agent.csrf();
        const bToken = await other.agent.csrf();
        const blocker = await lab.connect('cas-blocker-' + label);
        const observer = await lab.connect('cas-observer-' + label);
        const requests: Promise<Result>[] = [];
        const send = (
          actor: Actor,
          token: string,
          operation: (typeof pair)[number],
          index: number,
        ) => {
          if (operation === 'save')
            return actor.agent.request(
              'PUT',
              page(r) + '/draft',
              {
                expectedVersion: r.version,
                payload: payload('ARTICLE', label + ' writer ' + index),
                sourceReference: source(r.id),
              },
              { csrf: token },
            );
          if (operation === 'withdraw')
            return actor.agent.request(
              'POST',
              page(r) + '/withdraw',
              {
                expectedVersion: r.version,
                publishedRevisionId: r.publishedRevisionId,
                reason: 'OWNER_REQUESTED',
              },
              { csrf: token },
            );
          return actor.agent.request(
            'POST',
            page(r) + '/publish',
            publishBody(r),
            { csrf: token },
          );
        };
        try {
          await blocker.query('BEGIN');
          await blocker.query(
            'SELECT id FROM content_page WHERE id=$1::uuid FOR UPDATE',
            [r.id],
          );
          const pid = Number(
            (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
          );
          requests.push(send(full, aToken, pair[0], 0));
          const firstPid = (
            await waitBlocked(observer, pid, 'content_page')
          )[0]!;
          requests.push(send(other, bToken, pair[1], 1));
          const deadline = Date.now() + 4000;
          let observed = false;
          // Second writer may be queued behind the first rather than the owner.
          while (Date.now() < deadline) {
            const rows = await observer.query(
              "SELECT pid FROM pg_stat_activity WHERE usename='stdu_runtime' AND wait_event_type='Lock' AND pid<>$1 AND (pg_blocking_pids(pid) @> ARRAY[$2::int] OR pg_blocking_pids(pid) @> ARRAY[$1::int]) AND query ILIKE '%content_page%'",
              [firstPid, pid],
            );
            if (rows.rowCount) {
              observed = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          expect(
            observed,
            'second real HTTP writer was blocked: ' + label,
          ).toBe(true);
          await blocker.query('COMMIT');
          const results = await Promise.all(requests);
          expect(results.map((result) => result.status).sort()).toEqual([
            200, 409,
          ]);
          const winner = results.findIndex((result) => result.status === 200);
          const operation = pair[winner]!;
          const done = receipt(results[winner]!);
          http(results[1 - winner]!, 409, 'VERSION_CONFLICT');
          expect(done.version).toBe(r.version + 1);
          const persisted = await snapshot(r);
          expect(persisted.success).toHaveLength(before.success.length + 1);
          if (operation === 'save') {
            expect(done.latestRevisionNo).toBe(r.latestRevisionNo + 1);
            expect(done.currentDraftRevisionId).toBe(done.latestRevisionId);
            expect(done.publishedRevisionId).toBe(r.publishedRevisionId);
            expect(persisted.revisions).toHaveLength(
              before.revisions.length + 1,
            );
            expect(persisted.decisions).toHaveLength(before.decisions.length);
          } else {
            expect(done.latestRevisionNo).toBe(r.latestRevisionNo);
            expect(done.currentDraftRevisionId).toBeNull();
            expect(done.publishedRevisionId).toBe(
              operation === 'publish' ? r.latestRevisionId : null,
            );
            expect(persisted.revisions).toHaveLength(before.revisions.length);
            expect(persisted.decisions).toHaveLength(
              before.decisions.length + 1,
            );
          }
          expect(
            persisted.success.filter(
              (event) =>
                event.request_id ===
                results[winner]!.headers.get('x-request-id'),
            ),
          ).toHaveLength(1);
        } finally {
          await blocker.query('ROLLBACK').catch(() => undefined);
          await Promise.allSettled(requests);
        }
      }
    });

    it('C18-11: already-guarded request denied after real permission change during page lock wait', async () => {
      const r = await makeDraft(
        full,
        slug('revoke-race'),
        payload('ARTICLE', 'revocation'),
      );
      const victim = await lab.actor(
        [contentRead, contentPublish],
        'revoke-race',
      );
      const token = await victim.agent.csrf();
      const before = await snapshot(r);
      const blocker = await lab.connect('revoke-blocker');
      const observer = await lab.connect('revoke-observer');
      let request: Promise<Result> | undefined;
      try {
        await blocker.query('BEGIN');
        await blocker.query(
          'SELECT id FROM content_page WHERE id=$1::uuid FOR UPDATE',
          [r.id],
        );
        const pid = Number(
          (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
        );
        request = victim.agent.request(
          'POST',
          page(r) + '/publish',
          publishBody(r),
          { csrf: token },
        );
        await waitBlocked(observer, pid, 'content_page');
        // Explicit owner-fixture privilege revocation, in this disposable lab
        // only, after the actual guarded transaction has begun. Normal role
        // management takes the actor lock and may serialize behind the writer;
        // this fault injection isolates final effective-rights revalidation.
        await lab.owner.query('BEGIN');
        try {
          await lab.owner.query("SET LOCAL statement_timeout='5s'");
          const removed = await lab.owner.query(
            'DELETE FROM role_permission rp USING permission p WHERE rp.role_id=$1::uuid AND rp.permission_id=p.id AND p.code=$2',
            [victim.roleId, contentPublish],
          );
          expect(removed.rowCount).toBe(1);
          await lab.owner.query('COMMIT');
        } catch (error) {
          await lab.owner.query('ROLLBACK');
          throw error;
        }
        await blocker.query('COMMIT');
        http(await request, 403, 'FORBIDDEN');
        expect(await snapshot(r)).toEqual(before);
      } finally {
        await blocker.query('ROLLBACK').catch(() => undefined);
        if (request) await Promise.allSettled([request]);
      }
    });

    it('C18-11-TZ: real expiry after page and final audit lock waits; verify actual DB epoch and full rollback', async () => {
      for (const position of ['page', 'audit'] as const) {
        const s = slug('expiry-' + position);
        const r = await makeDraft(full, s, payload('ARTICLE', s));
        const victim = await lab.actor(
          [contentRead, contentPublish],
          'expiry-' + position,
        );
        const token = await victim.agent.csrf();
        const before = await snapshot(r);
        const blocker = await lab.connect('expiry-' + position);
        const observer = await lab.connect('expiry-observer-' + position);
        const auditTrigger = 'r1_018_qa_hold_audit';
        let request: Promise<Result> | undefined;
        try {
          if (position === 'audit') {
            // On this guarded disposable lab only: block the exact successful event
            // after application writes. No source instrumentation, lock/clock mocks.
            await lab.owner
              .query(`CREATE FUNCTION r1_018_test_guard.${auditTrigger}() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$ BEGIN
            IF NEW.action='content.page.published' AND NEW.outcome='SUCCESS' AND NEW.entity_id='${r.id}'::uuid THEN
              PERFORM pg_advisory_xact_lock(180018, 4114);
            END IF;
            RETURN NEW; END $fn$`);
            await lab.owner.query(
              `CREATE TRIGGER ${auditTrigger} BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION r1_018_test_guard.${auditTrigger}()`,
            );
          }
          await blocker.query('BEGIN');
          if (position === 'page')
            await blocker.query(
              'SELECT id FROM content_page WHERE id=$1::uuid FOR UPDATE',
              [r.id],
            );
          else await blocker.query('SELECT pg_advisory_xact_lock(180018,4114)');
          const pid = Number(
            (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
          );
          const expiry = await lab.owner.query(
            "UPDATE staff_session SET absolute_expires_at=clock_timestamp()+interval '6 seconds' WHERE staff_user_id=$1::uuid AND revoked_at IS NULL RETURNING id::text,(extract(epoch FROM absolute_expires_at)*1000000)::bigint::text AS epoch",
            [victim.id],
          );
          expect(expiry.rowCount).toBe(1);
          const deadline = str(expiry.rows[0].epoch);
          const observed = await lab.owner.query(
            'SELECT (extract(epoch FROM absolute_expires_at)*1000000)::bigint::text AS epoch, absolute_expires_at > clock_timestamp() AS live FROM staff_session WHERE id=$1::uuid',
            [expiry.rows[0].id],
          );
          expect(observed.rows[0]).toEqual({ epoch: deadline, live: true });
          request = victim.agent.request(
            'POST',
            page(r) + '/publish',
            publishBody(r),
            { csrf: token },
          );
          await waitBlocked(
            observer,
            pid,
            position === 'page' ? 'content_page' : 'audit_event',
          );
          const liveAtBlock = await observer.query(
            'SELECT clock_timestamp() < absolute_expires_at AS live FROM staff_session WHERE id=$1::uuid',
            [expiry.rows[0].id],
          );
          expect(liveAtBlock.rows[0].live).toBe(true);
          const wallDeadline = Date.now() + 12000;
          let actual = '';
          while (Date.now() < wallDeadline) {
            const time = await observer.query(
              'SELECT (extract(epoch FROM clock_timestamp())*1000000)::bigint::text AS epoch',
            );
            actual = str(time.rows[0].epoch);
            if (BigInt(actual) > BigInt(deadline)) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          expect(BigInt(actual)).toBeGreaterThan(BigInt(deadline));
          await blocker.query('COMMIT');
          http(await request, 401, 'AUTH_REQUIRED');
          expect(await snapshot(r)).toEqual(before);
          await absent(s, 'ARTICLE');
          console.info('C18-11-TZ real lock/expiry rollback', {
            zone: lab.zone,
            position,
            expiryEpochMicros: deadline,
            releaseEpochMicros: actual,
          });
        } finally {
          await blocker.query('ROLLBACK').catch(() => undefined);
          if (request) await Promise.allSettled([request]);
          if (position === 'audit') {
            await lab.owner.query(
              'DROP TRIGGER IF EXISTS ' + auditTrigger + ' ON audit_event',
            );
            await lab.owner.query(
              'DROP FUNCTION IF EXISTS r1_018_test_guard.' +
                auditTrigger +
                '()',
            );
          }
        }
      }
    });

    it('C18-11: forced actual audit INSERT failure rolls back create/save/publish/withdraw independently', async () => {
      const r = await makeDraft(
        full,
        slug('audit-failure'),
        payload('ARTICLE', 'audit failure'),
      );
      const createSlug = slug('audit-failure-create');
      const trigger = 'r1_018_qa_fail_audit';
      const invoke = async (
        command: string,
        request: () => Promise<Result>,
        before?: Awaited<ReturnType<typeof snapshot>>,
      ) => {
        await lab.owner
          .query(`CREATE FUNCTION r1_018_test_guard.${trigger}() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$ BEGIN
        IF NEW.action='${command}' AND NEW.outcome='SUCCESS' AND NEW.actor_user_id='${full.id}'::uuid THEN RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE'; END IF;
        RETURN NEW; END $fn$`);
        try {
          await lab.owner.query(
            `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION r1_018_test_guard.${trigger}()`,
          );
          http(await request(), 503, 'AUDIT_UNAVAILABLE');
          if (before) expect(await snapshot(r)).toEqual(before);
          else await assertNoCreate(createSlug);
        } finally {
          await lab.owner.query(
            'DROP TRIGGER IF EXISTS ' + trigger + ' ON audit_event',
          );
          await lab.owner.query(
            'DROP FUNCTION IF EXISTS r1_018_test_guard.' + trigger + '()',
          );
        }
      };
      await invoke('content.page.created', () =>
        full.agent.write(
          'POST',
          staffPages,
          createBody(createSlug, payload('ARTICLE', 'audit failure create')),
        ),
      );
      await invoke(
        'content.draft.saved',
        () =>
          full.agent.write('PUT', page(r) + '/draft', {
            expectedVersion: r.version,
            payload: payload('ARTICLE', 'audit failure save'),
            sourceReference: source(r.id),
          }),
        await snapshot(r),
      );
      await invoke(
        'content.page.published',
        () => full.agent.write('POST', page(r) + '/publish', publishBody(r)),
        await snapshot(r),
      );
      const published = await publish(full, r);
      await invoke(
        'content.page.withdrawn',
        () =>
          full.agent.write('POST', page(r) + '/withdraw', {
            expectedVersion: published.version,
            publishedRevisionId: published.publishedRevisionId,
            reason: 'OWNER_REQUESTED',
          }),
        await snapshot(r),
      );
      expect((await getDetail(reader, r)).state).toBe('PUBLISHED');
    });

    it('C18-13: standard panel uses current public catalog visibility, explicit engineering proof, archived product unavailable without slug leakage', async () => {
      const catalog = await lab.actor(
        [
          'catalog.references.read',
          'catalog.products.read',
          'catalog.products.write',
          'catalog.products.submit',
          'catalog.products.publish',
          'catalog.products.archive',
          'catalog.categories.write',
        ],
        'catalog',
      );
      const cs = slug('category');
      const cat = await catalog.agent.write(
        'POST',
        '/v1/staff/catalog/categories',
        { slug: cs, name: 'Синтетическая категория' },
      );
      expect(cat.status).toBe(201);
      const productSlug = slug('bom-target');
      let product = await catalog.agent.write(
        'POST',
        '/v1/staff/catalog/products',
        {
          slug: productSlug,
          categoryId: data(cat).id,
          displayName: 'Синтетический компонент',
          manufacturerName: 'Fixture',
          originalPartNumber: 'QA-' + productSlug,
        },
      );
      expect(product.status).toBe(201);
      const id = str(data(product).id);
      const s = slug('standard-panel');
      const panel = {
        ...payload('PANEL', s),
        panelMode: 'STANDARD',
        bom: [
          {
            name: 'Тестовый компонент',
            quantity: '2.5',
            unit: 'шт',
            reference: { kind: 'PRODUCT', productSlug },
          },
        ],
      };
      let r = await makeDraft(editor, s, panel);
      const hidden = await preview(publisher, r);
      expect(obj(arr(obj(hidden.content).bom)[0]).reference).toEqual({
        kind: 'UNAVAILABLE',
      });
      expect(hidden.readyForReview).toBe(false);
      http(
        await publisher.agent.write(
          'POST',
          page(r) + '/publish',
          publishBody(r, approval(s), 'qa-engineering'),
        ),
        409,
        'PUBLICATION_NOT_READY',
      );
      const submit = await catalog.agent.write(
        'POST',
        '/v1/staff/catalog/products/' + id + '/submit',
        { expectedVersion: data(product).version },
      );
      expect(submit.status).toBe(200);
      product = await catalog.agent.request(
        'GET',
        '/v1/staff/catalog/products/' + id,
      );
      expect(product.status).toBe(200);
      const reviewed = await catalog.agent.write(
        'POST',
        '/v1/staff/catalog/products/' + id + '/review',
        {
          expectedVersion: data(product).version,
          revisionId: data(product).pendingRevisionId,
          decision: 'PUBLISH',
        },
      );
      expect(reviewed.status).toBe(200);
      const visible = await lab.guest.request(
        'GET',
        '/v1/public/catalog/products/' + productSlug,
      );
      expect(visible.status).toBe(200);
      expect((await preview(publisher, r)).readyForReview).toBe(true);
      http(
        await publisher.agent.write(
          'POST',
          page(r) + '/publish',
          publishBody(r, approval(s)),
        ),
        409,
        'PUBLICATION_NOT_READY',
      );
      r = await publish(publisher, r, approval(s), 'qa-engineering');
      await publicDetail(s, panel, [id, r.id, 'qa-engineering']);
      product = await catalog.agent.request(
        'GET',
        '/v1/staff/catalog/products/' + id,
      );
      expect(product.status).toBe(200);
      const archived = await catalog.agent.write(
        'POST',
        '/v1/staff/catalog/products/' + id + '/archive',
        { expectedVersion: data(product).version },
      );
      expect(archived.status).toBe(200);
      expect(
        (
          await lab.guest.request(
            'GET',
            '/v1/public/catalog/products/' + productSlug,
          )
        ).status,
      ).toBe(404);
      const projected = {
        ...panel,
        bom: [
          {
            name: 'Тестовый компонент',
            quantity: '2.5',
            unit: 'шт',
            reference: { kind: 'UNAVAILABLE' },
          },
        ],
      };
      await publicDetail(s, projected, [productSlug, id, r.id]);
      expect(
        obj((await getDetail(reader, r)).publishedRevision).payload,
      ).toEqual(panel);
      await withdraw(publisher, r);
    });

    it('C18-16: corrupt published snapshot fails closed even when structurally valid draft data survives DB CHECK', async () => {
      const s = slug('corrupt');
      const p = payload('ARTICLE', s);
      const ref = source(s);
      const draft = await makeDraft(full, s, p, ref);
      const r = await publish(full, draft);
      await publicDetail(s, p, [ref]);
      const id = r.publishedRevisionId!;
      // Fault injection ONLY in a guarded disposable owner fixture. Disable the
      // exact immutable-revision trigger inside one transaction, restore it
      // before COMMIT, leave all other CHECK/FK/transition rules enabled.
      // Empty title is valid in a draft but MUST NOT reach a published DTO.
      const setTitle = async (title: string) => {
        await lab.owner.query('BEGIN');
        try {
          await lab.owner.query(
            'ALTER TABLE content_revision DISABLE TRIGGER content_revision_no_update_delete',
          );
          const result = await lab.owner.query(
            "UPDATE content_revision SET payload=jsonb_set(payload,'{title}',to_jsonb($1::text)) WHERE id=$2::uuid AND page_id=$3::uuid",
            [title, id, r.id],
          );
          expect(result.rowCount).toBe(1);
          await lab.owner.query(
            'ALTER TABLE content_revision ENABLE TRIGGER content_revision_no_update_delete',
          );
          await lab.owner.query('COMMIT');
        } catch (error) {
          await lab.owner.query('ROLLBACK');
          throw error;
        }
      };
      try {
        await setTitle('');
        const detail = http(
          await lab.guest.request('GET', pub(s)),
          503,
          'DEPENDENCY_UNAVAILABLE',
        );
        const summaries = http(
          await lab.guest.request('GET', list('ARTICLE', '&pageSize=100')),
          503,
          'DEPENDENCY_UNAVAILABLE',
        );
        for (const result of [detail, summaries]) {
          expect(result.body).not.toHaveProperty('data');
          expect(JSON.stringify(result.body)).not.toContain(ref);
          expect(JSON.stringify(result.body)).not.toContain(id);
        }
      } finally {
        await setTitle(str(p.title));
      }
      await publicDetail(s, p, [ref]);
      await withdraw(full, r);
    });

    it('C18-14: 101+ actual published pages, stable same-order tie and cross-scope cursor rejection, no draft/withdrawn leakage', async () => {
      const prefix = 'qa-list-' + lab.runId;
      const created: string[] = [];
      const t = await full.agent.csrf();
      // Stable sort-order ties, real HTTP publish, no direct SQL seeding of public content.
      for (let i = 0; i < 101; i++) {
        const s = prefix + '-' + i.toString().padStart(3, '0');
        const r = receipt(
          await full.agent.request(
            'POST',
            staffPages,
            createBody(s, payload('ARTICLE', s, 7777)),
            { csrf: t },
          ),
          201,
        );
        const p = receipt(
          await full.agent.request(
            'POST',
            page(r) + '/publish',
            publishBody(r),
            { csrf: t },
          ),
        );
        expect(p.publishedRevisionId).toBe(r.latestRevisionId);
        created.push(s);
      }
      const draftSlug = prefix + '-draft';
      const withdrawnSlug = prefix + '-withdrawn';
      await makeDraft(full, draftSlug, payload('ARTICLE', 'draft', 7777));
      const w = await publish(
        full,
        await makeDraft(
          full,
          withdrawnSlug,
          payload('ARTICLE', 'withdrawn', 7777),
        ),
      );
      await withdraw(full, w);
      const expected = (
        await lab.owner.query(
          'SELECT slug FROM content_page WHERE kind=\'ARTICLE\' AND published_revision_id IS NOT NULL ORDER BY published_sort_order,slug COLLATE "C"',
        )
      ).rows.map((row) => str(row.slug));
      expect(expected.filter((s) => s.startsWith(prefix))).toEqual(created);
      for (const pageSize of [100, 1]) {
        let next: string | null = null;
        const seen: string[] = [];
        let calls = 0;
        do {
          const result = http(
            await lab.guest.request(
              'GET',
              list(
                'ARTICLE',
                '&pageSize=' + pageSize + (next ? '&cursor=' + next : ''),
              ),
            ),
            200,
          );
          const meta = obj(result.body.meta);
          exactKeys(meta, ['requestId', 'pageSize', 'nextCursor']);
          expect(meta.pageSize).toBe(pageSize);
          const items = arr(result.body.data);
          expect(items.length).toBeLessThanOrEqual(pageSize);
          seen.push(...items.map((item) => str(obj(item).slug)));
          publicOnly(result, [draftSlug, withdrawnSlug]);
          next = nextCursor(meta);
          if (calls++ === 0 && next) {
            http(
              await lab.guest.request('GET', list('CASE', '&cursor=' + next)),
              400,
              'VALIDATION_ERROR',
            );
            http(
              await reader.agent.request('GET', staffPages + '?cursor=' + next),
              400,
              'VALIDATION_ERROR',
            );
          }
          expect(calls).toBeLessThanOrEqual(expected.length + 1);
        } while (next);
        expect(seen).toEqual(expected);
        expect(new Set(seen).size).toBe(seen.length);
      }
      const expectedStaff = (
        await lab.owner.query(
          `SELECT p.slug,p.kind,r.payload->>'title' AS title FROM content_page p JOIN content_revision r ON r.id=p.latest_revision_id AND r.page_id=p.id WHERE p.kind='ARTICLE' ORDER BY p.slug COLLATE "C"`,
        )
      ).rows;
      const staffSeen: Obj[] = [];
      let staffCursor: string | null = null;
      let staffCalls = 0;
      do {
        const response = http(
          await reader.agent.request(
            'GET',
            staffPages +
              '?kind=ARTICLE&pageSize=100' +
              (staffCursor ? '&cursor=' + staffCursor : ''),
          ),
          200,
        );
        const meta = obj(response.body.meta);
        exactKeys(meta, ['requestId', 'pageSize', 'nextCursor']);
        expect(meta.pageSize).toBe(100);
        for (const raw of arr(response.body.data)) {
          exactKeys(raw, [
            'id',
            'kind',
            'slug',
            'version',
            'state',
            'currentDraftRevisionId',
            'publishedRevisionId',
            'latestRevisionId',
            'latestRevisionNo',
            'createdAt',
            'updatedAt',
            'title',
          ]);
          const item = obj(raw);
          staffSeen.push({
            slug: item.slug,
            kind: item.kind,
            title: item.title,
          });
          if (item.slug === draftSlug) expect(item.state).toBe('DRAFT_ONLY');
          if (item.slug === withdrawnSlug) expect(item.state).toBe('WITHDRAWN');
        }
        staffCursor = nextCursor(meta);
        if (staffCalls++ === 0 && staffCursor) {
          http(
            await reader.agent.request(
              'GET',
              staffPages + '?kind=SERVICE&cursor=' + staffCursor,
            ),
            400,
            'VALIDATION_ERROR',
          );
          http(
            await lab.guest.request(
              'GET',
              list('ARTICLE', '&cursor=' + staffCursor),
            ),
            400,
            'VALIDATION_ERROR',
          );
        }
        expect(staffCalls).toBeLessThanOrEqual(expectedStaff.length + 1);
      } while (staffCursor);
      expect(staffSeen).toEqual(expectedStaff);
      expect(staffSeen.map((item) => item.slug)).toEqual(
        expect.arrayContaining([draftSlug, withdrawnSlug]),
      );
    });

    it('C18-14-TZ/15: actual audit µs and UUID tie keyset, ACL and old projection before pagination', async () => {
      const s = slug('audit-page');
      const legacy = () =>
        auditOnly.agent.request('GET', '/v1/staff/audit?limit=1');
      const oldBefore = await legacy();
      expect(oldBefore.status).toBe(200);
      const r0 = await makeDraft(full, s, payload('ARTICLE', 'audit page'));
      const r1 = await save(full, r0, payload('ARTICLE', 'audit page two'));
      const r = await publish(full, r1);
      const otherPage = await makeDraft(
        full,
        slug('audit-other'),
        payload('CASE', 'other page'),
      );
      // Insert only valid synthetic DENIED events as disposable owner fixtures.
      // These have no domain mutation / SUCCESS attestation to synthesize.
      const fixture = [
        {
          id: '00000000-0000-4000-8000-000000000011',
          at: '2026-03-29T00:59:59.999998Z',
          target: r.id,
        },
        {
          id: '00000000-0000-4000-8000-000000000012',
          at: '2026-03-29T10:59:59.999999+10:00',
          target: r.id,
        },
        {
          id: '00000000-0000-4000-8000-000000000013',
          at: '2026-03-29T00:59:59.999999Z',
          target: r.id,
        },
        {
          id: '00000000-0000-4000-8000-000000000014',
          at: '2026-03-29T01:00:00.000001Z',
          target: r.id,
        },
        {
          id: '00000000-0000-4000-8000-000000000015',
          at: '2026-03-29T01:00:00.000001Z',
          target: otherPage.id,
        },
      ];
      for (const item of fixture)
        await lab.owner.query(
          "INSERT INTO audit_event(id,occurred_at,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1::uuid,$2::timestamptz,'STAFF',$3::uuid,'content.draft.saved','ContentPage',$4::uuid,'DENIED','VERSION_CONFLICT',$5::uuid,'{}'::jsonb)",
          [item.id, item.at, full.id, item.target, randomUUID()],
        );
      const successRequest = await lab.owner.query(
        "SELECT request_id::text AS request FROM audit_event WHERE entity_id=$1::uuid AND action='content.page.published' AND outcome='SUCCESS'",
        [r.id],
      );
      expect(successRequest.rowCount).toBe(1);
      const sameRequestId = str(successRequest.rows[0].request);
      const deniedId = '00000000-0000-4000-8000-000000000016';
      await lab.owner.query(
        "INSERT INTO audit_event(id,occurred_at,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES($1::uuid,$2::timestamptz,'STAFF',$3::uuid,'content.page.published','ContentPage',$4::uuid,'DENIED','VERSION_CONFLICT',$5::uuid,'{}'::jsonb)",
        [deniedId, '2026-03-29T01:00:00.000001Z', full.id, r.id, sameRequestId],
      );
      // Legacy response before/after content writes is compared before any
      // additional failed auth requests might create non-content audit events.
      const oldAfter = await legacy();
      expect(oldAfter.status).toBe(200);
      expect(oldAfter.body.data).toEqual(oldBefore.body.data);
      expect(obj(oldAfter.body.meta).nextCursor).toBe(
        obj(oldBefore.body.meta).nextCursor,
      );
      const sql = await lab.owner.query(
        "SELECT id::text,(extract(epoch FROM occurred_at)*1000000)::bigint::text AS epoch FROM audit_event WHERE entity_type='ContentPage' AND entity_id=$1::uuid AND action=ANY($2::text[]) ORDER BY occurred_at DESC,id DESC",
        [
          r.id,
          [
            'content.page.created',
            'content.draft.saved',
            'content.page.published',
            'content.page.withdrawn',
          ],
        ],
      );
      const expected = sql.rows as { id: string; epoch: string }[];
      expect(expected.length).toBeGreaterThanOrEqual(8);
      for (const item of fixture.filter((row) => row.target === r.id))
        expect(expected.find((row) => row.id === item.id)?.epoch).toBe(
          epochMicros(item.at),
        );
      for (const pageSize of [1, 2, 50]) {
        let next: string | null = null;
        const seen: typeof expected = [];
        let calls = 0;
        do {
          const detail = await getDetail(
            auditor,
            r,
            '?history=AUDIT&pageSize=' +
              pageSize +
              (next ? '&cursor=' + next : ''),
          );
          const history = obj(detail.history);
          exactKeys(history, ['kind', 'items', 'pageSize', 'nextCursor']);
          expect(history.kind).toBe('AUDIT');
          expect(history.pageSize).toBe(pageSize);
          const items = arr(history.items).map(obj);
          for (const item of items) {
            exactKeys(item, [
              'id',
              'occurredAt',
              'actorId',
              'action',
              'outcome',
              'reasonCode',
              'changes',
              'attestation',
              'requestId',
            ]);
            if (item.id === deniedId) {
              expect(item.requestId).toBe(sameRequestId);
              expect(item.outcome).toBe('DENIED');
              expect(item.attestation).toBeNull();
              expect(item.changes).toEqual({});
            }
            seen.push({
              id: str(item.id),
              epoch: epochMicros(str(item.occurredAt)),
            });
          }
          next = nextCursor(history);
          if (next) {
            const last = seen.at(-1)!;
            expect(parseCursor(next)).toEqual({
              v: 1,
              s: 'audit',
              p: r.id,
              t: last.epoch,
              i: last.id,
            });
            if (calls === 0) {
              http(
                await auditor.agent.request(
                  'GET',
                  page(otherPage) + '?history=AUDIT&cursor=' + next,
                ),
                400,
                'VALIDATION_ERROR',
              );
              http(
                await auditor.agent.request(
                  'GET',
                  page(r) + '?history=REVISIONS&cursor=' + next,
                ),
                400,
                'VALIDATION_ERROR',
              );
            }
          }
          expect(++calls).toBeLessThanOrEqual(expected.length + 1);
        } while (next);
        expect(seen).toEqual(expected);
        expect(new Set(seen.map((row) => row.id)).size).toBe(expected.length);
      }
      const revisionHistory = obj(
        (await getDetail(auditor, r, '?history=REVISIONS&pageSize=1')).history,
      );
      const revisionCursor = nextCursor(revisionHistory);
      expect(revisionCursor).not.toBeNull();
      http(
        await auditor.agent.request(
          'GET',
          page(r) + '?history=AUDIT&cursor=' + revisionCursor,
        ),
        400,
        'VALIDATION_ERROR',
      );
      let revCursor: string | null = null;
      const seenRevisions: number[] = [];
      let revisionCalls = 0;
      do {
        const history = obj(
          (
            await getDetail(
              auditor,
              r,
              '?history=REVISIONS&pageSize=1' +
                (revCursor ? '&cursor=' + revCursor : ''),
            )
          ).history,
        );
        exactKeys(history, ['kind', 'items', 'pageSize', 'nextCursor']);
        expect(history.kind).toBe('REVISIONS');
        expect(history.pageSize).toBe(1);
        for (const item of arr(history.items)) {
          exactKeys(item, [
            'id',
            'revisionNo',
            'schemaVersion',
            'sourceReference',
            'createdAt',
          ]);
          const row = obj(item);
          expect(row.schemaVersion).toBe(1);
          seenRevisions.push(Number(row.revisionNo));
        }
        revCursor = nextCursor(history);
        if (revCursor)
          http(
            await auditor.agent.request(
              'GET',
              page(otherPage) + '?history=REVISIONS&cursor=' + revCursor,
            ),
            400,
            'VALIDATION_ERROR',
          );
        expect(++revisionCalls).toBeLessThan(4);
      } while (revCursor);
      expect(seenRevisions).toEqual([2, 1]);
      http(
        await auditor.agent.request(
          'GET',
          page(r) + '?history=REVISIONS&pageSize=51',
        ),
        400,
        'VALIDATION_ERROR',
      );
      const tuple = { v: 1, s: 'audit', p: r.id, t: '0', i: randomUUID() };
      for (const t of [
        '-0',
        '+1',
        '01',
        '-01',
        '-210866803200000001',
        '1000000000000000000',
        '1e3',
      ])
        http(
          await auditor.agent.request(
            'GET',
            page(r) + '?history=AUDIT&cursor=' + cursor({ ...tuple, t }),
          ),
          400,
          'VALIDATION_ERROR',
        );
      http(
        await reader.agent.request('GET', page(r) + '?history=AUDIT'),
        403,
        'FORBIDDEN',
      );
      http(
        await auditOnly.agent.request('GET', page(r) + '?history=AUDIT'),
        403,
        'FORBIDDEN',
      );
      // Exactly the same old endpoint before/after content writes. It must filter
      // before limit+one (otherwise the newest content audit would displace row).
      // Compare old query pages as-is; do not pretend its inherited ms cursor
      // behavior has been repaired by the new content audit history.
      const oldMore = await auditOnly.agent.request(
        'GET',
        '/v1/staff/audit?limit=100',
      );
      expect(oldMore.status).toBe(200);
      for (const item of arr(oldMore.body.data))
        expect(str(obj(item).action).startsWith('content.')).toBe(false);
      console.info('C18-14-TZ exact epoch and UUID traversal', {
        zone: lab.zone,
        expectedRows: expected.length,
        sizes: [1, 2, 50],
      });
    });
  },
);
