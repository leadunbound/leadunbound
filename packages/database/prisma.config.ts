import { defineConfig } from 'prisma/config';

// Only the migration role is ever given to the Prisma CLI.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATION_DATABASE_URL ?? 'postgresql://unset:unset@localhost:1/unset' },
});
