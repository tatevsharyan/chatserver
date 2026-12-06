import { WsCloseCode, type SessionsResponse } from '@chat/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { passwordResets, sessions } from '../src/db/schema.js';
import {
  createTestApp,
  registerUser,
  resetDb,
  type TestContext,
  type TestUser,
} from './helpers.js';
import { closeAllSockets, openReadySocket } from './ws-client.js';

let ctx: TestContext;
let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx.db);
  ctx.mail.length = 0;
  alice = await registerUser(ctx.app, 'alice');
  bob = await registerUser(ctx.app, 'bob');
});
afterEach(async () => {
  await closeAllSockets(ctx.app);
});

const PASSWORD = 'correct-horse';

function as(sid: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) {
  return ctx.app.inject({ method, url, cookies: { sid }, ...(payload ? { payload } : {}) });
}
function post(url: string, payload: object) {
  return ctx.app.inject({ method: 'POST', url, payload });
}

/** Signs in again as `username`: a second browser, i.e. a second session. */
async function login(username: string, password = PASSWORD, userAgent = 'Test/2') {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { 'user-agent': userAgent },
    payload: { email: `${username}@example.com`, password },
  });
  return { res, sid: res.cookies.find((c) => c.name === 'sid')?.value };
}
async function secondSession(username: string): Promise<string> {
  const { res, sid } = await login(username);
  expect(res.statusCode).toBe(200);
  return sid!;
}

async function sessionsOf(sid: string) {
  const res = await as(sid, 'GET', '/sessions');
  expect(res.statusCode).toBe(200);
  return (res.json() as SessionsResponse).sessions;
}
const isSignedIn = async (sid: string) => (await as(sid, 'GET', '/me')).statusCode === 200;

/** The token in the newest reset e-mail. */
function tokenFromMail(): string {
  const text = ctx.mail.at(-1)!.text;
  return /#\/reset\/([A-Za-z0-9_-]+)/.exec(text)![1]!;
}

describe('sessions screen', () => {
  it('lists only my sessions, newest use first, marking this browser', async () => {
    const other = await secondSession('alice');
    const list = await sessionsOf(alice.sid);
    expect(list).toHaveLength(2);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    const mine = await ctx.db.select().from(sessions).where(eq(sessions.userId, alice.id));
    expect(list.map((s) => s.id).sort()).toEqual(mine.map((s) => s.id).sort());
    expect(list.find((s) => !s.current)!.userAgent).toBe('Test/2');
    // From the other browser, that one is current.
    const fromOther = await sessionsOf(other);
    expect(fromOther.find((s) => s.current)!.id).toBe(list.find((s) => !s.current)!.id);
  });

  it('needs a session', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/sessions' })).statusCode).toBe(401);
  });

  it('revoking another browser ends only that session and closes only its tabs (R2)', async () => {
    const other = await secondSession('alice');
    const here = await openReadySocket(ctx.app, alice.sid);
    const there = await openReadySocket(ctx.app, other);
    const otherId = (await sessionsOf(alice.sid)).find((s) => !s.current)!.id;

    const res = await as(alice.sid, 'DELETE', `/sessions/${otherId}`);
    expect(res.statusCode).toBe(204);
    expect(res.cookies.find((c) => c.name === 'sid')).toBeUndefined();

    expect((await there.closed).code).toBe(WsCloseCode.SessionEnded);
    expect(await isSignedIn(other)).toBe(false);
    expect(await isSignedIn(alice.sid)).toBe(true);
    await here.expectSilence();
    expect(ctx.app.realtime.size).toBe(1);
  });

  it("can't see or revoke someone else's session: 404", async () => {
    const [bobSession] = await sessionsOf(bob.sid);
    expect((await as(alice.sid, 'DELETE', `/sessions/${bobSession!.id}`)).statusCode).toBe(404);
    expect(await isSignedIn(bob.sid)).toBe(true);
    expect((await as(alice.sid, 'DELETE', '/sessions/not-a-uuid')).statusCode).toBe(400);
  });

  it('revoking this browser signs it out and clears the cookie', async () => {
    const [current] = await sessionsOf(alice.sid);
    const res = await as(alice.sid, 'DELETE', `/sessions/${current!.id}`);
    expect(res.statusCode).toBe(204);
    expect(res.cookies.find((c) => c.name === 'sid')?.value).toBe('');
    expect(await isSignedIn(alice.sid)).toBe(false);
  });

  it('"sign out all other sessions" keeps only this one', async () => {
    const s2 = await secondSession('alice');
    const s3 = await secondSession('alice');
    const tab = await openReadySocket(ctx.app, s2);

    const res = await as(alice.sid, 'POST', '/sessions/revoke-others');
    expect(res.json()).toEqual({ revoked: 2 });
    expect((await tab.closed).code).toBe(WsCloseCode.SessionEnded);
    expect(await isSignedIn(s2)).toBe(false);
    expect(await isSignedIn(s3)).toBe(false);
    expect(await isSignedIn(alice.sid)).toBe(true);
    expect(await isSignedIn(bob.sid)).toBe(true);
  });
});

describe('password change', () => {
  const change = (sid: string, currentPassword: string, newPassword: string) =>
    as(sid, 'POST', '/auth/password/change', { currentPassword, newPassword });

  it('refuses a wrong current password and changes nothing', async () => {
    const res = await change(alice.sid, 'wrong-password', 'new-password-1');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('wrong_password');
    expect((await login('alice')).res.statusCode).toBe(200);
  });

  it('checks the new password rules', async () => {
    expect((await change(alice.sid, PASSWORD, 'short')).statusCode).toBe(400);
  });

  it('needs a session', async () => {
    const res = await post('/auth/password/change', {
      currentPassword: PASSWORD,
      newPassword: 'new-password-1',
    });
    expect(res.statusCode).toBe(401);
  });

  it('sets the password, keeps this session and signs out the others', async () => {
    const other = await secondSession('alice');
    const tab = await openReadySocket(ctx.app, other);

    expect((await change(alice.sid, PASSWORD, 'new-password-1')).statusCode).toBe(204);
    expect((await tab.closed).code).toBe(WsCloseCode.SessionEnded);
    expect(await isSignedIn(other)).toBe(false);
    expect(await isSignedIn(alice.sid)).toBe(true);
    expect((await login('alice')).res.statusCode).toBe(401);
    expect((await login('alice', 'new-password-1')).res.statusCode).toBe(200);
    expect(await isSignedIn(bob.sid)).toBe(true);
  });

  it('cancels reset links e-mailed before the change', async () => {
    await post('/auth/password/forgot', { email: 'alice@example.com' });
    const token = tokenFromMail();
    await change(alice.sid, PASSWORD, 'new-password-1');
    const res = await post('/auth/password/reset', { token, newPassword: 'new-password-2' });
    expect(res.statusCode).toBe(400);
  });
});

describe('password reset', () => {
  const forgot = (email: string) => post('/auth/password/forgot', { email });
  const reset = (token: string, newPassword = 'new-password-1') =>
    post('/auth/password/reset', { token, newPassword });

  it('answers 204 for an unknown email and sends nothing', async () => {
    const res = await forgot('nobody@example.com');
    expect(res.statusCode).toBe(204);
    expect(ctx.mail).toEqual([]);
  });

  it('e-mails a one-time link to the account (email matched case-insensitively)', async () => {
    expect((await forgot('Alice@Example.com')).statusCode).toBe(204);
    expect(ctx.mail).toHaveLength(1);
    const mail = ctx.mail[0]!;
    expect(mail.to).toBe('alice@example.com');
    expect(mail.text).toContain('http://localhost:3000/#/reset/');
    expect(mail.text).not.toContain(PASSWORD);
    // Only the hash is stored.
    const [row] = await ctx.db.select().from(passwordResets);
    expect(row!.tokenHash).not.toBe(tokenFromMail());
  });

  it('sets the new password, works once, and signs out every session', async () => {
    const other = await secondSession('alice');
    const tab = await openReadySocket(ctx.app, alice.sid);
    await forgot('alice@example.com');
    const token = tokenFromMail();

    const res = await reset(token);
    expect(res.statusCode).toBe(204);
    expect((await tab.closed).code).toBe(WsCloseCode.SessionEnded);
    expect(await isSignedIn(alice.sid)).toBe(false);
    expect(await isSignedIn(other)).toBe(false);
    expect(await isSignedIn(bob.sid)).toBe(true);
    expect((await login('alice')).res.statusCode).toBe(401);
    expect((await login('alice', 'new-password-1')).res.statusCode).toBe(200);

    const again = await reset(token, 'new-password-2');
    expect(again.statusCode).toBe(400);
    expect(again.json().error).toBe('invalid_token');
  });

  it('refuses an unknown or expired token', async () => {
    expect((await reset('made-up-token')).statusCode).toBe(400);
    await forgot('alice@example.com');
    await ctx.db.update(passwordResets).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await reset(tokenFromMail())).statusCode).toBe(400);
    expect((await login('alice')).res.statusCode).toBe(200);
  });

  it('checks the new password rules before using the token', async () => {
    await forgot('alice@example.com');
    const token = tokenFromMail();
    expect((await reset(token, 'short')).statusCode).toBe(400);
    expect((await reset(token)).statusCode).toBe(204);
  });

  it('sends at most one e-mail a minute; a newer link cancels the older one', async () => {
    await forgot('alice@example.com');
    const first = tokenFromMail();
    expect((await forgot('alice@example.com')).statusCode).toBe(204);
    expect(ctx.mail).toHaveLength(1);

    // A minute later.
    await ctx.db
      .update(passwordResets)
      .set({ createdAt: new Date(Date.now() - 61_000) })
      .where(eq(passwordResets.userId, alice.id));
    await forgot('alice@example.com');
    await vi.waitFor(() => expect(ctx.mail).toHaveLength(2));
    const second = tokenFromMail();
    expect(second).not.toBe(first);

    expect((await reset(first)).statusCode).toBe(400);
    expect((await reset(second)).statusCode).toBe(204);
  });

  it('limits per account, not globally', async () => {
    await forgot('alice@example.com');
    await forgot('bob@example.com');
    expect(ctx.mail.map((m) => m.to)).toEqual(['alice@example.com', 'bob@example.com']);
  });
});
