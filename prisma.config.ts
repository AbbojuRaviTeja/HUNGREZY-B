import 'dotenv/config';
import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'node dist/scripts/seed.js',
  },
  typedSql: {
    path: 'prisma/sql',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
