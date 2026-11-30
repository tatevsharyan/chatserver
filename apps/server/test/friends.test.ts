import type { ChatSummary, FriendsResponse } from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
let carol: TestUser;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx.db);
  alice = await registerUser(ctx.app, 'alice');
  bob = await registerUser(ctx.app, 'bob');
  carol = await registerUser(ctx.app, 'carol');
});
afterEach(async () => {
  await closeAllSockets(ctx.app);
});

function as(
  user: TestUser,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
) {
  return ctx.app.inject({
    method,
    url,
    cookies: { sid: user.sid },
    ...(payload ? { payload } : {}),
  });
}

const request = (from: TestUser, to: TestUser | string, text?: string) =>
  as(from, 'POST', '/friend-requests', {
    username: typeof to === 'string' ? to : to.username,
    ...(text !== undefined ? { text } : {}),
  });
const contacts = async (user: TestUser) =>
  (await as(user, 'GET', '/friends')).json<FriendsResponse>();
const friendNames = async (user: TestUser) =>
  (await contacts(user)).friends.map((f) => f.user.username);

async function befriend(x: TestUser, y: TestUser): Promise<void> {
  expect((await request(x, y)).statusCode).toBe(201);
  const id = (await contacts(y)).incoming[0]!.id;
  expect((await as(y, 'POST', `/friend-requests/${id}/accept`)).statusCode).toBe(204);
}

const openDm = (from: TestUser, to: TestUser) => as(from, 'POST', `/dms/${to.id}`);
const post = (user: TestUser, chatId: string, body = 'hi') =>
  as(user, 'POST', `/chats/${chatId}/messages`, { body });
const dmSummary = async (user: TestUser, chatId: string) =>
  (await as(user, 'GET', '/chats'))
    .json<{ chats: ChatSummary[] }>()
    .chats.find((c) => c.id === chatId);

describe('friend requests', () => {
  it('request → listed both ways → accept → friends', async () => {
    const res = await request(alice, bob, '  hi from the lobby  ');
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ result: 'requested' });

    const bobs = await contacts(bob);
    expect(bobs.incoming).toEqual([
      {
        id: expect.any(String),
        user: { id: alice.id, username: 'alice' },
        text: 'hi from the lobby',
        createdAt: expect.any(String),
      },
    ]);
    expect((await contacts(alice)).outgoing.map((r) => r.user.username)).toEqual(['bob']);

    // Only the recipient can accept.
    expect(
      (await as(alice, 'POST', `/friend-requests/${bobs.incoming[0]!.id}/accept`)).statusCode,
    ).toBe(404);
    expect(
      (await as(bob, 'POST', `/friend-requests/${bobs.incoming[0]!.id}/accept`)).statusCode,
    ).toBe(204);

    expect(await friendNames(alice)).toEqual(['bob']);
    expect(await friendNames(bob)).toEqual(['alice']);
    expect((await contacts(alice)).outgoing).toEqual([]);
    expect((await contacts(bob)).incoming).toEqual([]);
  });

  it('a request back to someone who asked you accepts it (mutual)', async () => {
    await request(alice, bob);
    const res = await request(bob, alice);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: 'accepted' });
    expect(await friendNames(alice)).toEqual(['bob']);
    expect((await contacts(alice)).outgoing).toEqual([]);
  });

  it('decline (recipient) and cancel (sender), not the other way round', async () => {
    await request(alice, bob);
    let id = (await contacts(bob)).incoming[0]!.id;
    expect((await as(alice, 'POST', `/friend-requests/${id}/decline`)).statusCode).toBe(404);
    expect((await as(bob, 'POST', `/friend-requests/${id}/decline`)).statusCode).toBe(204);
    expect((await contacts(alice)).outgoing).toEqual([]);

    await request(alice, bob);
    id = (await contacts(bob)).incoming[0]!.id;
    expect((await as(bob, 'DELETE', `/friend-requests/${id}`)).statusCode).toBe(404);
    expect((await as(alice, 'DELETE', `/friend-requests/${id}`)).statusCode).toBe(204);
    expect((await contacts(bob)).incoming).toEqual([]);
    expect(await friendNames(bob)).toEqual([]);
  });

  it('rejects self, unknown users, duplicates, existing friends and long text', async () => {
    expect((await request(alice, alice)).json().error).toBe('cannot_friend_self');
    expect((await request(alice, 'nobody')).statusCode).toBe(404);
    await request(alice, bob);
    expect((await request(alice, 'BOB')).json().error).toBe('request_pending');
    await request(bob, alice); // mutual → friends
    expect((await request(alice, bob)).json().error).toBe('already_friends');
    expect((await request(alice, carol, 'x'.repeat(501))).statusCode).toBe(400);
  });

  it('removing a friend ends it for both', async () => {
    await befriend(alice, bob);
    expect((await as(bob, 'DELETE', `/friends/${alice.id}`)).statusCode).toBe(204);
    expect(await friendNames(alice)).toEqual([]);
    expect((await as(bob, 'DELETE', `/friends/${alice.id}`)).statusCode).toBe(404);
  });
});

describe('user bans', () => {
  it('end the friendship and pending requests (R5); only the blocker sees the block', async () => {
    await befriend(alice, bob);
    await request(carol, alice);
    expect((await as(alice, 'POST', `/bans/${bob.id}`)).statusCode).toBe(204);
    expect((await as(alice, 'POST', `/bans/${carol.id}`)).statusCode).toBe(204);

    expect(await friendNames(alice)).toEqual([]);
    expect(await friendNames(bob)).toEqual([]);
    expect((await contacts(alice)).incoming).toEqual([]);
    expect((await contacts(alice)).blocked.map((u) => u.username)).toEqual(['bob', 'carol']);
    expect((await contacts(bob)).blocked).toEqual([]);
  });

  it('block friend requests in both directions, with a generic error', async () => {
    await as(alice, 'POST', `/bans/${bob.id}`);
    expect((await request(bob, alice)).json().error).toBe('cannot_send_request');
    expect((await request(alice, bob)).json().error).toBe('cannot_send_request');
  });

  it('unblocking does not restore the friendship, but allows a new request', async () => {
    await befriend(alice, bob);
    await as(alice, 'POST', `/bans/${bob.id}`);
    expect((await as(alice, 'DELETE', `/bans/${bob.id}`)).statusCode).toBe(204);
    expect(await friendNames(alice)).toEqual([]);
    expect((await request(bob, alice)).statusCode).toBe(201);
  });

  it('rejects self, unknown users and unblocking someone not blocked', async () => {
    expect((await as(alice, 'POST', `/bans/${alice.id}`)).statusCode).toBe(400);
    expect((await as(alice, 'POST', '/bans/11111111-1111-4111-8111-111111111111')).statusCode).toBe(
      404,
    );
    expect((await as(alice, 'DELETE', `/bans/${bob.id}`)).statusCode).toBe(404);
  });
});

describe('DMs (R4, R5)', () => {
  it('need a friendship to start (R4)', async () => {
    const res = await openDm(alice, bob);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('not_friends');
    expect((await openDm(alice, alice)).statusCode).toBe(400);
  });

  it('friends get one DM; both can read and post; messages reach both', async () => {
    await befriend(alice, bob);
    const created = await openDm(alice, bob);
    expect(created.statusCode).toBe(201);
    const dm: ChatSummary = created.json().chat;
    expect(dm).toMatchObject({
      kind: 'dm',
      name: null,
      role: 'member',
      dm: { peer: { id: bob.id, username: 'bob' }, canPost: true },
    });
    const again = await openDm(bob, alice);
    expect(again.statusCode).toBe(200);
    expect(again.json().chat.id).toBe(dm.id);
    expect(again.json().chat.dm.peer.username).toBe('alice');
    expect((await contacts(alice)).friends[0]!.dmChatId).toBe(dm.id);

    const bobTab = await openReadySocket(ctx.app, bob.sid);
    expect((await post(alice, dm.id, 'hey bob')).statusCode).toBe(201);
    expect((await bobTab.next()).type).toBe('message.new');
    expect((await post(bob, dm.id, 'hey alice')).statusCode).toBe(201);

    // Not for anyone else.
    expect((await as(carol, 'GET', `/chats/${dm.id}/messages`)).statusCode).toBe(404);
    expect((await post(carol, dm.id)).statusCode).toBe(404);
  });

  it('unfriending freezes the DM: history stays, posting stops for both', async () => {
    await befriend(alice, bob);
    const id = (await openDm(alice, bob)).json().chat.id;
    await post(alice, id, 'before');
    await as(alice, 'DELETE', `/friends/${bob.id}`);

    for (const user of [alice, bob]) {
      const res = await post(user, id);
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('dm_read_only');
      expect((await dmSummary(user, id))!.dm!.canPost).toBe(false);
      const history = (await as(user, 'GET', `/chats/${id}/messages`)).json().messages;
      expect(history.map((m: { body: string }) => m.body)).toEqual(['before']);
    }
    // The old DM still opens (read-only).
    const reopened = await openDm(bob, alice);
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json().chat.dm.canPost).toBe(false);
  });

  it.each([
    ['the sender blocks', () => [alice, bob] as const],
    ['the recipient blocks', () => [bob, alice] as const],
  ])('a user ban in either direction freezes it (R5): %s', async (_label, who) => {
    await befriend(alice, bob);
    const id = (await openDm(alice, bob)).json().chat.id;
    await post(alice, id, 'old message');
    const [blocker, blocked] = who();
    await as(blocker, 'POST', `/bans/${blocked.id}`);

    expect((await post(alice, id)).statusCode).toBe(403);
    expect((await post(bob, id)).statusCode).toBe(403);
    expect((await as(blocked, 'GET', `/chats/${id}/messages`)).json().messages).toHaveLength(1);
  });

  it('friends again after an unblock: the same DM is writable again', async () => {
    await befriend(alice, bob);
    const id = (await openDm(alice, bob)).json().chat.id;
    await as(alice, 'POST', `/bans/${bob.id}`);
    await as(alice, 'DELETE', `/bans/${bob.id}`);
    expect((await post(alice, id)).statusCode).toBe(403); // unblock alone isn't enough
    await befriend(bob, alice);
    expect((await post(alice, id)).statusCode).toBe(201);
    expect((await openDm(alice, bob)).json().chat.id).toBe(id);
  });

  it('room endpoints treat a DM as not found', async () => {
    await befriend(alice, bob);
    const id = (await openDm(alice, bob)).json().chat.id;
    const calls = [
      as(carol, 'POST', `/rooms/${id}/join`),
      as(bob, 'POST', `/rooms/${id}/leave`),
      as(alice, 'POST', `/rooms/${id}/invites`, { username: 'carol' }),
      as(alice, 'PATCH', `/rooms/${id}`, { description: 'x' }),
      as(alice, 'POST', `/rooms/${id}/admins/${bob.id}`),
      as(alice, 'POST', `/rooms/${id}/bans/${bob.id}`),
      as(alice, 'GET', `/rooms/${id}/bans`),
    ];
    for (const res of await Promise.all(calls)) expect(res.statusCode).toBe(404);
    const catalog = (await as(carol, 'GET', '/rooms/public')).json().rooms;
    expect(catalog).toEqual([]);
  });
});

describe('presence and events', () => {
  it('friends see each other’s presence without sharing a room, and not after unfriending', async () => {
    await befriend(alice, bob);
    const bobTab = await openReadySocket(ctx.app, bob.sid, { presence: true });
    expect(await bobTab.next()).toMatchObject({ type: 'presence', userId: bob.id });
    const aliceTab = await openReadySocket(ctx.app, alice.sid, { presence: true });
    expect(await bobTab.next()).toEqual({ type: 'presence', userId: alice.id, status: 'online' });
    expect((await contacts(bob)).friends[0]!.status).toBe('online');

    await as(alice, 'DELETE', `/friends/${bob.id}`);
    expect((await bobTab.next()).type).toBe('friend.update');
    aliceTab.ws.terminate();
    await bobTab.expectSilence(200);
  });

  it('request, accept and block reach the right tabs; the blocked user only sees "removed"', async () => {
    const aliceTab = await openReadySocket(ctx.app, alice.sid);
    const bobTab = await openReadySocket(ctx.app, bob.sid);

    await request(alice, bob, 'hello');
    expect(await bobTab.next()).toMatchObject({
      type: 'friend.request',
      request: { user: { id: alice.id, username: 'alice' }, text: 'hello' },
    });
    expect(await aliceTab.next()).toEqual({
      type: 'friend.update',
      userId: bob.id,
      change: 'requested',
    });

    const id = (await contacts(bob)).incoming[0]!.id;
    await as(bob, 'POST', `/friend-requests/${id}/accept`);
    expect(await aliceTab.next()).toEqual({
      type: 'friend.update',
      userId: bob.id,
      change: 'accepted',
    });
    expect(await bobTab.next()).toEqual({
      type: 'friend.update',
      userId: alice.id,
      change: 'accepted',
    });

    await as(alice, 'POST', `/bans/${bob.id}`);
    expect(await aliceTab.next()).toEqual({
      type: 'friend.update',
      userId: bob.id,
      change: 'blocked',
    });
    expect(await bobTab.next()).toEqual({
      type: 'friend.update',
      userId: alice.id,
      change: 'removed',
    });
  });

  it('a new DM shows up for the peer at once', async () => {
    await befriend(alice, bob);
    const bobTab = await openReadySocket(ctx.app, bob.sid);
    const id = (await openDm(alice, bob)).json().chat.id;
    expect(await bobTab.next()).toEqual({
      type: 'membership',
      chatId: id,
      userId: alice.id,
      change: 'joined',
    });
  });
});
