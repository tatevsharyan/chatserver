import type { InvitationsResponse, RoomCatalogResponse } from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { roomBans } from '../src/db/schema.js';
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
  alice = await registerUser(ctx.app, 'alice');
  bob = await registerUser(ctx.app, 'bob');
});
afterEach(async () => {
  await closeAllSockets(ctx.app);
});

const UNKNOWN = '11111111-1111-4111-8111-111111111111';

function as(
  user: TestUser | undefined,
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  payload?: unknown,
) {
  return ctx.app.inject({
    method,
    url,
    ...(payload !== undefined ? { payload: payload as object } : {}),
    ...(user ? { cookies: { sid: user.sid } } : {}),
  });
}

const catalog = async (user: TestUser, q = '') =>
  (
    await as(user, 'GET', `/rooms/public${q ? `?q=${encodeURIComponent(q)}` : ''}`)
  ).json<RoomCatalogResponse>().rooms;
const myChatIds = async (user: TestUser) =>
  (await as(user, 'GET', '/chats')).json().chats.map((c: { id: string }) => c.id);
const invite = (from: TestUser, chatId: string, username: string) =>
  as(from, 'POST', `/rooms/${chatId}/invites`, { username });

describe('POST /rooms', () => {
  it('creates a room with the creator as owner', async () => {
    const res = await as(alice, 'POST', '/rooms', {
      name: 'general',
      description: '  Anything goes  ',
      visibility: 'public',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().chat).toMatchObject({
      kind: 'room',
      name: 'general',
      description: 'Anything goes',
      visibility: 'public',
      role: 'owner',
    });
    expect(await myChatIds(alice)).toEqual([res.json().chat.id]);
  });

  it('keeps room names unique regardless of case (R1)', async () => {
    await createRoomAs(ctx.app, alice, 'General');
    const res = await as(bob, 'POST', '/rooms', { name: 'general', visibility: 'private' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('room_name_taken');
  });

  it.each([
    ['too short', { name: 'ab', visibility: 'public' }],
    ['bad characters', { name: 'hello world', visibility: 'public' }],
    ['too long', { name: 'x'.repeat(33), visibility: 'public' }],
    ['unknown visibility', { name: 'room', visibility: 'secret' }],
    ['long description', { name: 'room', visibility: 'public', description: 'd'.repeat(501) }],
  ])('rejects %s', async (_label, body) => {
    expect((await as(alice, 'POST', '/rooms', body)).statusCode).toBe(400);
  });

  it('requires a session', async () => {
    expect(
      (await as(undefined, 'POST', '/rooms', { name: 'room', visibility: 'public' })).statusCode,
    ).toBe(401);
  });
});

describe('GET /rooms/public (catalog)', () => {
  it('lists public rooms only, with member counts and joined flag', async () => {
    const general = await createRoomAs(ctx.app, alice, 'general');
    await createRoomAs(ctx.app, alice, 'secret', 'private');
    const random = await createRoomAs(ctx.app, bob, 'random');
    await joinRoomAs(ctx.app, bob, general);

    expect(await catalog(bob)).toEqual([
      {
        id: general,
        name: 'general',
        description: null,
        memberCount: 2,
        joined: true,
        banned: false,
      },
      {
        id: random,
        name: 'random',
        description: null,
        memberCount: 1,
        joined: true,
        banned: false,
      },
    ]);
    expect((await catalog(alice)).map((r) => [r.name, r.joined])).toEqual([
      ['general', true],
      ['random', false],
    ]);
  });

  it('searches name and description, case-insensitively, with LIKE characters taken literally', async () => {
    await createRoomAs(ctx.app, alice, 'Cooking');
    await as(alice, 'POST', '/rooms', {
      name: 'misc',
      description: 'Recipes and COOKING tips',
      visibility: 'public',
    });
    await as(alice, 'POST', '/rooms', {
      name: 'percent',
      description: '100% fun',
      visibility: 'public',
    });
    await createRoomAs(ctx.app, alice, 'cooking-club', 'private');

    expect((await catalog(bob, 'cook')).map((r) => r.name).sort()).toEqual(['Cooking', 'misc']);
    expect((await catalog(bob, '%')).map((r) => r.name)).toEqual(['percent']);
    expect(await catalog(bob, 'nothing-matches')).toEqual([]);
  });
});

describe('join / leave', () => {
  it('joins a public room, then reads and posts in it', async () => {
    const room = await createRoomAs(ctx.app, alice, 'general');
    const res = await joinRoomAs(ctx.app, bob, room);
    expect(res.statusCode).toBe(200);
    expect(res.json().chat).toMatchObject({ id: room, role: 'member' });
    expect((await as(bob, 'POST', `/chats/${room}/messages`, { body: 'hi' })).statusCode).toBe(201);

    // Joining again is harmless.
    expect((await joinRoomAs(ctx.app, bob, room)).statusCode).toBe(200);
    expect((await catalog(bob))[0]!.memberCount).toBe(2);
  });

  it('returns 404 for an unknown room', async () => {
    expect((await joinRoomAs(ctx.app, bob, UNKNOWN)).statusCode).toBe(404);
  });

  it('refuses a banned user (R7)', async () => {
    const room = await createRoomAs(ctx.app, alice, 'general');
    await ctx.db.insert(roomBans).values({ chatId: room, userId: bob.id, bannedBy: alice.id });
    const res = await joinRoomAs(ctx.app, bob, room);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('banned_from_room');
    expect(await myChatIds(bob)).toEqual([]);
  });

  it('lets a member leave and lose access', async () => {
    const room = await createRoomAs(ctx.app, alice, 'general');
    await joinRoomAs(ctx.app, bob, room);
    expect((await as(bob, 'POST', `/rooms/${room}/leave`)).statusCode).toBe(204);
    expect(await myChatIds(bob)).toEqual([]);
    expect((await as(bob, 'GET', `/chats/${room}/messages`)).statusCode).toBe(404);
    expect((await as(bob, 'POST', `/chats/${room}/messages`, { body: 'hi' })).statusCode).toBe(404);
    // Leaving a room you're not in.
    expect((await as(bob, 'POST', `/rooms/${room}/leave`)).statusCode).toBe(404);
  });

  it('never lets the owner leave (R6)', async () => {
    const room = await createRoomAs(ctx.app, alice, 'general');
    const res = await as(alice, 'POST', `/rooms/${room}/leave`);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('owner_cannot_leave');
    expect(await myChatIds(alice)).toEqual([room]);
  });
});

describe('private rooms and invitations', () => {
  let room: string;
  beforeEach(async () => {
    room = await createRoomAs(ctx.app, alice, 'core', 'private');
  });

  it('is invisible and unjoinable without an invitation', async () => {
    expect(await catalog(bob)).toEqual([]);
    expect((await joinRoomAs(ctx.app, bob, room)).statusCode).toBe(404);
    expect((await as(bob, 'GET', `/chats/${room}/messages`)).statusCode).toBe(404);
  });

  it('invite → listed for the invitee → join consumes it', async () => {
    expect((await invite(alice, room, 'BOB')).statusCode).toBe(204); // username is case-insensitive

    const invites = (await as(bob, 'GET', '/invites')).json<InvitationsResponse>().invitations;
    expect(invites).toEqual([
      {
        room: { id: room, name: 'core', description: null },
        invitedBy: { id: alice.id, username: 'alice' },
        createdAt: expect.any(String),
      },
    ]);

    expect((await joinRoomAs(ctx.app, bob, room)).statusCode).toBe(200);
    expect(await myChatIds(bob)).toEqual([room]);
    expect((await as(bob, 'GET', '/invites')).json().invitations).toEqual([]);
  });

  it('needs a fresh invitation after leaving', async () => {
    await invite(alice, room, 'bob');
    await joinRoomAs(ctx.app, bob, room);
    await as(bob, 'POST', `/rooms/${room}/leave`);
    expect((await joinRoomAs(ctx.app, bob, room)).statusCode).toBe(404);
  });

  it('lets any member invite (Q4), but not outsiders', async () => {
    const carol = await registerUser(ctx.app, 'carol');
    // bob is not a member yet: the room doesn't exist for him.
    expect((await invite(bob, room, 'carol')).statusCode).toBe(404);

    await invite(alice, room, 'bob');
    await joinRoomAs(ctx.app, bob, room);
    expect((await invite(bob, room, 'carol')).statusCode).toBe(204);
    expect((await joinRoomAs(ctx.app, carol, room)).statusCode).toBe(200);
  });

  it('rejects inviting unknown users, members and banned users, and invites to public rooms', async () => {
    expect((await invite(alice, room, 'nobody')).statusCode).toBe(404);
    expect((await invite(alice, room, 'alice')).json().error).toBe('already_member');

    await ctx.db.insert(roomBans).values({ chatId: room, userId: bob.id, bannedBy: alice.id });
    expect((await invite(alice, room, 'bob')).json().error).toBe('user_banned');

    const open = await createRoomAs(ctx.app, alice, 'open');
    expect((await invite(alice, open, 'bob')).json().error).toBe('room_is_public');
    expect((await invite(alice, room, 'x')).statusCode).toBe(400);
  });

  it('an invitation does not get around a ban (R7)', async () => {
    await invite(alice, room, 'bob');
    await ctx.db.insert(roomBans).values({ chatId: room, userId: bob.id, bannedBy: alice.id });
    expect((await joinRoomAs(ctx.app, bob, room)).statusCode).toBe(403);
  });

  it('declining removes the invitation', async () => {
    await invite(alice, room, 'bob');
    expect((await as(bob, 'DELETE', `/invites/${room}`)).statusCode).toBe(204);
    expect((await as(bob, 'GET', '/invites')).json().invitations).toEqual([]);
    expect((await joinRoomAs(ctx.app, bob, room)).statusCode).toBe(404);
    expect((await as(bob, 'DELETE', `/invites/${room}`)).statusCode).toBe(404);
  });
});

describe('membership events', () => {
  it('tells members and the joiner about a join, and the leaver’s tabs about a leave', async () => {
    const room = await createRoomAs(ctx.app, alice, 'general');
    const aliceTab = await openReadySocket(ctx.app, alice.sid);
    const bobTab = await openReadySocket(ctx.app, bob.sid);

    await joinRoomAs(ctx.app, bob, room);
    const joined = { type: 'membership', chatId: room, userId: bob.id, change: 'joined' };
    expect(await aliceTab.next()).toEqual(joined);
    expect(await bobTab.next()).toEqual(joined);

    await as(bob, 'POST', `/rooms/${room}/leave`);
    const left = { type: 'membership', chatId: room, userId: bob.id, change: 'left' };
    expect(await aliceTab.next()).toEqual(left);
    expect(await bobTab.next()).toEqual(left);

    // bob is out: room messages no longer reach him.
    await as(alice, 'POST', `/chats/${room}/messages`, { body: 'after you left' });
    expect((await aliceTab.next()).type).toBe('message.new');
    await bobTab.expectSilence();
  });

  it('tells the invitee about an invitation, not outsiders', async () => {
    const room = await createRoomAs(ctx.app, alice, 'core', 'private');
    const carol = await registerUser(ctx.app, 'carol');
    const bobTab = await openReadySocket(ctx.app, bob.sid);
    const carolTab = await openReadySocket(ctx.app, carol.sid);

    await invite(alice, room, 'bob');
    expect(await bobTab.next()).toEqual({
      type: 'membership',
      chatId: room,
      userId: bob.id,
      change: 'invited',
    });
    await carolTab.expectSilence();
  });
});
