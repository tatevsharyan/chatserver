import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { WsCloseCode, type ChatSummary, type HistoryResponse } from '@chat/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  attachments,
  chatMembers,
  chats,
  messages,
  roomBans,
  roomInvites,
} from '../src/db/schema.js';
import {
  createRoomAs,
  createTestApp,
  joinRoomAs,
  multipart,
  registerUser,
  resetDb,
  type TestContext,
  type TestUser,
} from './helpers.js';
import { closeAllSockets, openReadySocket } from './ws-client.js';

let ctx: TestContext;
let owner: TestUser;
let admin: TestUser;
let member: TestUser;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await resetDb(ctx.db);
  owner = await registerUser(ctx.app, 'owner');
  admin = await registerUser(ctx.app, 'admin');
  member = await registerUser(ctx.app, 'member');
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
async function postText(user: TestUser, chatId: string, body: string) {
  const res = await as(user, 'POST', `/chats/${chatId}/messages`, { body });
  expect(res.statusCode).toBe(201);
  return res.json().message;
}
async function postFile(user: TestUser, chatId: string, name = 'f.txt') {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/chats/${chatId}/messages`,
    ...multipart([{ name: 'file', filename: name, data: Buffer.from('bytes') }]),
    cookies: { sid: user.sid },
  });
  expect(res.statusCode).toBe(201);
  return res.json().message.attachments[0].id as string;
}
const dirOf = (chatId: string) => path.join(ctx.filesDir, chatId);
const filesIn = (chatId: string) => (existsSync(dirOf(chatId)) ? readdirSync(dirOf(chatId)) : []);
const chatIds = async (user: TestUser) =>
  (await as(user, 'GET', '/chats')).json<{ chats: ChatSummary[] }>().chats.map((c) => c.id);
const deleteMe = (user: TestUser, password = 'correct-horse') =>
  as(user, 'DELETE', '/me', { password });

/** owner's room with admin (an admin) and member, a message and a file. */
async function populatedRoom(name: string, roomOwner = owner) {
  const id = await createRoomAs(ctx.app, roomOwner, name);
  for (const u of [admin, member].filter((u) => u !== roomOwner)) await joinRoomAs(ctx.app, u, id);
  if (roomOwner === owner) await as(owner, 'POST', `/rooms/${id}/admins/${admin.id}`);
  await postText(member, id, `hello in ${name}`);
  await postFile(member, id);
  return id;
}

async function befriend(x: TestUser, y: TestUser) {
  await as(x, 'POST', '/friend-requests', { username: y.username });
  const req = (await as(y, 'GET', '/friends')).json().incoming[0];
  await as(y, 'POST', `/friend-requests/${req.id}/accept`);
}

describe('DELETE /rooms/:id (R9, §8 "delete room")', () => {
  it('owner only: admin and member get 403, outsiders 404', async () => {
    const room = await populatedRoom('team');
    const outsider = await registerUser(ctx.app, 'outsider');
    expect((await as(member, 'DELETE', `/rooms/${room}`)).statusCode).toBe(403);
    expect((await as(admin, 'DELETE', `/rooms/${room}`)).statusCode).toBe(403);
    expect((await as(outsider, 'DELETE', `/rooms/${room}`)).statusCode).toBe(404);
    expect(await chatIds(member)).toEqual([room]);
  });

  it('removes the room, its messages, attachments, memberships, bans, invites and files', async () => {
    const room = await populatedRoom('team');
    const keep = await populatedRoom('other-room');
    const fileId = (await as(owner, 'GET', `/chats/${room}/messages`))
      .json<HistoryResponse>()
      .messages.flatMap((m) => m.attachments)[0]!.id;
    const outsider = await registerUser(ctx.app, 'outsider');
    await as(owner, 'POST', `/rooms/${room}/bans/${member.id}`);
    await as(owner, 'PATCH', `/rooms/${room}`, { visibility: 'private' });
    await as(owner, 'POST', `/rooms/${room}/invites`, { username: 'outsider' });
    expect(filesIn(room)).toHaveLength(1);

    expect((await as(owner, 'DELETE', `/rooms/${room}`)).statusCode).toBe(204);

    for (const table of [chats, messages, attachments, chatMembers, roomBans, roomInvites]) {
      const col = 'chatId' in table ? table.chatId : (table as typeof chats).id;
      expect(await ctx.db.select().from(table).where(eq(col, room))).toEqual([]);
    }
    expect(existsSync(dirOf(room))).toBe(false);
    expect(filesIn(keep)).toHaveLength(1); // other rooms untouched
    expect((await as(admin, 'GET', `/files/${fileId}`)).statusCode).toBe(404);
    expect((await as(outsider, 'GET', '/invites')).json().invitations).toEqual([]);
    // The name is free again.
    expect(
      (await as(admin, 'POST', '/rooms', { name: 'team', visibility: 'public' })).statusCode,
    ).toBe(201);
  });

  it('tells every former member', async () => {
    const room = await populatedRoom('team');
    const memberTab = await openReadySocket(ctx.app, member.sid);
    await as(owner, 'DELETE', `/rooms/${room}`);
    expect(await memberTab.next()).toEqual({
      type: 'membership',
      chatId: room,
      userId: owner.id,
      change: 'room_deleted',
    });
  });
});

describe('DELETE /me (R10, Q5)', () => {
  it('needs the current password; a wrong one changes nothing', async () => {
    const room = await populatedRoom('team');
    const res = await deleteMe(owner, 'not-my-password');
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('wrong_password');
    expect(await chatIds(owner)).toEqual([room]);
    expect((await as(owner, 'DELETE', '/me', {})).statusCode).toBe(400);
  });

  it('deletes only the rooms the user owns (R10), with their files', async () => {
    const owned = await populatedRoom('owned-by-owner');
    const notOwned = await populatedRoom('owned-by-member', member);
    // owner is admin in member's room: that must not be enough to delete it.
    await joinRoomAs(ctx.app, owner, notOwned);
    await as(member, 'POST', `/rooms/${notOwned}/admins/${owner.id}`);
    await postText(owner, notOwned, 'my words');
    await postFile(owner, notOwned, 'my-upload.txt');

    expect((await deleteMe(owner)).statusCode).toBe(204);

    expect(await ctx.db.select().from(chats).where(eq(chats.id, owned))).toEqual([]);
    expect(existsSync(dirOf(owned))).toBe(false);
    expect(await chatIds(member)).toEqual([notOwned]);

    // Q5: my messages and uploads in the room I didn't own stay, as "deleted user".
    const history = (
      await as(member, 'GET', `/chats/${notOwned}/messages`)
    ).json<HistoryResponse>();
    const mine = history.messages.filter((m) => m.author === null);
    expect(mine.map((m) => m.body)).toContain('my words');
    expect(mine.flatMap((m) => m.attachments).map((a) => a.name)).toEqual(['my-upload.txt']);
    expect(filesIn(notOwned)).toHaveLength(2);
    const members = (await as(member, 'GET', `/chats/${notOwned}/members`)).json().members;
    expect(members.map((m: { user: { username: string } }) => m.user.username).sort()).toEqual([
      'admin',
      'member',
    ]);
  });

  it('ends friendships, requests and bans in both directions', async () => {
    const carol = await registerUser(ctx.app, 'carol');
    await befriend(owner, member);
    await as(admin, 'POST', '/friend-requests', { username: 'owner' });
    await as(owner, 'POST', '/friend-requests', { username: 'carol' });
    await as(owner, 'POST', `/bans/${carol.id}`);
    const dave = await registerUser(ctx.app, 'dave');
    await as(dave, 'POST', `/bans/${owner.id}`);

    await deleteMe(owner);

    expect((await as(member, 'GET', '/friends')).json().friends).toEqual([]);
    expect((await as(admin, 'GET', '/friends')).json().outgoing).toEqual([]);
    expect((await as(carol, 'GET', '/friends')).json().incoming).toEqual([]);
    expect((await as(dave, 'GET', '/friends')).json().blocked).toEqual([]);
  });

  it('signs out every session and tab; the login is gone', async () => {
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'owner@example.com', password: 'correct-horse' },
    });
    const otherSid = login.cookies.find((c) => c.name === 'sid')!.value;
    const tab1 = await openReadySocket(ctx.app, owner.sid);
    const tab2 = await openReadySocket(ctx.app, otherSid);

    const res = await deleteMe(owner);
    expect(res.cookies.find((c) => c.name === 'sid')?.value).toBe('');
    expect((await tab1.closed).code).toBe(WsCloseCode.SessionEnded);
    expect((await tab2.closed).code).toBe(WsCloseCode.SessionEnded);
    expect(
      (await ctx.app.inject({ method: 'GET', url: '/me', cookies: { sid: otherSid } })).statusCode,
    ).toBe(401);
    const again = await ctx.app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'owner@example.com', password: 'correct-horse' },
    });
    expect(again.statusCode).toBe(401);
  });

  it('keeps the DM history for the other person, read-only, as "deleted user"', async () => {
    await befriend(owner, member);
    const dm = (await as(owner, 'POST', `/dms/${member.id}`)).json().chat.id;
    await postText(owner, dm, 'remember me');

    await deleteMe(owner);

    const summary = (await as(member, 'GET', '/chats'))
      .json<{ chats: ChatSummary[] }>()
      .chats.find((c) => c.id === dm)!;
    expect(summary.dm).toEqual({ peer: null, canPost: false });
    const history = (await as(member, 'GET', `/chats/${dm}/messages`)).json<HistoryResponse>();
    expect(history.messages.map((m) => [m.author, m.body])).toEqual([[null, 'remember me']]);
    expect((await as(member, 'POST', `/chats/${dm}/messages`, { body: 'hello?' })).statusCode).toBe(
      403,
    );
  });

  it('deletes a DM once nobody is left in it', async () => {
    await befriend(owner, member);
    const dm = (await as(owner, 'POST', `/dms/${member.id}`)).json().chat.id;
    await postFile(owner, dm);
    await deleteMe(owner);
    expect(await ctx.db.select().from(chats).where(eq(chats.id, dm))).toHaveLength(1);
    await deleteMe(member);
    expect(await ctx.db.select().from(chats).where(eq(chats.id, dm))).toEqual([]);
    expect(existsSync(dirOf(dm))).toBe(false);
  });

  it('frees the username and email', async () => {
    await deleteMe(member);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'member@example.com', username: 'member', password: 'another-pass' },
    });
    expect(res.statusCode).toBe(201);
  });

  it('tells the people affected', async () => {
    const owned = await populatedRoom('owned');
    const shared = await populatedRoom('shared', member);
    await joinRoomAs(ctx.app, owner, shared);
    await befriend(owner, admin);
    const memberTab = await openReadySocket(ctx.app, member.sid);
    const adminTab = await openReadySocket(ctx.app, admin.sid);

    await deleteMe(owner);

    const memberEvents = [await memberTab.next(), await memberTab.next()];
    expect(memberEvents).toEqual(
      expect.arrayContaining([
        { type: 'membership', chatId: owned, userId: owner.id, change: 'room_deleted' },
        { type: 'membership', chatId: shared, userId: owner.id, change: 'left' },
      ]),
    );
    const adminEvents = [await adminTab.next(), await adminTab.next(), await adminTab.next()];
    expect(adminEvents).toEqual(
      expect.arrayContaining([{ type: 'friend.update', userId: owner.id, change: 'removed' }]),
    );
  });
});
