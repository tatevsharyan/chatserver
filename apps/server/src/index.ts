import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { ensureGlobalChat } from './chats/global.js';
import { seedDemoUsers } from './db/seed.js';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);

await runMigrations(db);
await ensureGlobalChat(db);
const seeded = config.SEED_DEMO_USERS ? await seedDemoUsers(db) : false;

const app = await buildApp({ db, config });
app.log.info('migrations applied');
if (seeded) app.log.info('seeded demo users alice@example.com and bob@example.com');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down');
    void app
      .close()
      .then(() => pool.end())
      .finally(() => process.exit(0));
  });
}

await app.listen({ port: config.PORT, host: config.HOST });
