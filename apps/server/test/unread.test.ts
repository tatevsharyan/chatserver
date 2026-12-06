import { UNREAD_CAP, type ChatSummary } from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { messages } from '../src/db/schema.js';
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
let room: string;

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
  room = await createRoomAs(ctx.app, alice, 'general');
  await joinRoomAs(ctx.app, bob, room);
});
afterEach(async () => {
  await closeAllSockets(ctx.app);
});

function as(user: TestUser, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) {
  return ctx.app.inject({
    method,
    url,
    cookies: { sid: user.sid },
    ...(payload ? { payload } : {}),
  });
}
const post = async (user: TestUser, chatId: string, body = 'hi'): Promise<number> => {
  const res = await as(user, 'POST', `/chats/${chatId}/messages`, { body });
  expect(res.statusCode).toBe(201);
  return res.json().message.id;
};
const summary = async (user: TestUser, chatId: string): Promise<ChatSummary | undefined> =>
  (await as(user, 'GET', '/chats'))
    .json<{ chats: ChatSummary[] }>()
    .chats.find((c) => c.id === chatId);
const unread = async (user: TestUser, chatId: string) => (await summary(user, chatId))?.unread;
const read = (user: TestUser, chatId: string, messageId?: number) =>
  as(user, 'POST', `/chats/${chatId}/read`, messageId === undefined ? {} : { messageId });

describe('unread counts', () => {
  it('count messages from others, not your own', async () => {
    await post(alice, room);
    await post(alice, room);
    await post(bob, room);
    expect(await unread(bob, room)).toBe(2);
    expect(await unread(alice, room)).toBe(1);
  });

  it('are per chat', async () => {
    const other = await createRoomAs(ctx.app, alice, 'other');
    await joinRoomAs(ctx.app, bob, other);
    await post(alice, room);
    expect(await unread(bob, room)).toBe(1);
    expect(await unread(bob, other)).toBe(0);
  });

  it('start at 0 when joining a room with history, and again after rejoining', async () => {
    const carol = await registerUser(ctx.app, 'carol');
    for (let i = 0; i < 5; i++) await post(alice, room);
    await joinRoomAs(ctx.app, carol, room);
    expect(await unread(carol, room)).toBe(0);
    await post(alice, room);
    expect(await unread(carol, room)).toBe(1);

    await as(carol, 'POST', `/rooms/${room}/leave`);
    await post(alice, room);
    await joinRoomAs(ctx.app, carol, room);
    expect(await unread(carol, room)).toBe(0);
  });

  it(`stop counting at ${UNREAD_CAP} (the UI shows 99+)`, async () => {
    await ctx.db.insert(messages).values(
      Array.from({ length: UNREAD_CAP + 50 }, (_, i) => ({
        chatId: room,
        authorId: alice.id,
        body: `m${i}`,
      })),
    );
    expect(await unread(bob, room)).toBe(UNREAD_CAP);
  });

  it('show messages that arrived while you were signed out (R11)', async () => {
    await as(bob, 'POST', '/auth/logout');
    await post(alice, room, 'while you were away');
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'bob@example.com', password: 'correct-horse' },
    });
    const sid = login.cookies.find((c) => c.name === 'sid')!.value;
    const chats = (await ctx.app.inject({ method: 'GET', url: '/chats', cookies: { sid } })).json();
    expect(chats.chats.find((c: ChatSummary) => c.id === room).unread).toBe(1);
  });

  it('work in DMs, including frozen ones (R5)', async () => {
    await as(alice, 'POST', '/friend-requests', { username: 'bob' });
    const req = (await as(bob, 'GET', '/friends')).json().incoming[0];
    await as(bob, 'POST', `/friend-requests/${req.id}/accept`);
    const dm = (await as(alice, 'POST', `/dms/${bob.id}`)).json().chat.id;
    await post(alice, dm);
    expect(await unread(bob, dm)).toBe(1);

    await as(bob, 'POST', `/bans/${alice.id}`);
    expect(await unread(bob, dm)).toBe(1);
    expect((await read(bob, dm)).statusCode).toBe(200);
    expect(await unread(bob, dm)).toBe(0);
  });
});

describe('POST /chats/:id/read', () => {
  it('marks up to the newest message by default', async () => {
    await post(alice, room);
    const last = await post(alice, room);
    const res = await read(bob, room);
    expect(res.json()).toEqual({ lastReadMessageId: last });
    expect(await summary(bob, room)).toMatchObject({ unread: 0, lastReadMessageId: last });
  });

  it('marks up to a given message, only forward, never past the newest', async () => {
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push(await post(alice, room));
    await read(bob, room, ids[1]);
    expect(await unread(bob, room)).toBe(2);

    await read(bob, room, ids[0]); // backward: ignored
    expect((await summary(bob, room))!.lastReadMessageId).toBe(ids[1]);

    const res = await read(bob, room, ids[3]! + 1000); // past the end: clamped
    expect(res.json().lastReadMessageId).toBe(ids[3]);
    expect(await unread(bob, room)).toBe(0);
  });

  it('handles an empty chat', async () => {
    const empty = await createRoomAs(ctx.app, alice, 'empty');
    expect((await read(alice, empty)).json()).toEqual({ lastReadMessageId: null });
  });

  it('is for members only, and validates input', async () => {
    const carol = await registerUser(ctx.app, 'carol');
    expect((await read(carol, room)).statusCode).toBe(404);
    expect((await read(bob, '11111111-1111-4111-8111-111111111111')).statusCode).toBe(404);
    expect((await as(bob, 'POST', `/chats/${room}/read`, { messageId: -1 })).statusCode).toBe(400);
    expect((await as(bob, 'POST', `/chats/${room}/read`, { messageId: 'x' })).statusCode).toBe(400);
  });

  it('only affects my own marker', async () => {
    await post(bob, room);
    await post(alice, room);
    await read(bob, room);
    expect(await unread(alice, room)).toBe(1);
  });

  it('tells all my tabs, and nobody else', async () => {
    await post(alice, room);
    const bobTab1 = await openReadySocket(ctx.app, bob.sid);
    const bobTab2 = await openReadySocket(ctx.app, bob.sid);
    const aliceTab = await openReadySocket(ctx.app, alice.sid);

    const marker = (await read(bob, room)).json().lastReadMessageId;
    const event = { type: 'chat.read', chatId: room, lastReadMessageId: marker };
    expect(await bobTab1.next()).toEqual(event);
    expect(await bobTab2.next()).toEqual(event);
    await aliceTab.expectSilence();
  });
});
