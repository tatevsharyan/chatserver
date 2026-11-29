import { PRESENCE_AFK_AFTER_MS, WsCloseCode, type ChatMembersResponse } from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GLOBAL_CHAT_ID } from '../src/chats/global.js';
import { computeStatus } from '../src/realtime/presence.js';
import { heartbeat } from '../src/realtime/ws.js';
import { createTestApp, resetDb, type TestContext } from './helpers.js';
import { closeAllSockets, openReadySocket } from './ws-client.js';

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
afterEach(async () => {
  await closeAllSockets(ctx.app);
});

async function register(username: string): Promise<{ id: string; sid: string }> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email: `${username}@example.com`, username, password: 'correct-horse' },
  });
  expect(res.statusCode).toBe(201);
  return { id: res.json().user.id, sid: res.cookies.find((c) => c.name === 'sid')!.value };
}

/** Opens a tab and consumes hello plus the presence event its own arrival may cause. */
async function openTab(user: { id: string; sid: string }, expectOwnOnline: boolean) {
  const tab = await openReadySocket(ctx.app, user.sid, { presence: true });
  if (expectOwnOnline) {
    expect(await tab.next()).toEqual({ type: 'presence', userId: user.id, status: 'online' });
  }
  return tab;
}

const idle = Date.now() - PRESENCE_AFK_AFTER_MS - 1_000;
const connsOf = (userId: string) => [...ctx.app.realtime.connectionsOfUser(userId)];

describe('computeStatus (R3)', () => {
  const now = 1_000_000;
  const active = { lastActivityAt: now - 5_000 };
  const stale = { lastActivityAt: now - PRESENCE_AFK_AFTER_MS - 1 };

  it('is offline with no tabs', () => expect(computeStatus([], now)).toBe('offline'));
  it('is online with one active tab', () => expect(computeStatus([active], now)).toBe('online'));
  it('stays online while any tab is active', () =>
    expect(computeStatus([stale, active, stale], now)).toBe('online'));
  it('is AFK only when every tab is idle', () =>
    expect(computeStatus([stale, stale], now)).toBe('afk'));
  it('treats exactly the threshold as still active', () =>
    expect(computeStatus([{ lastActivityAt: now - PRESENCE_AFK_AFTER_MS }], now)).toBe('online'));
});

describe('presence over WebSocket', () => {
  it('announces a user coming online and going offline across tabs', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const watcher = await openTab(bob, true);

    const tab1 = await openTab(alice, true);
    expect(await watcher.next()).toEqual({ type: 'presence', userId: alice.id, status: 'online' });

    // A second tab changes nothing.
    const tab2 = await openTab(alice, false);
    await watcher.expectSilence();

    // Closing one of two tabs: still online.
    tab1.ws.terminate();
    await vi.waitFor(() => expect(connsOf(alice.id)).toHaveLength(1));
    await watcher.expectSilence();

    // Closing the last tab: offline.
    tab2.ws.terminate();
    expect(await watcher.next()).toEqual({ type: 'presence', userId: alice.id, status: 'offline' });
    expect(ctx.app.presence.statusOf(alice.id)).toBe('offline');
  });

  it('goes AFK only when every tab is idle, and back online on activity', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const watcher = await openTab(bob, true);
    const tab1 = await openTab(alice, true);
    await openTab(alice, false);
    expect((await watcher.next()).type).toBe('presence'); // alice online

    const [c1, c2] = connsOf(alice.id);
    c1!.lastActivityAt = idle;
    ctx.app.presence.sweep();
    await watcher.expectSilence();
    expect(ctx.app.presence.statusOf(alice.id)).toBe('online');

    c2!.lastActivityAt = idle;
    ctx.app.presence.sweep();
    expect(await watcher.next()).toEqual({ type: 'presence', userId: alice.id, status: 'afk' });

    // Sweeps broadcast only on change.
    ctx.app.presence.sweep();
    await watcher.expectSilence();

    // Activity in any tab brings the user back at once, without waiting for a sweep.
    tab1.sendJson({ type: 'activity' });
    expect(await watcher.next()).toEqual({ type: 'presence', userId: alice.id, status: 'online' });
  });

  it('logout takes the user offline right away (sockets of that session only)', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const watcher = await openTab(bob, true);
    const tab = await openTab(alice, true);
    expect((await watcher.next()).type).toBe('presence');

    const res = await ctx.app.inject({
      method: 'POST',
      url: '/auth/logout',
      cookies: { sid: alice.sid },
    });
    expect(res.statusCode).toBe(204);
    expect(await watcher.next()).toEqual({ type: 'presence', userId: alice.id, status: 'offline' });
    expect((await tab.closed).code).toBe(WsCloseCode.SessionEnded);
  });

  it('heartbeat keeps answering tabs and drops tabs that missed a pong', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const watcher = await openTab(bob, true);
    await openTab(alice, true);
    expect((await watcher.next()).type).toBe('presence');

    // A live tab answers the ping.
    heartbeat(ctx.app.realtime);
    const [conn] = connsOf(alice.id);
    await vi.waitFor(() => expect(conn!.alive).toBe(true));
    await watcher.expectSilence();

    // A tab that never answered is dropped and its user goes offline.
    conn!.alive = false;
    heartbeat(ctx.app.realtime);
    expect(await watcher.next()).toEqual({ type: 'presence', userId: alice.id, status: 'offline' });
    expect(connsOf(alice.id)).toHaveLength(0);
  });
});

describe('GET /chats/:id/members', () => {
  it('lists every user of the global chat with their presence', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    await openTab(alice, true);

    const res = await ctx.app.inject({
      method: 'GET',
      url: `/chats/${GLOBAL_CHAT_ID}/members`,
      cookies: { sid: bob.sid },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<ChatMembersResponse>().members).toEqual([
      { user: { id: alice.id, username: 'alice' }, status: 'online' },
      { user: { id: bob.id, username: 'bob' }, status: 'offline' },
    ]);
  });

  it('requires a session', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: `/chats/${GLOBAL_CHAT_ID}/members` });
    expect(res.statusCode).toBe(401);
  });

  it('hides chats the user cannot read', async () => {
    const alice = await register('alice');
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/chats/11111111-1111-4111-8111-111111111111/members',
      cookies: { sid: alice.sid },
    });
    expect(res.statusCode).toBe(404);
  });
});
