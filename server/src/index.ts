import 'dotenv/config';
import { createApp } from './app';
import { closeDb, getDb, runMigrations } from './db/client';
import { startPkoDailyCron } from './pko/syncService';
import { ensureUserSettings } from './repository';

async function bootstrap() {
  const port = Number(process.env.PORT) || 8080;
  const host = '0.0.0.0';

  console.log('[wealthpulse] Connecting to PostgreSQL and running Drizzle migrations...');
  const db = getDb();
  await runMigrations(db);
  await ensureUserSettings(db);
  console.log('[wealthpulse] Database schema is up to date.');

  const cronTask = startPkoDailyCron(db);

  const app = createApp({ db });
  const server = app.listen(port, host, () => {
    console.log(`[wealthpulse] Server listening on http://${host}:${port}`);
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
