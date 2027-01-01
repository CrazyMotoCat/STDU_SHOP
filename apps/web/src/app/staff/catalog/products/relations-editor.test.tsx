import { describe, expect, it } from 'vitest';
import { auth, catalog, type Detail, type Product } from './api';
import {
  appendRelation,
  canEditRelations,
  isCurrentRelation,
  loadDraftRelations,
  moveRelation,
  relationDraft,
  readRelationTargets,
  relationTargets,
  RelationAuthorityChanged,
  sameRelationAuthority,
  sameRelationDraft,
  sameRelations,
  validRelations,
  verifyRelationAuthority,
  type Relation,
} from './relations-editor';

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const product = (
  n: number,
  state: Product['publicationState'] = 'PUBLISHED',
): Product => ({
  id: uuid(n),
  slug: `test-${n}`,
  publicationState: state,
  brandId: null,
  manufacturerName: null,
  originalPartNumber: `SYN-${n}`,
  modification: null,
  publishedRevisionId: state === 'PUBLISHED' ? uuid(n + 100) : null,
  pendingRevisionId: null,
  currentDraftRevisionId: null,
  version: 1,
});
const source: Detail = {
  ...product(1),
  version: 7,
  currentDraftRevisionId: uuid(2),
  editorRevision: { id: uuid(2), state: 'DRAFT' } as Detail['editorRevision'],
  publishedRevision: null,
  pendingRevision: null,
  revisionHistory: [],
};
const target = product(3);
const second = product(4);
const first: Relation = {
  targetProductId: target.id,
  targetRevisionId: target.publishedRevisionId!,
  relationType: 'ACCESSORY',
  sortOrder: 20,
};
const other: Relation = {
  targetProductId: second.id,
  targetRevisionId: second.publishedRevisionId!,
  relationType: 'COMPATIBLE_EQUIPMENT',
  sortOrder: 30,
};
const permissions = [
  'catalog.products.read',
  'catalog.products.relations.write',
];
const relationSource = relationDraft(source)!;

function fixture(
  options: {
    changedDraft?: boolean;
    differentActor?: boolean;
    differentToken?: boolean;
    denied?: boolean;
    invalidList?: boolean;
    changedBefore?: boolean;
  } = {},
) {
  let details = 0;
  let csrf = 0;
  let actors = 0;
  const paths: string[] = [];
  const get = async (path: string) => {
    paths.push(path);
    if (path === auth + '/me')
      return {
        data: {
          id: uuid(options.differentActor && ++actors > 2 ? 40 : 39),
          passwordChangeRequired: false,
        },
      };
    if (path === auth + '/csrf')
      return {
        data: {
          context: 'STAFF',
          token: options.differentToken && ++csrf > 2 ? 'test-b' : 'test-a',
        },
      };
    if (path === auth + '/me/permissions')
      return {
        data: {
          permissions: options.denied ? ['catalog.products.read'] : permissions,
          passwordChangeRequired: false,
        },
      };
    if (path === catalog + '/products/' + source.id) {
      details++;
      return {
        data:
          options.changedBefore || (options.changedDraft && details > 1)
            ? {
                ...source,
                version: 8,
                currentDraftRevisionId: uuid(9),
                editorRevision: { ...source.editorRevision, id: uuid(9) },
              }
            : source,
      };
    }
    if (path === catalog + '/products/' + source.id + '/relations')
      return {
        data: options.invalidList
          ? [{ ...first, relationType: 'ANALOG' }]
          : [other, first],
      };
    throw new Error('Unexpected request: ' + path);
  };
  return { get, paths, readTargets: async () => [source, target, second] };
}

describe('CAT-03 manual, revision-bound relations editor', () => {
  it('requires both explicit effective permissions and completed password change', () => {
    expect(
      canEditRelations({ permissions, passwordChangeRequired: false }),
    ).toBe(true);
    expect(
      canEditRelations({ permissions, passwordChangeRequired: true }),
    ).toBe(false);
    expect(
      canEditRelations({
        permissions: ['catalog.products.read'],
        passwordChangeRequired: false,
      }),
    ).toBe(false);
    expect(
      canEditRelations({
        permissions: ['catalog.products.relations.write'],
        passwordChangeRequired: false,
      }),
    ).toBe(false);
    expect(canEditRelations(null)).toBe(false);
  });
  it('only accepts an actual draft pointer, never pending, published, returned, rejected or archived bases', () => {
    expect(relationSource).toEqual({
      id: source.id,
      version: 7,
      revisionId: uuid(2),
    });
    for (const state of [
      'PENDING_REVIEW',
      'PUBLISHED',
      'RETURNED',
      'REJECTED',
    ] as const)
      expect(
        relationDraft({
          ...source,
          editorRevision: { ...source.editorRevision!, state },
        }),
      ).toBeNull();
    expect(
      relationDraft({ ...source, currentDraftRevisionId: null }),
    ).toBeNull();
    expect(relationDraft({ ...source, pendingRevisionId: uuid(8) })).toBeNull();
    expect(
      relationDraft({ ...source, publicationState: 'ARCHIVED' }),
    ).toBeNull();
    expect(
      sameRelationDraft(relationSource, { ...relationSource, version: 8 }),
    ).toBe(false);
    expect(
      sameRelationDraft(relationSource, {
        ...relationSource,
        revisionId: uuid(8),
      }),
    ).toBe(false);
    expect(
      sameRelationDraft(relationSource, { ...relationSource, id: uuid(8) }),
    ).toBe(false);
  });
  it('offers only manually selectable current published targets; never self or unpublished/archived', () => {
    const choices = relationTargets(
      [
        source,
        target,
        product(5, 'DRAFT'),
        product(6, 'ARCHIVED'),
        product(7, 'PENDING_REVIEW'),
      ],
      source.id,
    );
    expect(choices.map((x) => [x.item.id, x.revisionId])).toEqual([
      [target.id, target.publishedRevisionId],
    ]);
  });
  it('keeps exact original pin when target changes or disappears; requires explicit remove/reselect', () => {
    const republished = { ...target, publishedRevisionId: uuid(300) };
    expect(isCurrentRelation(first, [target], source.id)).toBe(true);
    expect(isCurrentRelation(first, [republished], source.id)).toBe(false);
    expect(
      isCurrentRelation(
        first,
        [{ ...target, publicationState: 'ARCHIVED' }],
        source.id,
      ),
    ).toBe(false);
    expect(isCurrentRelation(first, [], source.id)).toBe(false);
    const choices = relationTargets([republished], source.id);
    expect(choices[0]!.revisionId).toBe(uuid(300));
    expect(appendRelation([first], choices[0]!, 'ACCESSORY')).toEqual([first]);
    expect(
      appendRelation([], choices[0]!, 'ACCESSORY')[0]!.targetRevisionId,
    ).toBe(uuid(300));
  });
  it('uses exactly two approved relation types; preserves untouched orders; explicit reorder/removal are exact', () => {
    const choices = relationTargets([target, second], source.id);
    expect(appendRelation([first], choices[0]!, 'ACCESSORY')).toEqual([first]);
    const next = appendRelation([first], choices[0]!, 'COMPATIBLE_EQUIPMENT');
    expect(next).toEqual([
      first,
      { ...first, relationType: 'COMPATIBLE_EQUIPMENT', sortOrder: 21 },
    ]);
    expect(moveRelation([first, other], 1, 0)).toEqual([
      { ...other, sortOrder: 20 },
      { ...first, sortOrder: 30 },
    ]);
    expect(sameRelations([first, other], [first, other])).toBe(true);
    expect(sameRelations([first, other], [first])).toBe(false);
    const high = { ...first, sortOrder: 2147483647 };
    expect(appendRelation([high], choices[1]!, 'ACCESSORY')).toEqual([
      { ...other, relationType: 'ACCESSORY', sortOrder: 0 },
      high,
    ]);
  });
  it('rejects invalid/duplicate/self/overbound relation results atomically', () => {
    expect(validRelations([first, other], source.id)).toBe(true);
    for (const invalid of [
      [{ ...first, relationType: 'ANALOG' }],
      [first, { ...first, sortOrder: 21 }],
      [first, { ...other, sortOrder: first.sortOrder }],
      [{ ...first, targetProductId: source.id }],
      [{ ...first, targetRevisionId: 'invented' }],
      [{ ...first, sortOrder: 2147483648 }],
      Array(101).fill(first),
    ])
      expect(validRelations(invalid, source.id)).toBe(false);
  });
  it('binds two source reads, full target list and relation GET to the same staff authority, returning exact sorted pins', async () => {
    const { get, paths, readTargets } = fixture();
    const result = await loadDraftRelations(relationSource, get, readTargets);
    expect(result.items).toEqual([first, other]);
    expect(result.authority).toEqual({ actorId: uuid(39), token: 'test-a' });
    expect(paths.filter((x) => x.endsWith('/relations'))).toHaveLength(1);
    expect(
      paths.filter((x) => x.endsWith('/products/' + source.id)),
    ).toHaveLength(2);
    expect(paths.slice(0, 5)).toEqual([
      auth + '/me',
      auth + '/csrf',
      auth + '/me',
      auth + '/me/permissions',
      auth + '/csrf',
    ]);
    await verifyRelationAuthority(result.authority, get);
    expect(
      sameRelationAuthority(result.authority, {
        ...result.authority,
        token: 'other',
      }),
    ).toBe(false);
  });
  it.each([
    { changedBefore: true },
    { changedDraft: true },
    { differentActor: true },
    { differentToken: true },
    { denied: true },
    { invalidList: true },
  ])('fails closed without substitute/retry on %j', async (options) => {
    const { get, paths, readTargets } = fixture(options);
    await expect(
      loadDraftRelations(relationSource, get, readTargets),
    ).rejects.toThrow();
    expect(
      paths.filter((x) => x.endsWith('/relations')).length,
    ).toBeLessThanOrEqual(1);
    if (options.denied || options.changedBefore)
      expect(paths.filter((x) => x.endsWith('/relations'))).toHaveLength(0);
  });
  it('collects all target pages exactly, refusing a cycle, duplicate or incomplete metadata instead of a partial list', async () => {
    const calls: string[] = [];
    await expect(
      readRelationTargets(async (path) => {
        calls.push(path);
        return calls.length === 1
          ? { data: [target], meta: { nextCursor: 'opaque-next' } }
          : { data: [second], meta: { nextCursor: null } };
      }),
    ).resolves.toEqual([target, second]);
    expect(calls).toEqual([
      catalog + '/products?limit=100',
      catalog + '/products?limit=100&cursor=opaque-next',
    ]);
    let n = 0;
    await expect(
      readRelationTargets(async () => ({
        data: [product(++n)],
        meta: { nextCursor: 'repeat' },
      })),
    ).rejects.toThrow();
    await expect(
      readRelationTargets(async () => ({
        data: [target],
        meta: { nextCursor: 'repeat' },
      })),
    ).rejects.toThrow();
    await expect(
      readRelationTargets(async () => ({ data: [target] })),
    ).rejects.toThrow();
    for (const invalid of [
      { data: [], meta: { nextCursor: 'novel' } },
      { data: [target], meta: { nextCursor: 'a'.repeat(257) } },
      { data: [target], meta: { nextCursor: 'invalid cursor' } },
      {
        data: Array.from({ length: 101 }, (_, i) => product(i + 1000)),
        meta: { nextCursor: null },
      },
    ])
      await expect(readRelationTargets(async () => invalid)).rejects.toThrow();
  });
  it('refuses reuse of a different bound actor or session before command dispatch', async () => {
    const { get } = fixture();
    await expect(
      verifyRelationAuthority({ actorId: uuid(39), token: 'old' }, get),
    ).rejects.toBeInstanceOf(RelationAuthorityChanged);
    await expect(
      verifyRelationAuthority({ actorId: uuid(40), token: 'test-a' }, get),
    ).rejects.toBeInstanceOf(RelationAuthorityChanged);
  });
});
