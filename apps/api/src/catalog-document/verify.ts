import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { RequestMethod } from '@nestjs/common';
import {
  PATH_METADATA,
  METHOD_METADATA,
  HTTP_CODE_METADATA,
  MODULE_METADATA,
  GUARDS_METADATA,
} from '@nestjs/common/constants.js';
import { AppModule } from '../app.module.js';
import { CatalogDocumentModule } from './catalog-document.module.js';
import {
  CatalogDocumentStaffController,
  CatalogDocumentPermissionGuard,
  operations,
  type Op,
} from './catalog-document.controller.js';
import {
  StaffSessionGuard,
  CsrfGuard,
  PermissionGuard,
} from '../identity/guards.js';
import { REQUIRED_PERMISSION } from '../identity/authorization.js';
import { wire } from './wire.js';
type Contract = {
  components: { schemas: unknown };
  paths: Record<
    string,
    Record<
      string,
      {
        operationId: keyof typeof operations;
        'x-permissions': string[];
        'x-csrf': string;
        'x-audit'?: string[];
        responses: Record<string, unknown>;
      }
    >
  >;
};
const frozen = JSON.parse(
  await readFile(
    new URL(
      '../../../../docs/contracts/proposals/M2-CAT-DOCUMENTS-v2.openapi.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Contract;
function verify(doc: Contract) {
  assert.deepEqual(wire.schemas, doc.components.schemas);
  const controllers = new Set<{
      name: string;
      prototype: Record<string, object>;
    }>(),
    seen = new Set<object>();
  function visit(m: object) {
    if (!m || seen.has(m)) return;
    seen.add(m);
    for (const c of Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, m) ?? [])
      controllers.add(c);
    for (const i of Reflect.getMetadata(MODULE_METADATA.IMPORTS, m) ?? [])
      visit(i.module ?? i);
  }
  visit(process.argv.includes('--module') ? CatalogDocumentModule : AppModule);
  const routes = new Set<string>();
  for (const c of controllers) {
    const prefix = Reflect.getMetadata(PATH_METADATA, c) as string | undefined;
    if (
      typeof prefix !== 'string' ||
      !/^\/?v2\/(?:staff|public)\/catalog\/products/.test(prefix)
    )
      continue;
    for (const fn of Object.getOwnPropertyNames(c.prototype).map(
      (k) => c.prototype[k],
    )) {
      if (typeof fn !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, fn))
        continue;
      const path: string = (
        '/' +
        prefix +
        '/' +
        String(Reflect.getMetadata(PATH_METADATA, fn))
      )
        .replace(/\/+/g, '/')
        .replace(/\/$/, '')
        .replace(/:(\w+)/g, '{$1}');
      const method: string =
          RequestMethod[
            Reflect.getMetadata(METHOD_METADATA, fn)
          ]!.toLowerCase(),
        frozenOp: Contract['paths'][string][string] | undefined =
          doc.paths[path]?.[method];
      assert.ok(frozenOp, path);
      const op: Op = operations[frozenOp.operationId];
      assert.ok(op);
      assert.equal(
        Reflect.getMetadata('swagger/apiOperation', fn)?.operationId,
        frozenOp.operationId,
      );
      assert.deepEqual(op.permissions, frozenOp['x-permissions']);
      assert.equal(op.mutating ? 'STAFF_BOUND' : 'NONE', frozenOp['x-csrf']);
      assert.deepEqual(op.audit, frozenOp['x-audit'] ?? []);
      assert.equal(Reflect.getMetadata(HTTP_CODE_METADATA, fn), op.status);
      assert.ok(Object.hasOwn(frozenOp.responses, String(op.status)));
      assert.deepEqual(
        Reflect.getMetadata(GUARDS_METADATA, c) ?? [],
        op.permissions.length
          ? [
              StaffSessionGuard,
              CsrfGuard,
              PermissionGuard,
              CatalogDocumentPermissionGuard,
            ]
          : [],
      );
      assert.equal(
        Reflect.getMetadata(REQUIRED_PERMISSION, fn),
        op.permissions.length ? 'catalog.products.read' : undefined,
      );
      assert.ok(!routes.has(method + ' ' + path));
      routes.add(method + ' ' + path);
    }
  }
  assert.equal(routes.size, 11);
  assert.deepEqual(
    [...routes].sort(),
    Object.entries(doc.paths)
      .flatMap(([p, o]) => Object.keys(o).map((m) => m + ' ' + p))
      .sort(),
  );
}
verify(frozen);
const copy = structuredClone(frozen);
copy.paths['/v2/staff/catalog/products/{productId}/document-files']!.post![
  'x-permissions'
].pop();
assert.throws(() => verify(copy));
const guards = Reflect.getMetadata(
  GUARDS_METADATA,
  CatalogDocumentStaffController,
);
try {
  Reflect.defineMetadata(GUARDS_METADATA, [], CatalogDocumentStaffController);
  assert.throws(() => verify(frozen));
} finally {
  Reflect.defineMetadata(
    GUARDS_METADATA,
    guards,
    CatalogDocumentStaffController,
  );
}
console.log(
  'CAT-03: exact 11 implemented Nest routes and wire shapes; permission/guard negatives rejected.',
);
