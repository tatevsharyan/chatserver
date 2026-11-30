import type { RoomBansResponse, RoomCatalogResponse } from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

/*
 * DESIGN.md §8 ban rows, each tried as member, admin and owner: remove (= ban)
 * a plain member, ban an admin (owner only, Q2), view the ban list, unban.
 * Plus R6 (the owner can't be banned) and R7 (no rejoin until unbanned).
 */

let ctx: TestContext;
let owner: TestUser;
let admin: TestUser;
let member: TestUser;
let other: TestUser;
let room: string;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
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

const ban = (by: TestUser, target: TestUser) => as(by, 'POST', `/rooms/${room}/bans/${target.id}`);
const unbanReq = (by: TestUser, target: TestUser) =>
  as(by, 'DELETE', `/rooms/${room}/bans/${target.id}`);
const bans = async (by: TestUser) =>
  (await as(by, 'GET', `/rooms/${room}/bans`)).json<RoomBansResponse>().bans;
const isMember = async (user: TestUser) =>
  (await as(user, 'GET', '/chats')).json().chats.some((c: { id: string }) => c.id === room);

/** owner's public room #team with an admin and two plain members. */
beforeEach(async () => {
  await resetDb(ctx.db);
  owner = await registerUser(ctx.app, 'owner');
  admin = await registerUser(ctx.app, 'admin');
  member = await registerUser(ctx.app, 'member');
  other = await registerUser(ctx.app, 'other');
  room = await createRoomAs(ctx.app, owner, 'team');
  for (const u of [admin, member, other]) await joinRoomAs(ctx.app, u, room);
  expect((await as(owner, 'POST', `/rooms/${room}/admins/${admin.id}`)).statusCode).toBe(204);
});

describe('remove (= ban) a plain member', () => {
  it('admin can; the member is out and listed as banned by the admin', async () => {
    expect((await ban(admin, member)).statusCode).toBe(204);
    expect(await isMember(member)).toBe(false);
    expect(await bans(owner)).toEqual([
      {
        user: { id: member.id, username: 'member' },
        bannedBy: { id: admin.id, username: 'admin' },
        createdAt: expect.any(String),
      },
    ]);
  });

  it('owner can', async () => {
    expect((await ban(owner, member)).statusCode).toBe(204);
    expect(await isMember(member)).toBe(false);
  });

  it('member cannot', async () => {
    const res = await ban(member, other);
    expect(res.statusCode).toBe(403);
    expect(await isMember(other)).toBe(true);
  });

  it('non-members get 404, and only members can be banned', async () => {
    const outsider = await registerUser(ctx.app, 'outsider');
    expect((await ban(outsider, member)).statusCode).toBe(404);
    expect((await ban(owner, outsider)).json().error).toBe('not_a_member');
  });
});

describe('ban an admin', () => {
  it('only the owner can (Q2); the admin role goes with the membership', async () => {
    await as(owner, 'POST', `/rooms/${room}/admins/${member.id}`);
    expect((await ban(admin, member)).statusCode).toBe(403);
    expect((await ban(admin, admin)).statusCode).toBe(403);

    expect((await ban(owner, admin)).statusCode).toBe(204);
    expect(await isMember(admin)).toBe(false);
    // Unbanned and back: a plain member again.
    await unbanReq(owner, admin);
    await joinRoomAs(ctx.app, admin, room);
    const members = (await as(owner, 'GET', `/chats/${room}/members`)).json().members;
    expect(members.find((m: { user: { id: string } }) => m.user.id === admin.id).role).toBe(
      'member',
    );
  });

  it('nobody can ban the owner (R6)', async () => {
    expect((await ban(admin, owner)).statusCode).toBe(403);
    expect((await ban(owner, owner)).statusCode).toBe(403);
    expect(await isMember(owner)).toBe(true);
  });
});

describe('ban list and unban', () => {
  beforeEach(async () => {
    await ban(owner, member);
  });

  it('admins and the owner see the ban list; members do not', async () => {
    expect(await bans(admin)).toHaveLength(1);
    expect((await as(other, 'GET', `/rooms/${room}/bans`)).statusCode).toBe(403);
    expect((await as(member, 'GET', `/rooms/${room}/bans`)).statusCode).toBe(404); // no longer a member
  });

  it('member cannot unban; admin can', async () => {
    expect((await unbanReq(other, member)).statusCode).toBe(403);
    expect((await unbanReq(admin, member)).statusCode).toBe(204);
    expect(await bans(owner)).toEqual([]);
    expect((await unbanReq(admin, member)).statusCode).toBe(404);
  });

  it('owner can unban', async () => {
    expect((await unbanReq(owner, member)).statusCode).toBe(204);
  });
});

describe('R7: banned users stay out until unbanned', () => {
  it('cannot rejoin a public room; can after unban; unban alone does not re-add', async () => {
    await ban(admin, member);
    const join = await joinRoomAs(ctx.app, member, room);
    expect(join.statusCode).toBe(403);
    expect(join.json().error).toBe('banned_from_room');

    const catalog = (await as(member, 'GET', '/rooms/public')).json<RoomCatalogResponse>().rooms;
    expect(catalog).toEqual([expect.objectContaining({ id: room, joined: false, banned: true })]);

    await unbanReq(admin, member);
    expect(await isMember(member)).toBe(false);
    expect((await joinRoomAs(ctx.app, member, room)).statusCode).toBe(200);
  });

  it('cannot come back through an invitation to a private room', async () => {
    await as(owner, 'PATCH', `/rooms/${room}`, { visibility: 'private' });
    const outsider = await registerUser(ctx.app, 'outsider');
    await as(owner, 'POST', `/rooms/${room}/invites`, { username: 'outsider' });
    await joinRoomAs(ctx.app, outsider, room);

    await ban(owner, outsider);
    expect(
      (await as(owner, 'POST', `/rooms/${room}/invites`, { username: 'outsider' })).json().error,
    ).toBe('user_banned');
    expect((await joinRoomAs(ctx.app, outsider, room)).statusCode).toBe(404);
  });

  it('loses read and post access at once (R8)', async () => {
    await as(member, 'POST', `/chats/${room}/messages`, { body: 'before the ban' });
    await ban(admin, member);
    expect((await as(member, 'GET', `/chats/${room}/messages`)).statusCode).toBe(404);
    expect((await as(member, 'POST', `/chats/${room}/messages`, { body: 'hi' })).statusCode).toBe(
      404,
    );
    expect((await as(member, 'GET', `/chats/${room}/members`)).statusCode).toBe(404);
    // Their old messages stay for everyone else.
    const history = (await as(owner, 'GET', `/chats/${room}/messages`)).json().messages;
    expect(history.map((m: { body: string }) => m.body)).toEqual(['before the ban']);
  });
});

describe('live effect', () => {
  it('every tab of the banned user is told, and room messages stop reaching them', async () => {
    const tab1 = await openReadySocket(ctx.app, member.sid);
    const tab2 = await openReadySocket(ctx.app, member.sid);
    const ownerTab = await openReadySocket(ctx.app, owner.sid);

    await ban(admin, member);
    const banned = { type: 'membership', chatId: room, userId: member.id, change: 'banned' };
    expect(await tab1.next()).toEqual(banned);
    expect(await tab2.next()).toEqual(banned);
    expect(await ownerTab.next()).toEqual(banned);

    await as(owner, 'POST', `/chats/${room}/messages`, { body: 'after the ban' });
    expect((await ownerTab.next()).type).toBe('message.new');
    await tab1.expectSilence();
    await tab2.expectSilence();

    await unbanReq(admin, member);
    const unbanned = { ...banned, change: 'unbanned' };
    expect(await ownerTab.next()).toEqual(unbanned);
    expect(await tab1.next()).toEqual(unbanned);
  });

  it('presence of the banned user stops reaching the room', async () => {
    // other shares only this room with member.
    const otherTab = await openReadySocket(ctx.app, other.sid, { presence: true });
    expect((await otherTab.next()).type).toBe('presence'); // other's own online
    await ban(owner, member);
    expect((await otherTab.next()).type).toBe('membership');

    await openReadySocket(ctx.app, member.sid);
    await otherTab.expectSilence();
  });
});
