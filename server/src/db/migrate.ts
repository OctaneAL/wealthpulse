import 'dotenv/config';
import { closeDb, runMigrations } from './client';

async function main() {
  console.log('[db] Running Drizzle SQL migrations...');
  await runMigrations();
  console.log('[db] Migrations complete.');
  await closeDb();
}

main().catch((err) => {
  console.error('[db] Migration failed:', err);
  process.exit(1);
});
