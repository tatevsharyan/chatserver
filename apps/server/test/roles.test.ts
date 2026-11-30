import type { ChatMembersResponse, RoomInvitesResponse } from '@chat/shared';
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
 * DESIGN.md §8 rows covered here, each tried as member, admin and owner:
 * make admin, remove admin (never the owner's), edit room settings,
 * view/revoke invitations. Non-members always get 404.
 */

let ctx: TestContext;
let owner: TestUser;
let admin: TestUser;
let member: TestUser;
let outsider: TestUser;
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

const makeAdmin = (by: TestUser, target: TestUser) =>
  as(by, 'POST', `/rooms/${room}/admins/${target.id}`);
const removeAdmin = (by: TestUser, target: TestUser) =>
  as(by, 'DELETE', `/rooms/${room}/admins/${target.id}`);
const roleOf = async (user: TestUser) =>
  (await as(owner, 'GET', `/chats/${room}/members`))
    .json<ChatMembersResponse>()
    .members.find((m) => m.user.id === user.id)?.role;

/** owner's public room #team: admin is an admin, member a plain member, outsider not in it. */
beforeEach(async () => {
  await resetDb(ctx.db);
  owner = await registerUser(ctx.app, 'owner');
  admin = await registerUser(ctx.app, 'admin');
  member = await registerUser(ctx.app, 'member');
  outsider = await registerUser(ctx.app, 'outsider');
  room = await createRoomAs(ctx.app, owner, 'team');
  await joinRoomAs(ctx.app, admin, room);
  await joinRoomAs(ctx.app, member, room);
  expect((await makeAdmin(owner, admin)).statusCode).toBe(204);
});

describe('make admin', () => {
  it('owner can (§8)', async () => {
    expect((await makeAdmin(owner, member)).statusCode).toBe(204);
    expect(await roleOf(member)).toBe('admin');
  });

  it('admin can (Q3)', async () => {
    expect((await makeAdmin(admin, member)).statusCode).toBe(204);
    expect(await roleOf(member)).toBe('admin');
  });

  it('member cannot', async () => {
    const res = await makeAdmin(member, member);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('forbidden');
    expect(await roleOf(member)).toBe('member');
  });

  it('non-member gets 404', async () => {
    expect((await makeAdmin(outsider, member)).statusCode).toBe(404);
  });

  it('target must be a plain member', async () => {
    expect((await makeAdmin(owner, outsider)).json().error).toBe('not_a_member');
    expect((await makeAdmin(owner, admin)).json().error).toBe('already_admin');
    expect((await makeAdmin(admin, owner)).json().error).toBe('already_admin');
    expect(await roleOf(owner)).toBe('owner');
  });
});

describe('remove admin', () => {
  it('owner can', async () => {
    expect((await removeAdmin(owner, admin)).statusCode).toBe(204);
    expect(await roleOf(admin)).toBe('member');
  });

  it('admin can remove another admin, and step down', async () => {
    await makeAdmin(owner, member);
    expect((await removeAdmin(admin, member)).statusCode).toBe(204);
    expect(await roleOf(member)).toBe('member');
    expect((await removeAdmin(admin, admin)).statusCode).toBe(204);
    expect(await roleOf(admin)).toBe('member');
  });

  it('member cannot', async () => {
    expect((await removeAdmin(member, admin)).statusCode).toBe(403);
    expect(await roleOf(admin)).toBe('admin');
  });

  it('nobody can take admin from the owner (R6)', async () => {
    expect((await removeAdmin(admin, owner)).statusCode).toBe(403);
    expect((await removeAdmin(owner, owner)).statusCode).toBe(403);
    expect(await roleOf(owner)).toBe('owner');
  });

  it('target must be an admin', async () => {
    expect((await removeAdmin(owner, member)).json().error).toBe('not_admin');
    expect((await removeAdmin(owner, outsider)).statusCode).toBe(404);
    expect((await removeAdmin(outsider, admin)).statusCode).toBe(404);
  });
});

describe('room settings (PATCH /rooms/:id)', () => {
  const patch = (by: TestUser, body: object) => as(by, 'PATCH', `/rooms/${room}`, body);

  it('only the owner can edit', async () => {
    expect((await patch(member, { description: 'x' })).statusCode).toBe(403);
    expect((await patch(admin, { description: 'x' })).statusCode).toBe(403);
    expect((await patch(outsider, { description: 'x' })).statusCode).toBe(404);

    const res = await patch(owner, { name: 'Team-2', description: 'New topic' });
    expect(res.statusCode).toBe(200);
    expect(res.json().chat).toMatchObject({
      name: 'Team-2',
      description: 'New topic',
      role: 'owner',
    });
    const chats = (await as(member, 'GET', '/chats')).json().chats;
    expect(chats[0]).toMatchObject({ name: 'Team-2', description: 'New topic', role: 'member' });
  });

  it('keeps names unique, but allows changing only the case of your own', async () => {
    await createRoomAs(ctx.app, outsider, 'taken');
    expect((await patch(owner, { name: 'TAKEN' })).json().error).toBe('room_name_taken');
    expect((await patch(owner, { name: 'TEAM' })).statusCode).toBe(200);
  });

  it('validates input', async () => {
    expect((await patch(owner, {})).statusCode).toBe(400);
    expect((await patch(owner, { name: 'a b' })).statusCode).toBe(400);
    expect((await patch(owner, { visibility: 'secret' })).statusCode).toBe(400);
  });

  it('clears the description with an empty string', async () => {
    await patch(owner, { description: 'something' });
    const res = await patch(owner, { description: '  ' });
    expect(res.json().chat.description).toBeNull();
  });

  it('visibility: members stay; going public drops pending invitations', async () => {
    expect((await patch(owner, { visibility: 'private' })).statusCode).toBe(200);
    expect(await roleOf(member)).toBe('member');
    const catalog = (await as(outsider, 'GET', '/rooms/public')).json().rooms;
    expect(catalog).toEqual([]);

    await as(owner, 'POST', `/rooms/${room}/invites`, { username: 'outsider' });
    expect((await patch(owner, { visibility: 'public' })).statusCode).toBe(200);
    expect((await as(outsider, 'GET', '/invites')).json().invitations).toEqual([]);
    // Public again: joinable without an invitation.
    expect((await joinRoomAs(ctx.app, outsider, room)).statusCode).toBe(200);
  });
});

describe('room invitations (admin view)', () => {
  beforeEach(async () => {
    await as(owner, 'PATCH', `/rooms/${room}`, { visibility: 'private' });
    // Any member may invite (Q4).
    expect(
      (await as(member, 'POST', `/rooms/${room}/invites`, { username: 'outsider' })).statusCode,
    ).toBe(204);
  });

  it('admins and the owner see pending invitations; members do not', async () => {
    for (const user of [owner, admin]) {
      const res = await as(user, 'GET', `/rooms/${room}/invites`);
      expect(res.statusCode).toBe(200);
      expect(res.json<RoomInvitesResponse>().invites).toEqual([
        {
          user: { id: outsider.id, username: 'outsider' },
          invitedBy: { id: member.id, username: 'member' },
          createdAt: expect.any(String),
        },
      ]);
    }
    expect((await as(member, 'GET', `/rooms/${room}/invites`)).statusCode).toBe(403);
    expect((await as(outsider, 'GET', `/rooms/${room}/invites`)).statusCode).toBe(404);
  });

  it('admins can revoke; the invitee then cannot join', async () => {
    const url = `/rooms/${room}/invites/${outsider.id}`;
    expect((await as(member, 'DELETE', url)).statusCode).toBe(403);
    expect((await as(admin, 'DELETE', url)).statusCode).toBe(204);
    expect((await as(admin, 'DELETE', url)).statusCode).toBe(404);
    expect((await joinRoomAs(ctx.app, outsider, room)).statusCode).toBe(404);
  });
});

describe('events', () => {
  it('role changes reach members and the target', async () => {
    const ownerTab = await openReadySocket(ctx.app, owner.sid);
    const memberTab = await openReadySocket(ctx.app, member.sid);
    const outsiderTab = await openReadySocket(ctx.app, outsider.sid);

    await makeAdmin(admin, member);
    const event = { type: 'membership', chatId: room, userId: member.id, change: 'role_changed' };
    expect(await ownerTab.next()).toEqual(event);
    expect(await memberTab.next()).toEqual(event);
    await outsiderTab.expectSilence();
  });

  it('settings changes reach members', async () => {
    const memberTab = await openReadySocket(ctx.app, member.sid);
    await as(owner, 'PATCH', `/rooms/${room}`, { description: 'hi' });
    expect(await memberTab.next()).toEqual({
      type: 'membership',
      chatId: room,
      userId: owner.id,
      change: 'room_updated',
    });
  });

  it('invitations and revocations reach the invitee and members', async () => {
    await as(owner, 'PATCH', `/rooms/${room}`, { visibility: 'private' });
    const adminTab = await openReadySocket(ctx.app, admin.sid);
    const outsiderTab = await openReadySocket(ctx.app, outsider.sid);

    await as(member, 'POST', `/rooms/${room}/invites`, { username: 'outsider' });
    const invited = { type: 'membership', chatId: room, userId: outsider.id, change: 'invited' };
    expect(await adminTab.next()).toEqual(invited);
    expect(await outsiderTab.next()).toEqual(invited);

    await as(admin, 'DELETE', `/rooms/${room}/invites/${outsider.id}`);
    const revoked = { ...invited, change: 'invite_revoked' };
    expect(await adminTab.next()).toEqual(revoked);
    expect(await outsiderTab.next()).toEqual(revoked);
  });
});
