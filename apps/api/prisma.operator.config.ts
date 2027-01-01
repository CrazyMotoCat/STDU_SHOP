import { defineConfig, env } from 'prisma/config';

// Only the verified per-invocation transport URL is supplied by the operator
// entrypoint. In particular do not reload .env.local or a shadow database URL.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: env('MIGRATION_DATABASE_URL') },
});
