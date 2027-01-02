import { listSelectionAttributes } from './api';
import type { FilterDefinition } from './directories';

async function readDefinitions(
  slug: string,
  tree: boolean,
  codes: Set<string>,
) {
  const definitions = new Map<string, FilterDefinition>();
  const visited = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listSelectionAttributes(slug, cursor, tree);
    if (!page.ok) return null;
    for (const definition of page.data.data) {
      if (codes.has(definition.code))
        definitions.set(definition.code, definition);
    }
    cursor = page.data.meta.nextCursor ?? undefined;
    if (cursor && visited.has(cursor)) return null;
    if (cursor) visited.add(cursor);
  } while (cursor && definitions.size < codes.size);
  return definitions;
}

// Only move a condition when the child publishes the same attribute semantics.
export async function carrySelectionFilters(
  source: string,
  destination: string,
  sourceTree: boolean,
  filters: string[],
) {
  const candidates = filters.slice(0, 40).flatMap((filter) => {
    const match =
      /^([a-z][a-z0-9_]{1,79}):(eq|contains|gte|lte):([\s\S]+)$/.exec(filter);
    return match && filter.length <= 240
      ? [{ filter, code: match[1]!, operator: match[2]!, value: match[3]! }]
      : [];
  });
  const codes = new Set(candidates.map(({ code }) => code));
  if (!codes.size) return [];
  const [before, after] = await Promise.all([
    readDefinitions(source, sourceTree, codes),
    readDefinitions(destination, true, codes),
  ]);
  if (!before || !after) return null;
  return [
    ...new Set(
      candidates
        .filter(({ code, operator, value }) => {
          const a = before.get(code);
          const b = after.get(code);
          if (
            !a ||
            !b ||
            a.label !== b.label ||
            a.valueType !== b.valueType ||
            a.unitCode !== b.unitCode ||
            a.unitLabel !== b.unitLabel ||
            !a.operators.some((op) => op === operator) ||
            !b.operators.some((op) => op === operator)
          )
            return false;
          if (b.valueType !== 'ENUM') return true;
          const label = a.enumOptions?.find(
            (option) => option.code === value,
          )?.label;
          return (
            label !== undefined &&
            b.enumOptions?.some(
              (option) => option.code === value && option.label === label,
            )
          );
        })
        .map(({ filter }) => filter),
    ),
  ];
}
