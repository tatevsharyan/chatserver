import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REMEMBER_TTL_MS, SHORT_TTL_MS } from '../src/auth/sessions.js';
import { sessions, users } from '../src/db/schema.js';
import { DEMO_PASSWORD, seedDemoUsers } from '../src/db/seed.js';
import { createTestApp, resetDb, type TestContext } from './helpers.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx.db);
});

const ALICE = { email: 'Alice@Example.com', username: 'alice', password: 'correct-horse' };

function post(url: string, payload?: object, sid?: string) {
  return ctx.app.inject({
    method: 'POST',
    url,
    ...(payload ? { payload } : {}),
    ...(sid ? { cookies: { sid } } : {}),
  });
}

function me(sid?: string) {
  return ctx.app.inject({ method: 'GET', url: '/me', ...(sid ? { cookies: { sid } } : {}) });
}

function sidCookie(res: Awaited<ReturnType<typeof post>>) {
  const cookie = res.cookies.find((c) => c.name === 'sid');
  expect(cookie, 'sid cookie').toBeDefined();
  return cookie!;
}

async function register(remember = false) {
  const res = await post('/auth/register', { ...ALICE, remember });
  expect(res.statusCode).toBe(201);
  return sidCookie(res).value;
}

async function login(remember = false) {
  const res = await post('/auth/login', {
    email: ALICE.email,
    password: ALICE.password,
    remember,
  });
  expect(res.statusCode).toBe(200);
  return sidCookie(res).value;
}

describe('register', () => {
  it('creates the user, signs in and sets an httpOnly session cookie', async () => {
    const res = await post('/auth/register', ALICE);
    expect(res.statusCode).toBe(201);
    expect(res.json().user).toMatchObject({ email: 'alice@example.com', username: 'alice' });

    const cookie = sidCookie(res);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(cookie.maxAge).toBeUndefined(); // browser-session cookie

    const meRes = await me(cookie.value);
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.username).toBe('alice');
  });

  it('stores only a hash of the session token', async () => {
    const sid = await register();
    const rows = await ctx.db.select().from(sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).not.toBe(sid);
    expect(rows[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects a taken email regardless of case (R1)', async () => {
    await register();
    const res = await post('/auth/register', {
      ...ALICE,
      email: 'ALICE@example.COM',
      username: 'alice2',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('email_taken');
  });

  it('rejects a taken username regardless of case (R1)', async () => {
    await register();
    const res = await post('/auth/register', {
      ...ALICE,
      email: 'other@example.com',
      username: 'ALICE',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('username_taken');
  });

  it('validates the body', async () => {
    const res = await post('/auth/register', { email: 'nope', username: 'a b', password: 'short' });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error).toBe('validation_error');
    expect(body.issues.map((i: { path: string }) => i.path).sort()).toEqual([
      'email',
      'password',
      'username',
    ]);
  });

  it('accepts JSON only', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/auth/register',
      headers: { 'content-type': 'text/plain' },
      payload: JSON.stringify(ALICE),
    });
    expect(res.statusCode).toBe(415);
  });
});

describe('login', () => {
  beforeEach(async () => {
    await register();
  });

  it('signs in with the right password', async () => {
    const sid = await login();
    expect((await me(sid)).statusCode).toBe(200);
  });

  it('returns the same 401 for a wrong password and an unknown email', async () => {
    const wrongPw = await post('/auth/login', { email: ALICE.email, password: 'wrong-password' });
    const unknown = await post('/auth/login', {
      email: 'nobody@example.com',
      password: ALICE.password,
    });
    expect(wrongPw.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrongPw.json()).toEqual(unknown.json());
    expect(wrongPw.cookies.find((c) => c.name === 'sid')).toBeUndefined();
  });

  it('"keep me signed in" gives a 30-day cookie and session', async () => {
    const res = await post('/auth/login', {
      email: ALICE.email,
      password: ALICE.password,
      remember: true,
    });
    const cookie = sidCookie(res);
    expect(cookie.maxAge).toBe(REMEMBER_TTL_MS / 1000);

    const [row] = await ctx.db.select().from(sessions).where(eq(sessions.remember, true));
    const ttl = row!.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(REMEMBER_TTL_MS - 60_000);
    expect(ttl).toBeLessThanOrEqual(REMEMBER_TTL_MS);
  });

  it('without "keep me signed in" gives a browser-session cookie and a 12-hour session', async () => {
    const res = await post('/auth/login', { email: ALICE.email, password: ALICE.password });
    expect(sidCookie(res).maxAge).toBeUndefined();

    const rows = await ctx.db.select().from(sessions).where(eq(sessions.remember, false));
    const newest = rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]!;
    const ttl = newest.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(SHORT_TTL_MS - 60_000);
    expect(ttl).toBeLessThanOrEqual(SHORT_TTL_MS);
  });

  it('replaces the session the browser already had', async () => {
    const first = await login();
    const res = await post('/auth/login', { email: ALICE.email, password: ALICE.password }, first);
    expect(res.statusCode).toBe(200);
    expect((await me(first)).statusCode).toBe(401);
    expect((await me(sidCookie(res).value)).statusCode).toBe(200);
  });
});

describe('logout', () => {
  it('ends only this browser’s session (R2)', async () => {
    const browserA = await register();
    const browserB = await login(true);

    const res = await post('/auth/logout', undefined, browserA);
    expect(res.statusCode).toBe(204);
    const cleared = sidCookie(res);
    expect(cleared.value).toBe('');

    expect((await me(browserA)).statusCode).toBe(401);
    expect((await me(browserB)).statusCode).toBe(200);
    expect(await ctx.db.select().from(sessions)).toHaveLength(1);
  });

  it('is a no-op without a session', async () => {
    expect((await post('/auth/logout')).statusCode).toBe(204);
  });
});

describe('session cookie', () => {
  it('is required for /me', async () => {
    expect((await me()).statusCode).toBe(401);
  });

  it('is cleared when it is unknown', async () => {
    const res = await me('not-a-real-token');
    expect(res.statusCode).toBe(401);
    expect(sidCookie(res).value).toBe('');
  });

  it('stops working once the session expires', async () => {
    const sid = await register();
    await ctx.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await me(sid)).statusCode).toBe(401);
  });

  it('slides the expiry forward and re-sends a remembered cookie', async () => {
    const sid = await register(true);
    const old = new Date(Date.now() - 10 * 60_000);
    await ctx.db.update(sessions).set({ lastSeenAt: old, expiresAt: new Date(Date.now() + 1000) });

    const res = await me(sid);
    expect(res.statusCode).toBe(200);
    expect(sidCookie(res)).toMatchObject({ value: sid, maxAge: REMEMBER_TTL_MS / 1000 });

    const [row] = await ctx.db.select().from(sessions);
    expect(row!.lastSeenAt.getTime()).toBeGreaterThan(old.getTime());
    expect(row!.expiresAt.getTime()).toBeGreaterThan(Date.now() + REMEMBER_TTL_MS - 60_000);
  });
});

describe('demo seed', () => {
  it('creates alice and bob once, only into an empty database', async () => {
    expect(await seedDemoUsers(ctx.db)).toBe(true);
    expect(await seedDemoUsers(ctx.db)).toBe(false);
    expect(await ctx.db.select().from(users)).toHaveLength(2);

    const res = await post('/auth/login', { email: 'bob@example.com', password: DEMO_PASSWORD });
    expect(res.statusCode).toBe(200);
  });
});
