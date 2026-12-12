import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import * as schema from './schema';

const { Pool } = pg;

export type AppDb = NodePgDatabase<typeof schema>;

let poolInstance: pg.Pool | null = null;
let dbInstance: AppDb | null = null;

export function getDbPool(): pg.Pool {
  if (poolInstance) return poolInstance;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL environment variable is required. See .env.example for configuration.'
    );
  }

  const useSsl =
    process.env.NODE_ENV === 'production' &&
    !connectionString.includes('localhost') &&
    !connectionString.includes('127.0.0.1') &&
    !connectionString.includes('sslmode=disable');

  poolInstance = new Pool({
    connectionString,
    max: 10,
    ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  return poolInstance;
}

export function getDb(): AppDb {
  if (dbInstance) return dbInstance;
  dbInstance = drizzle(getDbPool(), { schema });
  return dbInstance;
}

export function resolveMigrationsFolder(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'server/drizzle'),
    path.resolve(currentDir, '../drizzle'),
    path.resolve(currentDir, '../../drizzle'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'meta', '_journal.json'))) {
      return dir;
    }
  }

  return candidates[0];
}

export async function runMigrations(targetDb: AppDb = getDb()): Promise<void> {
  const migrationsFolder = resolveMigrationsFolder();
  await migrate(targetDb, { migrationsFolder });
}

export async function closeDb(): Promise<void> {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
    dbInstance = null;
  }
}
