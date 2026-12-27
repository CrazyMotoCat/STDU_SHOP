import { Prisma } from '../generated/prisma/client.js';

/**
 * R1-004 §5: after the current published revision, select the newest
 * RETURNED/REJECTED revision of this same product by highest revisionNo.
 * Keep the strict timestamp eligibility comparison in PostgreSQL (native
 * timestamptz(6)), never a JS Date; revisionNo is unique per product.
 * Call sites supply only static SQL column refs or parameterized UUID values.
 */
export function latestTerminalRevisionIdSql(
  productId: Prisma.Sql,
  publishedRevisionId: Prisma.Sql,
): Prisma.Sql {
  return Prisma.sql`(
    SELECT terminal.id
    FROM catalog_product_revision AS terminal
    LEFT JOIN catalog_product_revision AS published
      ON published.product_id=${productId} AND published.id=${publishedRevisionId}
    WHERE terminal.product_id=${productId}
      AND terminal.state IN ('RETURNED','REJECTED')
      AND (${publishedRevisionId} IS NULL OR terminal.created_at>published.created_at)
    ORDER BY terminal.revision_no DESC,terminal.created_at DESC,terminal.id DESC
    LIMIT 1
  )`;
}
