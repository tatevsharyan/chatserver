import { PRESENCE_AFK_AFTER_MS, WsCloseCode, type ChatMembersResponse } from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeStatus } from '../src/realtime/presence.js';
import { heartbeat } from '../src/realtime/ws.js';
import {
  createRoomAs,
  createTestApp,
  joinRoomAs,
  registerUser,
  resetDb,
  type TestContext,
  type TestUser,
} from './helpers.js';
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

let roomId: string;

/** alice and bob, both in alice's room #shared, so they see each other's presence. */
async function pair(): Promise<{ alice: TestUser; bob: TestUser }> {
  const alice = await registerUser(ctx.app, 'alice');
  const bob = await registerUser(ctx.app, 'bob');
  roomId = await createRoomAs(ctx.app, alice, 'shared');
  expect((await joinRoomAs(ctx.app, bob, roomId)).statusCode).toBe(200);
  return { alice, bob };
}

/** Opens a tab and consumes hello plus the presence event its own arrival may cause. */
async function openTab(user: TestUser, expectOwnOnline: boolean) {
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
    const { alice, bob } = await pair();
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
    const { alice, bob } = await pair();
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
    const { alice, bob } = await pair();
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

  it('is not sent to users who share no chat', async () => {
    const { alice } = await pair();
    const carol = await registerUser(ctx.app, 'carol');
    const stranger = await openTab(carol, true);
    await openTab(alice, true);
    await stranger.expectSilence();
  });

  it('heartbeat keeps answering tabs and drops tabs that missed a pong', async () => {
    const { alice, bob } = await pair();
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
  it('lists the members with role and presence', async () => {
    const { alice, bob } = await pair();
    await registerUser(ctx.app, 'carol'); // not a member
    await openTab(alice, true);

    const res = await ctx.app.inject({
      method: 'GET',
      url: `/chats/${roomId}/members`,
      cookies: { sid: bob.sid },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<ChatMembersResponse>().members).toEqual([
      { user: { id: alice.id, username: 'alice' }, role: 'owner', status: 'online' },
      { user: { id: bob.id, username: 'bob' }, role: 'member', status: 'offline' },
    ]);
  });

  it('requires a session', async () => {
    await pair();
    const res = await ctx.app.inject({ method: 'GET', url: `/chats/${roomId}/members` });
    expect(res.statusCode).toBe(401);
  });

  it('is hidden from non-members and for unknown chats', async () => {
    await pair();
    const carol = await registerUser(ctx.app, 'carol');
    for (const id of [roomId, '11111111-1111-4111-8111-111111111111']) {
      const res = await ctx.app.inject({
        method: 'GET',
        url: `/chats/${id}/members`,
        cookies: { sid: carol.sid },
      });
      expect(res.statusCode).toBe(404);
    }
  });
});
