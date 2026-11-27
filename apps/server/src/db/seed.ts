import { count } from 'drizzle-orm';
import { hashPassword } from '../auth/password.js';
import type { Db } from './client.js';
import { users } from './schema.js';

export const DEMO_PASSWORD = 'password123';
const DEMO_USERS = [
  { email: 'alice@example.com', username: 'alice' },
  { email: 'bob@example.com', username: 'bob' },
];

/** Creates alice and bob on first start (empty users table). Returns true if seeded. */
export async function seedDemoUsers(db: Db): Promise<boolean> {
  const [row] = await db.select({ n: count() }).from(users);
  if (row && row.n > 0) return false;

  const passwordHash = await hashPassword(DEMO_PASSWORD);
  await db
    .insert(users)
    .values(DEMO_USERS.map((u) => ({ ...u, passwordHash })))
    .onConflictDoNothing();
  return true;
}
