import { execSync } from 'node:child_process';
import pg from 'pg';

/**
 * Runs once before the e2e suite: creates the test database if needed and
 * applies all migrations to it. The suite never touches the dev database.
 */
export default async function setup(): Promise<void> {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl)
    throw new Error('TEST_DATABASE_URL is not set (see vitest.config.e2e.ts)');

  const url = new URL(testUrl);
  const dbName = url.pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(dbName))
    throw new Error(`Unsafe test database name: ${dbName}`);

  const adminUrl = new URL(testUrl);
  adminUrl.pathname = '/postgres';
  const client = new pg.Client({ connectionString: adminUrl.toString() });
  await client.connect();
  const exists = await client.query(
    'SELECT 1 FROM pg_database WHERE datname = $1',
    [dbName],
  );
  if (exists.rowCount === 0) await client.query(`CREATE DATABASE "${dbName}"`);
  await client.end();

  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: testUrl },
  });
}
