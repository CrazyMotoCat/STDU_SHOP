import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants.js';
import { AppModule } from '../app.module.js';
import {
  STAFF_POLICY,
  REQUIRED_PERMISSION,
} from '../identity/authorization.js';
import {
  StaffSessionGuard,
  CsrfGuard,
  PermissionGuard,
} from '../identity/guards.js';
import {
  CONTENT_OP,
  ContentPermissionGuard,
  ContentStaffController,
} from './content.controller.js';
import { ContentModule } from './content.module.js';
import { operations, READ, type Op, type OpSpec } from './route-spec.js';
import { wire } from './shapes.js';
import { CONTENT_BODY_LIMIT, CONTENT_ROBOTS } from './ingress.js';
type Constructor = { prototype: Record<string, object>; name: string };
type ApiOp = {
  operationId: Op;
  parameters: { $ref: string }[];
  security: unknown;
  requestBody?: {
    required: boolean;
    content: Record<string, { schema: { $ref: string } }>;
  };
  responses: Record<
    string,
    {
      $ref?: string;
      headers?: unknown;
      content?: Record<string, { schema: { $ref: string } }>;
    }
  >;
  'x-permissions': string[];
  'x-conditional-permissions'?: unknown;
  'x-csrf': unknown;
  'x-audit': unknown;
  'x-max-body-bytes'?: number;
  'x-max-payload-jsonb-bytes'?: number;
  'x-cache-control': string;
  'x-strict-query': boolean;
  'x-robots-tag': string;
};
type Doc = {
  paths: Record<string, Record<string, ApiOp>>;
  components: {
    schemas: unknown;
    parameters: unknown;
    responses: Record<
      string,
      {
        headers: unknown;
        content: Record<string, { schema: { $ref: string } }>;
      }
    >;
  };
};
const doc = JSON.parse(
  await readFile(
    new URL(
      '../../../../docs/contracts/R1-018-content.openapi.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Doc;
function verify(d: Doc, root: object) {
  assert.deepEqual(wire.schemas, d.components.schemas);
  assert.deepEqual(wire.parameters, d.components.parameters);
  const all = new Set<Constructor>(),
    seen = new Set<object>();
  function walk(m: object) {
    if (!m || seen.has(m)) return;
    seen.add(m);
    for (const c of Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, m) ?? [])
      all.add(c);
    for (const c of Reflect.getMetadata(MODULE_METADATA.IMPORTS, m) ?? [])
      walk(c.module ?? c);
  }
  walk(root);
  const paths: Record<string, Record<string, unknown>> = {};
  const found = new Set<string>();
  const known = new Set<string>();
  const headers = {
    'X-Request-Id': { schema: { $ref: '#/components/schemas/Uuid' } },
    'Cache-Control': { schema: { type: 'string', enum: ['no-store'] } },
    'X-Content-Type-Options': { schema: { type: 'string', enum: ['nosniff'] } },
    'X-Robots-Tag': { schema: { type: 'string', enum: [CONTENT_ROBOTS] } },
  };
  for (const c of all) {
    const base = Reflect.getMetadata(PATH_METADATA, c) as string | undefined;
    if (
      typeof base !== 'string' ||
      !/^\/?v1\/(?:public|staff)\/content(?:\/|$)/i.test(base)
    )
      continue;
    for (const key of Object.getOwnPropertyNames(c.prototype)) {
      const fn = c.prototype[key];
      if (typeof fn !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, fn))
        continue;
      const path: string = (
        '/' +
        base +
        '/' +
        String(Reflect.getMetadata(PATH_METADATA, fn))
      )
        .replace(/\/+/g, '/')
        .replace(/\/$/, '')
        .replace(/:(\w+)/g, '{$1}');
      const method: string =
        RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn)]!.toLowerCase();
      const id = Reflect.getMetadata(CONTENT_OP, fn) as Op,
        nest: ApiOp | undefined = d.paths[path]?.[method],
        spec: OpSpec = operations[id];
      assert.ok(nest && spec, path);
      assert.equal(nest.operationId, id);
      assert.equal(
        Reflect.getMetadata('swagger/apiOperation', fn)?.operationId,
        id,
      );
      assert.ok(!found.has(method + ' ' + path) && !known.has(id));
      found.add(method + ' ' + path);
      known.add(id);
      const staff: boolean = spec.permissions.length > 0;
      assert.deepEqual(
        [
          ...(Reflect.getMetadata(GUARDS_METADATA, c) ?? []),
          ...(Reflect.getMetadata(GUARDS_METADATA, fn) ?? []),
        ],
        staff
          ? [
              StaffSessionGuard,
              CsrfGuard,
              PermissionGuard,
              ContentPermissionGuard,
            ]
          : [],
      );
      assert.deepEqual(
        Reflect.getMetadata(REQUIRED_PERMISSION, fn),
        staff ? READ : undefined,
      );
      if (staff)
        assert.deepEqual(Reflect.getMetadata(STAFF_POLICY, fn), {
          permission: READ,
          csrf: spec.body ? 'STAFF_BOUND' : 'NONE',
          audit: spec.audit,
        });
      assert.deepEqual(nest['x-permissions'], spec.permissions);
      assert.deepEqual(nest.security, staff ? [{ staffCookie: [] }] : []);
      assert.deepEqual(
        nest['x-conditional-permissions'],
        spec.auditHistory ? { 'history=AUDIT': ['audit.read'] } : undefined,
      );
      assert.equal(nest['x-csrf'], spec.body ? 'STAFF_BOUND' : 'NONE');
      assert.equal(nest['x-audit'], spec.audit);
      assert.equal(nest['x-cache-control'], 'no-store');
      assert.equal(nest['x-strict-query'], true);
      assert.equal(nest['x-robots-tag'], CONTENT_ROBOTS);
      assert.equal(
        nest['x-max-body-bytes'],
        spec.body ? CONTENT_BODY_LIMIT : undefined,
      );
      assert.equal(
        nest['x-max-payload-jsonb-bytes'],
        ['createContentPage', 'saveContentDraft'].includes(id)
          ? 65536
          : undefined,
      );
      assert.deepEqual(
        nest.parameters.map((x) => x.$ref),
        spec.params.map((k) => '#/components/parameters/' + k),
      );
      assert.deepEqual(
        nest.requestBody?.content,
        spec.body
          ? {
              'application/json': {
                schema: { $ref: '#/components/schemas/' + spec.body },
              },
            }
          : undefined,
      );
      if (spec.body) assert.equal(nest.requestBody?.required, true);
      const status: number = Reflect.getMetadata(HTTP_CODE_METADATA, fn);
      assert.equal(status, spec.success);
      assert.deepEqual(
        Object.keys(nest.responses).map(Number).sort(),
        [spec.success, ...spec.errors].sort(),
      );
      const responses: Record<string, unknown> = {};
      for (const code of [spec.success, ...spec.errors]) {
        const name =
          code === spec.success
            ? spec.response
            : !staff && code === 503
              ? 'PublicContentError503'
              : 'ContentError' + code;
        responses[code] = {
          description: code === spec.success ? 'Success' : 'Error',
          headers,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/' + name },
            },
          },
        };
      }
      (paths[path] ??= {})[method] = {
        operationId: id,
        tags: [staff ? 'content-staff' : 'content-public'],
        security: staff ? [{ staffCookie: [] }] : [],
        parameters: spec.params.map((k) => ({
          $ref: '#/components/parameters/' + k,
        })),
        responses,
        'x-permissions': spec.permissions,
        'x-csrf': spec.body ? 'STAFF_BOUND' : 'NONE',
        'x-audit': spec.audit,
        'x-strict-query': true,
        'x-cache-control': 'no-store',
        'x-robots-tag': CONTENT_ROBOTS,
        ...(spec.auditHistory
          ? { 'x-conditional-permissions': { 'history=AUDIT': ['audit.read'] } }
          : {}),
        ...(spec.body
          ? {
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/' + spec.body },
                  },
                },
              },
              'x-max-body-bytes': CONTENT_BODY_LIMIT,
              'x-plain-text-policy':
                'OD-018-01: no markup, URLs, control chars, unpaired surrogates, unknown keys or repeated JSON keys',
            }
          : {}),
        ...(['createContentPage', 'saveContentDraft'].includes(id)
          ? { 'x-max-payload-jsonb-bytes': 65536 }
          : {}),
      };
      for (const [code, resp] of Object.entries(nest.responses)) {
        const result: ApiOp['responses'][string] = Object.hasOwn(resp, '$ref')
          ? d.components.responses[resp.$ref!.split('/').at(-1)!]!
          : resp;
        assert.deepEqual(result.headers, headers);
        const schema: string =
          Number(code) === spec.success
            ? spec.response
            : !staff && code === '503'
              ? 'PublicContentError503'
              : 'ContentError' + code;
        assert.deepEqual(result.content, {
          'application/json': {
            schema: { $ref: '#/components/schemas/' + schema },
          },
        });
      }
    }
  }
  assert.equal(found.size, 9);
  assert.deepEqual(
    [...found].sort(),
    Object.entries(d.paths)
      .flatMap(([p, o]) => Object.keys(o).map((m) => m + ' ' + p))
      .sort(),
  );
  return {
    openapi: '3.1.0',
    info: { title: 'STDU R1-018 content runtime', version: '1.0.0' },
    paths,
    components: {
      ...wire,
      securitySchemes: {
        staffCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: '__Host-stdu_staff',
        },
      },
    },
  };
}
const root = process.argv.includes('--module') ? ContentModule : AppModule;
const exported = verify(doc, root);
if (process.argv.includes('--export')) {
  const dir = new URL('../../../../.local/contracts/', import.meta.url);
  await mkdir(dir, { recursive: true });
  await writeFile(
    new URL('generated-content.openapi.json', dir),
    JSON.stringify(exported, null, 2) + '\n',
  );
}
const variants: ((d: Doc) => void)[] = [
  (d) => {
    delete d.paths['/v1/public/content'];
  },
  (d) => {
    d.paths['/v1/staff/content/pages']!.post!['x-permissions'] = [READ];
  },
  (d) => {
    d.paths['/v1/staff/content/pages/{pageId}']!.get![
      'x-conditional-permissions'
    ] = {};
  },
  (d) => {
    delete d.paths['/v1/public/content']!.get!.responses['503'];
  },
  (d) => {
    const schemas = d.components.schemas as Record<
      string,
      { properties: Record<string, unknown> }
    >;
    schemas.PublicContentDetail!.properties.sourceReference = {
      type: 'string',
    };
  },
  (d) => {
    const schemas = d.components.schemas as Record<string, { enum: string[] }>;
    schemas.ContentKind!.enum.push('CUSTOM');
  },
];
const staffGuards: unknown[] = Reflect.getMetadata(
  GUARDS_METADATA,
  ContentStaffController,
);
try {
  Reflect.defineMetadata(
    GUARDS_METADATA,
    staffGuards.filter((g) => g !== ContentPermissionGuard),
    ContentStaffController,
  );
  assert.throws(() => verify(doc, root));
} finally {
  Reflect.defineMetadata(GUARDS_METADATA, staffGuards, ContentStaffController);
}
for (const variant of variants) {
  const clone = structuredClone(doc);
  variant(clone);
  assert.throws(() => verify(clone, root));
}
console.log(
  'R1-018: 9 Nest operations, executable wire types, exact guards/policies/headers and ' +
    (variants.length + 1) +
    ' negative contract controls verified (' +
    (root === ContentModule ? 'isolated module' : 'mounted AppModule') +
    ').',
);
