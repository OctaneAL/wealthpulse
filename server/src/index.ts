import 'dotenv/config';
import { createApp } from './app';
import { closeDb, getDb, runMigrations } from './db/client';
import {
  repairMisclassifiedMobilTransactions,
  startPkoDailyCron,
} from './pko/syncService';
import { ensureUserSettings } from './repository';

async function bootstrap() {
  const port = Number(process.env.PORT) || 8080;
  const host = '0.0.0.0';

  if (
    process.env.NODE_ENV === 'production' &&
    !process.env.ADMIN_PASSWORD_HASH &&
    (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD === 'change-me-immediately')
  ) {
    console.warn(
      '[wealthpulse] SECURITY WARNING: Production server is running with default or unset ADMIN_PASSWORD. Configure ADMIN_PASSWORD_HASH or a strong ADMIN_PASSWORD.'
    );
  }

  console.log('[wealthpulse] Connecting to PostgreSQL and running Drizzle migrations...');
  const db = getDb();
  await runMigrations(db);
  await ensureUserSettings(db);
  console.log('[wealthpulse] Database schema is up to date.');

  const cronTask = startPkoDailyCron(db);

  const app = createApp({ db });
  const server = app.listen(port, host, () => {
    console.log(`[wealthpulse] Server listening on http://${host}:${port}`);
    void repairMisclassifiedMobilTransactions(db).catch((err) => {
      console.warn('[wealthpulse] Background "Mobil" merchant repair skipped:', err);
    });
  });

  const shutdown = async (signal: string) => {
    console.log(`[wealthpulse] Received ${signal}, shutting down gracefully...`);
    cronTask?.stop();
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('[wealthpulse] Fatal startup error:', err);
  process.exit(1);
});
