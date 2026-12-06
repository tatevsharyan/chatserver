import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { ChatSummary, HistoryResponse, Message } from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

/*
 * Replies, edit and delete (DESIGN.md §7) and the §8 row "Delete any message",
 * tried as member, admin and owner. In the room: owner, admin, member, other.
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
beforeEach(async () => {
  await resetDb(ctx.db);
  owner = await registerUser(ctx.app, 'owner');
  admin = await registerUser(ctx.app, 'admin');
  member = await registerUser(ctx.app, 'member');
  other = await registerUser(ctx.app, 'other');
  room = await createRoomAs(ctx.app, owner, 'team');
  for (const u of [admin, member, other]) await joinRoomAs(ctx.app, u, room);
  await as(owner, 'POST', `/rooms/${room}/admins/${admin.id}`);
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
async function post(
  user: TestUser,
  body: string,
  replyToId?: number,
  chatId = room,
): Promise<Message> {
  const res = await as(user, 'POST', `/chats/${chatId}/messages`, {
    body,
    ...(replyToId ? { replyToId } : {}),
  });
  expect(res.statusCode).toBe(201);
  return res.json().message;
}
async function postFile(user: TestUser, comment: string, replyToId?: number): Promise<Message> {
  const parts: Parameters<typeof multipart>[0] = [{ name: 'comment', value: comment }];
  if (replyToId) parts.push({ name: 'replyToId', value: String(replyToId) });
  parts.push({ name: 'file', filename: 'notes.txt', data: Buffer.from('file body') });
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/chats/${room}/messages`,
    ...multipart(parts),
    cookies: { sid: user.sid },
  });
  expect(res.statusCode).toBe(201);
  return res.json().message;
}
const edit = (user: TestUser, id: number, body: string) =>
  as(user, 'PATCH', `/messages/${id}`, { body });
const del = (user: TestUser, id: number) => as(user, 'DELETE', `/messages/${id}`);
const history = async (user: TestUser, chatId = room) =>
  (await as(user, 'GET', `/chats/${chatId}/messages`)).json<HistoryResponse>().messages;
const filesOnDisk = () => {
  const dir = path.join(ctx.filesDir, room);
  return existsSync(dir) ? readdirSync(dir) : [];
};

async function dmBetween(x: TestUser, y: TestUser): Promise<string> {
  await as(x, 'POST', '/friend-requests', { username: y.username });
  const req = (await as(y, 'GET', '/friends')).json().incoming[0];
  await as(y, 'POST', `/friend-requests/${req.id}/accept`);
  return (await as(x, 'POST', `/dms/${y.id}`)).json().chat.id;
}

describe('replies', () => {
  it('carry a quote of the original, in the response, history and the event', async () => {
    const original = await post(member, 'What time is the demo?\nAsking for   a friend.');
    const memberTab = await openReadySocket(ctx.app, member.sid);
    const reply = await post(owner, 'At five.', original.id);
    expect(reply.replyToId).toBe(original.id);
    expect(reply.replyTo).toEqual({
      id: original.id,
      author: { id: member.id, username: 'member' },
      preview: 'What time is the demo? Asking for a friend.',
      deleted: false,
    });
    expect((await history(other))[0]!.replyTo).toEqual(reply.replyTo);
    expect(await memberTab.next()).toEqual({ type: 'message.new', message: reply });
  });

  it('quote a file by its comment, or by name', async () => {
    const withComment = await postFile(member, 'the agenda');
    const bare = await postFile(member, '');
    expect((await post(owner, 'ok', withComment.id)).replyTo!.preview).toBe('the agenda');
    expect((await post(owner, 'ok', bare.id)).replyTo!.preview).toBe('📎 notes.txt');
    // A file can be a reply too.
    const fileReply = await postFile(owner, 'here', bare.id);
    expect(fileReply.replyTo!.id).toBe(bare.id);
  });

  it('shorten long originals', async () => {
    const original = await post(member, 'x'.repeat(500));
    const preview = (await post(owner, 'ok', original.id)).replyTo!.preview;
    expect(preview).toHaveLength(140);
    expect(preview.endsWith('…')).toBe(true);
  });

  it('must point at a message in the same chat', async () => {
    const elsewhere = await createRoomAs(ctx.app, owner, 'elsewhere');
    const foreign = await post(owner, 'in another room', undefined, elsewhere);
    for (const replyToId of [foreign.id, 999999]) {
      const res = await as(owner, 'POST', `/chats/${room}/messages`, { body: 'x', replyToId });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_reply');
    }
  });

  it('show "message deleted" once the original is gone', async () => {
    const original = await post(member, 'oops');
    const reply = await post(owner, 'what?', original.id);
    expect((await del(member, original.id)).statusCode).toBe(204);
    const found = (await history(owner)).find((m) => m.id === reply.id)!;
    expect(found.replyToId).toBe(original.id);
    expect(found.replyTo).toEqual({ id: original.id, author: null, preview: '', deleted: true });
  });
});

describe('edit (author only)', () => {
  it('changes the text, marks it edited and tells the room', async () => {
    const msg = await post(member, 'helo');
    expect(msg.editedAt).toBeNull();
    const ownerTab = await openReadySocket(ctx.app, owner.sid);
    const res = await edit(member, msg.id, 'hello');
    expect(res.statusCode).toBe(200);
    const edited: Message = res.json().message;
    expect(edited).toMatchObject({ id: msg.id, body: 'hello', createdAt: msg.createdAt });
    expect(edited.editedAt).not.toBeNull();
    expect(await ownerTab.next()).toEqual({ type: 'message.edited', message: edited });
  });

  it('nobody else may edit, not even the owner or an admin', async () => {
    const msg = await post(member, 'mine');
    for (const user of [other, admin, owner]) {
      const res = await edit(user, msg.id, 'hijacked');
      expect(res.statusCode).toBe(403);
    }
    expect((await history(member))[0]!.body).toBe('mine');
  });

  it('keeps the §7 rules for text', async () => {
    const msg = await post(member, 'x');
    expect((await edit(member, msg.id, '   ')).statusCode).toBe(400);
    expect((await edit(member, msg.id, '€'.repeat(1025))).statusCode).toBe(400);
  });

  it("edits a file message's comment, which may become empty", async () => {
    const msg = await postFile(member, 'draft');
    const res = await edit(member, msg.id, 'final');
    expect(res.json().message.attachments[0].comment).toBe('final');
    expect(res.json().message.body).toBe('');
    expect((await edit(member, msg.id, '')).json().message.attachments[0].comment).toBeNull();
  });

  it('is 404 for non-members and unknown ids', async () => {
    const msg = await post(member, 'x');
    const carol = await registerUser(ctx.app, 'carol');
    expect((await edit(carol, msg.id, 'y')).statusCode).toBe(404);
    expect((await edit(member, 999999, 'y')).statusCode).toBe(404);
    await as(member, 'POST', `/rooms/${room}/leave`);
    expect((await edit(member, msg.id, 'y')).statusCode).toBe(404);
  });
});

describe('delete (§8 "Delete any message")', () => {
  it('the author can delete their own; the room is told', async () => {
    const msg = await post(member, 'mine');
    const ownerTab = await openReadySocket(ctx.app, owner.sid);
    expect((await del(member, msg.id)).statusCode).toBe(204);
    expect(await ownerTab.next()).toEqual({
      type: 'message.deleted',
      chatId: room,
      messageId: msg.id,
    });
    expect(await history(owner)).toEqual([]);
    expect((await del(member, msg.id)).statusCode).toBe(404);
  });

  it('member ✗ · admin ✓ · owner ✓ for other people’s messages', async () => {
    const a = await post(other, 'one');
    const b = await post(other, 'two');
    const c = await post(owner, 'by the owner');

    expect((await del(member, a.id)).statusCode).toBe(403);
    expect((await del(admin, a.id)).statusCode).toBe(204);
    expect((await del(owner, b.id)).statusCode).toBe(204);
    // An admin may delete even the owner's message (§8: "any message").
    expect((await del(admin, c.id)).statusCode).toBe(204);
    expect(await history(owner)).toEqual([]);
  });

  it('never by an "admin" in a DM; only the author (§7)', async () => {
    const dm = await dmBetween(owner, member);
    const msg = await post(member, 'dm text', undefined, dm);
    expect((await del(owner, msg.id)).statusCode).toBe(403);
    expect((await del(member, msg.id)).statusCode).toBe(204);
  });

  it('a frozen DM is read-only: no edits or deletes, even your own (R5)', async () => {
    const dm = await dmBetween(owner, member);
    const msg = await post(member, 'before', undefined, dm);
    await as(owner, 'POST', `/bans/${member.id}`);
    for (const res of [await edit(member, msg.id, 'after'), await del(member, msg.id)]) {
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('dm_read_only');
    }
  });

  it('removes the message’s files from disk', async () => {
    const msg = await postFile(member, 'bye');
    expect(filesOnDisk()).toEqual([msg.attachments[0]!.id]);
    await del(admin, msg.id);
    expect(filesOnDisk()).toEqual([]);
    expect((await as(owner, 'GET', `/files/${msg.attachments[0]!.id}`)).statusCode).toBe(404);
  });

  it('lowers the unread count', async () => {
    const msg = await post(other, 'unread');
    const unread = async () =>
      (await as(member, 'GET', '/chats')).json<{ chats: ChatSummary[] }>().chats[0]!.unread;
    expect(await unread()).toBe(1);
    await del(other, msg.id);
    expect(await unread()).toBe(0);
  });

  it('is 404 for non-members', async () => {
    const msg = await post(member, 'x');
    const carol = await registerUser(ctx.app, 'carol');
    expect((await del(carol, msg.id)).statusCode).toBe(404);
  });
});
