import type { Client } from 'pg';

// Synthetic private fixture only. Create the category and actor first. Deliberately
// publish with the real DB state transitions and enabled triggers rather than
// manufacturing public DTOs or temporarily disabling constraints.
export async function seedM2ScaleCatalog(
  pg: Client,
  categoryId: string,
  actorId: string,
  prefix: string,
) {
  if (!/^m2-scale-[a-z0-9]{6,24}$/.test(prefix))
    throw new Error(
      'M2 scale fixture requires its own unique synthetic prefix.',
    );
  const current = await pg.query<{ db: string }>(
    'SELECT current_database() AS db',
  );
  if (
    !/^(?:catalog_(?:fresh|populated)_[a-f0-9]{10}|stdu_r1_006b_test|stdu_m2_[a-z0-9_]+_test)$/.test(
      current.rows[0]?.db ?? '',
    )
  )
    throw new Error('M2 scale fixture refuses a non-disposable database.');
  const brandSlug = (i: number) =>
    `${prefix}-brand-${String(i).padStart(2, '0')}`;
  const productSlug = (i: number) => `${prefix}-${String(i).padStart(3, '0')}`;
  await pg.query('BEGIN');
  try {
    await pg.query(
      `INSERT INTO brand(id,slug,name,state)
       SELECT gen_random_uuid(), $1 || '-brand-' || lpad(n::text,2,'0'),
              $1 || ' brand ' || lpad(n::text,2,'0'), 'ACTIVE'
       FROM generate_series(1,25) n`,
      [prefix],
    );
    const inserted = await pg.query<{ id: string }>(
      `INSERT INTO catalog_product(id,brand_id,slug,publication_state,manufacturer_name,original_part_number)
       SELECT gen_random_uuid(), b.id, $1 || '-' || lpad(n::text,3,'0'), 'DRAFT', 'M2 fixture', upper($1) || '-PN-' || lpad(n::text,3,'0')
       FROM generate_series(1,125) n JOIN brand b
       ON b.slug=$1 || '-brand-' || lpad((1+((n-1)/5))::text,2,'0')
       RETURNING id::text`,
      [prefix],
    );
    const ids = inserted.rows.map(({ id }) => id);
    if (ids.length !== 125) throw new Error('Incomplete M2 product inventory.');
    const revision = await pg.query(
      `INSERT INTO catalog_product_revision
         (id,product_id,revision_no,brand_id,category_id,state,display_name,
          brand_name_snapshot,brand_slug_snapshot,category_name_snapshot,
          category_slug_snapshot,created_by_user_id,manufacturer_name_snapshot,original_part_number_snapshot)
       SELECT gen_random_uuid(),p.id,1,p.brand_id,c.id,'DRAFT',p.slug,
         b.name,b.slug,c.name,c.slug,$3::uuid,p.manufacturer_name,p.original_part_number
       FROM catalog_product p JOIN brand b ON b.id=p.brand_id
       CROSS JOIN category c WHERE p.id=ANY($1::uuid[]) AND c.id=$2::uuid`,
      [ids, categoryId, actorId],
    );
    if (revision.rowCount !== ids.length)
      throw new Error('Missing fixture category.');
    await pg.query(
      `UPDATE catalog_product p SET current_draft_revision_id=r.id,version=p.version+1
       FROM catalog_product_revision r WHERE p.id=ANY($1::uuid[]) AND r.product_id=p.id`,
      [ids],
    );
    // Late group: equal/different values, literal zero, an unknown value
    // and one shared boolean. Missing is represented by the absence of a row.
    await pg.query(
      `INSERT INTO attribute_definition(id,category_id,code,label,value_type,unit_code,unit_label,filterable,searchable,comparable,state)
       VALUES (gen_random_uuid(),$1,'m2_scale_current','Fixture nominal current','INTEGER','a','A',true,false,true,'ACTIVE'),
              (gen_random_uuid(),$1,'m2_scale_common','Fixture shared property','BOOLEAN',NULL,NULL,false,false,true,'ACTIVE')`,
      [categoryId],
    );
    await pg.query(
      `INSERT INTO product_attribute_value(product_revision_id,category_id,attribute_definition_id,value_type,
         code_snapshot,label_snapshot,unit_code_snapshot,unit_label_snapshot,filterable_snapshot,
         searchable_snapshot,comparable_snapshot,numeric_value,boolean_value)
       SELECT p.current_draft_revision_id,d.category_id,d.id,d.value_type,d.code,d.label,d.unit_code,d.unit_label,
              d.filterable,d.searchable,d.comparable,
              CASE WHEN d.value_type='INTEGER' THEN CASE right(p.slug,3) WHEN '121' THEN 0 WHEN '123' THEN 32 ELSE 16 END END,
              CASE WHEN d.value_type='BOOLEAN' THEN true END
       FROM catalog_product p JOIN attribute_definition d ON d.category_id=$2::uuid AND d.code IN ('m2_scale_current','m2_scale_common')
       WHERE p.id=ANY($1::uuid[]) AND right(p.slug,3) IN ('121','122','123','124','125')
             AND NOT (d.value_type='INTEGER' AND right(p.slug,3)='122')`,
      [ids, categoryId],
    );
    await pg.query(
      `UPDATE catalog_product_revision r SET state='PENDING_REVIEW',
       submitted_by_user_id=$2::uuid,submitted_at=transaction_timestamp()
       FROM catalog_product p WHERE p.id=ANY($1::uuid[]) AND p.current_draft_revision_id=r.id`,
      [ids, actorId],
    );
    await pg.query(
      `UPDATE catalog_product SET pending_revision_id=current_draft_revision_id,
       current_draft_revision_id=NULL,publication_state='PENDING_REVIEW',version=version+1
       WHERE id=ANY($1::uuid[])`,
      [ids],
    );
    await pg.query(
      `UPDATE catalog_product_revision r SET state='PUBLISHED',decision='PUBLISH',
       decided_by_user_id=$2::uuid,decided_at=transaction_timestamp(),published_at=transaction_timestamp()
       FROM catalog_product p WHERE p.id=ANY($1::uuid[]) AND p.pending_revision_id=r.id`,
      [ids, actorId],
    );
    await pg.query(
      `UPDATE catalog_product SET published_revision_id=pending_revision_id,
       pending_revision_id=NULL,publication_state='PUBLISHED',version=version+1
       WHERE id=ANY($1::uuid[])`,
      [ids],
    );
    await pg.query('COMMIT');
    return {
      products: Array.from({ length: 125 }, (_, i) => productSlug(i + 1)),
      brands: Array.from({ length: 25 }, (_, i) => brandSlug(i + 1)),
    };
  } catch (error) {
    await pg.query('ROLLBACK');
    throw error;
  }
}
