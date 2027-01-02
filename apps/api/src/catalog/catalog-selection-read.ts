import { Prisma } from '../generated/prisma/client.js';

type ValueType = 'TEXT' | 'DECIMAL' | 'INTEGER' | 'BOOLEAN' | 'ENUM';
type Option = { code: string; label: string };
type DefinitionRow = {
  id: string;
  code: string;
  label: string;
  valueType: ValueType;
  unitCode: string | null;
  unitLabel: string | null;
  enumOptions: Option[] | null;
};

export type SelectionDefinition = Omit<DefinitionRow, 'id'> & {
  ids: string[];
};

export async function readSelectionDefinitions(
  tx: Prisma.TransactionClient,
  eligibleFrom: Prisma.Sql,
  codes?: string[],
  after?: string,
) {
  const requested = codes
    ? Prisma.sql`d.code IN (${Prisma.join(codes)})`
    : Prisma.sql`TRUE`;
  const afterCode =
    after === undefined
      ? Prisma.sql`TRUE`
      : Prisma.sql`d.code COLLATE "C" > ${after}`;
  const rows = await tx.$queryRaw<DefinitionRow[]>`
    WITH public_values AS MATERIALIZED (
      SELECT v.attribute_definition_id,v.label_snapshot,v.value_type,
        v.unit_code_snapshot,v.unit_label_snapshot,v.enum_code_value,v.enum_label_snapshot,
        eligible.published_at,eligible.slug
      FROM (SELECT r.id,r.category_id,r.published_at,p.slug ${eligibleFrom}) eligible
      JOIN product_attribute_value v ON v.product_revision_id=eligible.id
        AND v.category_id=eligible.category_id AND v.filterable_snapshot
      JOIN attribute_definition d ON d.id=v.attribute_definition_id AND d.category_id=v.category_id
        AND d.state='ACTIVE' AND d.filterable AND ${requested} AND ${afterCode}
    ),
    snapshots AS (
      SELECT DISTINCT ON (attribute_definition_id) attribute_definition_id,label_snapshot,
        value_type,unit_code_snapshot,unit_label_snapshot
      FROM public_values
      ORDER BY attribute_definition_id,published_at DESC NULLS LAST,slug COLLATE "C"
    )
    SELECT d.id::text,d.code,s.label_snapshot AS label,s.value_type AS "valueType",
      s.unit_code_snapshot AS "unitCode",s.unit_label_snapshot AS "unitLabel",e.options AS "enumOptions"
    FROM snapshots s JOIN attribute_definition d ON d.id=s.attribute_definition_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('code',option.code,'label',option.label)) AS options
      FROM (
        SELECT DISTINCT ON (v.enum_code_value COLLATE "C")
          v.enum_code_value AS code,v.enum_label_snapshot AS label
        FROM public_values v
        WHERE d.value_type='ENUM' AND v.attribute_definition_id=d.id
          AND v.enum_code_value IS NOT NULL AND v.enum_label_snapshot IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(d.enum_options) allowed(value)
            WHERE allowed.value->>'code'=v.enum_code_value
          )
        ORDER BY v.enum_code_value COLLATE "C",v.published_at DESC NULLS LAST,v.slug COLLATE "C"
        LIMIT 201
      ) option
    ) e ON d.value_type='ENUM'
    ORDER BY d.code COLLATE "C", d.id
  `;

  const definitions = new Map<string, SelectionDefinition>();
  const excluded = new Set<string>();
  for (const { id, enumOptions, ...row } of rows) {
    if (excluded.has(row.code)) continue;
    const previous = definitions.get(row.code);
    const incompatible =
      previous &&
      (previous.label !== row.label ||
        previous.valueType !== row.valueType ||
        previous.unitCode !== row.unitCode ||
        previous.unitLabel !== row.unitLabel);
    const options = new Map(
      (previous?.enumOptions ?? []).map(({ code, label }) => [code, label]),
    );
    const mismatch = enumOptions?.some(
      ({ code, label }) => options.has(code) && options.get(code) !== label,
    );
    for (const { code, label } of enumOptions ?? []) options.set(code, label);
    if (
      incompatible ||
      mismatch ||
      (row.valueType === 'ENUM' && (!options.size || options.size > 200))
    ) {
      definitions.delete(row.code);
      excluded.add(row.code);
      continue;
    }
    definitions.set(row.code, {
      ...row,
      ids: [...(previous?.ids ?? []), id],
      enumOptions:
        row.valueType === 'ENUM'
          ? [...options.keys()]
              .sort()
              .map((code) => ({ code, label: options.get(code)! }))
          : null,
    });
  }
  return definitions;
}

export function selectionDefinitionIds(definition: SelectionDefinition) {
  return Prisma.sql`v.attribute_definition_id IN (${Prisma.join(definition.ids.map((id) => Prisma.sql`${id}::uuid`))})`;
}

export async function readSelectionFacet(
  tx: Prisma.TransactionClient,
  from: Prisma.Sql,
  definition: SelectionDefinition,
) {
  const { code, valueType, enumOptions } = definition;
  if (valueType === 'TEXT')
    return { code, valueType, status: 'unsupported', values: [] };
  const numeric = valueType === 'DECIMAL' || valueType === 'INTEGER';
  const value = numeric
    ? Prisma.sql`trim_scale(v.numeric_value)::text`
    : valueType === 'BOOLEAN'
      ? Prisma.sql`v.boolean_value::text`
      : Prisma.sql`v.enum_code_value`;
  const valid =
    valueType === 'ENUM'
      ? Prisma.sql`AND v.enum_code_value IN (${Prisma.join(enumOptions!.map(({ code }) => code))})`
      : Prisma.empty;
  const order = numeric
    ? Prisma.sql`choice.value::numeric`
    : Prisma.sql`choice.value COLLATE "C"`;
  const rows = await tx.$queryRaw<{ value: string; count: bigint }[]>`
    SELECT choice.value,count(DISTINCT eligible.id)::bigint AS count
    FROM (SELECT r.id,r.category_id ${from}) eligible
    JOIN product_attribute_value v ON v.product_revision_id=eligible.id
      AND v.category_id=eligible.category_id AND v.filterable_snapshot
    CROSS JOIN LATERAL (VALUES (${value})) AS choice(value)
    WHERE ${selectionDefinitionIds(definition)} AND choice.value IS NOT NULL ${valid}
    GROUP BY choice.value ORDER BY ${order} LIMIT 201
  `;
  if (rows.length > 200)
    return { code, valueType, status: 'limit_exceeded', values: [] };
  return {
    code,
    valueType,
    status: 'complete',
    values: rows.map(({ value, count }) => ({ value, count: Number(count) })),
  };
}

export async function readSelectionBrands(
  tx: Prisma.TransactionClient,
  from: Prisma.Sql,
  selectedSlug: string | undefined,
) {
  type Brand = { slug: string; name: string; count: bigint };
  const rows = await tx.$queryRaw<Brand[]>`
    SELECT b.slug,b.name,count(*)::bigint AS count ${from} AND b.slug IS NOT NULL
    GROUP BY b.slug,b.name ORDER BY b.slug COLLATE "C" LIMIT 201
  `;
  let selected = rows.find(({ slug }) => slug === selectedSlug);
  if (!selected && selectedSlug) {
    [selected] = await tx.$queryRaw<Brand[]>`
      SELECT candidate.slug,candidate.name,
        (SELECT count(*)::bigint ${from} AND r.brand_id=candidate.id) AS count
      FROM brand candidate WHERE candidate.slug=${selectedSlug} AND candidate.state='ACTIVE'
    `;
  }
  const map = ({ slug, name, count }: Brand) => ({
    slug,
    name,
    count: Number(count),
  });
  return {
    status: rows.length > 200 ? 'limited' : 'complete',
    values: rows.slice(0, 200).map(map),
    selected: selected ? map(selected) : null,
  };
}
