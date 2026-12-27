import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCategoryPath, type PublicCategory } from './api';

const alpha = { slug: 'root-a', name: 'Раздел А', sortOrder: 1 };
const beta = { slug: 'root-b', name: 'Раздел Б', sortOrder: 2 };
const leaf = { slug: 'leaf', name: 'Категория', sortOrder: 1 };

type Read = { parent: string | null; cursor: string | null };
type Reply =
  { rows: PublicCategory[]; next?: string } | { status: 400 | 404 | 503 };

function mockCategories(reply: (read: Read, sequence: number) => Reply) {
  vi.stubEnv('APP_ENV', 'production');
  vi.stubEnv('CATALOG_TEST_SITE_ENABLED', 'false');
  const reads: Read[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL, init: RequestInit) => {
      expect(input.pathname).toBe('/v1/public/catalog/categories');
      expect(input.searchParams.get('pageSize')).toBe('100');
      expect(init.cache).toBe('no-store');
      const read = {
        parent: input.searchParams.get('parentSlug'),
        cursor: input.searchParams.get('cursor'),
      };
      reads.push(read);
      const result = reply(read, reads.length);
      return Promise.resolve(
        'status' in result
          ? new Response(null, { status: result.status })
          : Response.json({
              data: result.rows,
              meta: {
                requestId: '00000000-0000-4000-8000-000000000001',
                pageSize: 100,
                nextCursor: result.next ?? null,
              },
            }),
      );
    }),
  );
  return reads;
}

function tree({ parent, cursor }: Read): Reply {
  if (parent === null)
    return cursor === null
      ? { rows: [alpha], next: 'root-next' }
      : { rows: [beta] };
  return { rows: parent === beta.slug ? [leaf] : [] };
}
const firstRoot = { parent: null, cursor: null };
const secondRoot = { parent: null, cursor: 'root-next' };
const childrenOf = (parent: string) => ({ parent, cursor: null });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('canonical category path root traversal', () => {
  it('reuses the completed paginated root scan for a nested slug', async () => {
    const reads = mockCategories(tree);
    expect(await resolveCategoryPath([], leaf.slug)).toEqual({
      ok: true,
      path: [beta, leaf],
    });
    expect(reads).toEqual([
      firstRoot,
      secondRoot,
      childrenOf(alpha.slug),
      childrenOf(beta.slug),
    ]);
  });

  it('treats a successfully exhausted empty root list as not found', async () => {
    const reads = mockCategories(() => ({ rows: [] }));
    expect(await resolveCategoryPath([], leaf.slug)).toEqual({
      ok: false,
      kind: 'not-found',
    });
    expect(reads).toEqual([firstRoot]);
  });

  it('stops at a matching root page and never traverses its children', async () => {
    const reads = mockCategories(tree);
    expect(await resolveCategoryPath([], alpha.slug)).toEqual({
      ok: true,
      path: [alpha],
    });
    expect(reads.splice(0)).toEqual([firstRoot]);
    expect(await resolveCategoryPath([], beta.slug)).toEqual({
      ok: true,
      path: [beta],
    });
    expect(reads).toEqual([firstRoot, secondRoot]);
  });

  it('preserves explicit ancestor path reads and not-found semantics', async () => {
    const reads = mockCategories(tree);
    expect(await resolveCategoryPath([beta.slug], leaf.slug)).toEqual({
      ok: true,
      path: [beta, leaf],
    });
    expect(reads.splice(0)).toEqual([
      firstRoot,
      secondRoot,
      childrenOf(beta.slug),
    ]);
    expect(await resolveCategoryPath([alpha.slug], leaf.slug)).toEqual({
      ok: false,
      kind: 'not-found',
    });
    expect(reads).toEqual([firstRoot, childrenOf(alpha.slug)]);
  });

  it('does not retain roots across separate reads or revive an archived leaf', async () => {
    let unpublished = false;
    const reads = mockCategories((read) =>
      unpublished && read.parent === beta.slug ? { rows: [] } : tree(read),
    );
    expect(await resolveCategoryPath([], leaf.slug)).toEqual({
      ok: true,
      path: [beta, leaf],
    });
    unpublished = true;
    expect(await resolveCategoryPath([], leaf.slug)).toEqual({
      ok: false,
      kind: 'not-found',
    });
    const once = [
      firstRoot,
      secondRoot,
      childrenOf(alpha.slug),
      childrenOf(beta.slug),
    ];
    expect(reads).toEqual([...once, ...once]);
  });

  it.each([400, 503] as const)(
    'never interprets a partial root scan after HTTP %s',
    async (status) => {
      const reads = mockCategories((read) =>
        read.cursor === 'root-next' ? { status } : tree(read),
      );
      expect(await resolveCategoryPath([], leaf.slug)).toEqual({
        ok: false,
        kind: status === 503 ? 'unavailable' : 'invalid-response',
      });
      expect(reads).toEqual([firstRoot, secondRoot]);
    },
  );

  it('keeps the previous fallback when upstream 404 interrupts the scan', async () => {
    // A 404 response is not a successful exhaustive root scan. The old
    // canonical fallback retries the root walk; never reuse partial results.
    const reads = mockCategories((read, sequence) =>
      sequence === 2 ? { status: 404 } : tree(read),
    );
    expect(await resolveCategoryPath([], leaf.slug)).toEqual({
      ok: true,
      path: [beta, leaf],
    });
    expect(reads).toEqual([
      firstRoot,
      secondRoot,
      firstRoot,
      secondRoot,
      childrenOf(alpha.slug),
      childrenOf(beta.slug),
    ]);
  });

  it('fails closed on a repeated root cursor without traversing children', async () => {
    const reads = mockCategories((read) =>
      read.parent === null && read.cursor !== null
        ? { rows: [beta], next: 'root-next' }
        : tree(read),
    );
    expect(await resolveCategoryPath([], leaf.slug)).toEqual({
      ok: false,
      kind: 'invalid-response',
    });
    expect(reads).toEqual([firstRoot, secondRoot]);
  });

  it('preserves a child collection failure and never substitutes another path', async () => {
    const reads = mockCategories((read) =>
      read.parent === alpha.slug ? { status: 503 } : tree(read),
    );
    expect(await resolveCategoryPath([], leaf.slug)).toEqual({
      ok: false,
      kind: 'unavailable',
    });
    expect(reads).toEqual([firstRoot, secondRoot, childrenOf(alpha.slug)]);
  });
});
