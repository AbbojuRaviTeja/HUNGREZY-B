// Proves the migrations build the schema from nothing: creates an empty
// database, applies every migration with `prisma migrate deploy`, then asks
// Prisma to diff that database against prisma/schema.prisma. Any difference
// (drift) fails the run. The scratch database is dropped afterwards.
//
//   npm run db:verify          (uses DATABASE_URL's server and credentials)
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import pg from 'pg';

const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');

const base = process.env.DATABASE_URL;
if (!base) throw new Error('DATABASE_URL is not set');
const name = `hungrezy_verify_${process.pid}`;
const admin = new URL(base);
admin.pathname = '/postgres';
const fresh = new URL(base);
fresh.pathname = `/${name}`;

const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
const run = (args) =>
  execFileSync(process.execPath, [prismaCli, ...args], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: fresh.toString() },
  });

let ok = false;
try {
  await client.query(`CREATE DATABASE "${name}"`);
  console.log(`created empty database ${name}`);
  run(['migrate', 'deploy']);
  run([
    'migrate',
    'diff',
    '--from-config-datasource',
    '--to-schema',
    'prisma/schema.prisma',
    '--exit-code',
  ]);
  ok = true;
  console.log('fresh migration matches prisma/schema.prisma: no drift');
} catch (error) {
  console.error(
    'verification failed:',
    error instanceof Error ? error.message : error,
  );
} finally {
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.end();
}
process.exit(ok ? 0 : 1);
