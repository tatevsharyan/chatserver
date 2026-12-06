import {
  HISTORY_PAGE_DEFAULT,
  MESSAGE_MAX_BYTES,
  utf8Length,
  type HistoryResponse,
  type Message,
} from '@chat/shared';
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

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});

let alice: TestUser;
let roomId: string;
let URL_MESSAGES: string;

/** Every test starts with alice and her public room #lobby. */
beforeEach(async () => {
  await resetDb(ctx.db);
  alice = await registerUser(ctx.app, 'alice');
  roomId = await createRoomAs(ctx.app, alice, 'lobby');
  URL_MESSAGES = `/chats/${roomId}/messages`;
});
afterEach(async () => {
  await closeAllSockets(ctx.app);
});

/** Registers a user who joins #lobby. Returns their session id. */
async function member(username: string): Promise<string> {
  const user = await registerUser(ctx.app, username);
  expect((await joinRoomAs(ctx.app, user, roomId)).statusCode).toBe(200);
  return user.sid;
}

function send(sid: string | undefined, body: unknown, url = URL_MESSAGES) {
  return ctx.app.inject({
    method: 'POST',
    url,
    payload: { body },
    ...(sid ? { cookies: { sid } } : {}),
  });
}

function history(sid: string | undefined, query = '', url = URL_MESSAGES) {
  return ctx.app.inject({
    method: 'GET',
    url: `${url}${query}`,
    ...(sid ? { cookies: { sid } } : {}),
  });
}

/** Inserts n messages by `authorId` directly, oldest first; bodies are "m1".."mn". */
async function seedMessages(authorId: string, n: number): Promise<void> {
  await ctx.db.insert(messages).values(
    Array.from({ length: n }, (_, i) => ({
      chatId: roomId,
      authorId,
      body: `m${i + 1}`,
    })),
  );
}

describe('GET /chats', () => {
  it('lists only the rooms the user is a member of, with their role', async () => {
    const bob = await registerUser(ctx.app, 'bob');
    await createRoomAs(ctx.app, bob, 'bobs-room');

    const res = await ctx.app.inject({ method: 'GET', url: '/chats', cookies: { sid: alice.sid } });
    expect(res.statusCode).toBe(200);
    expect(res.json().chats).toEqual([
      {
        id: roomId,
        kind: 'room',
        name: 'lobby',
        description: null,
        visibility: 'public',
        role: 'owner',
        dm: null,
        unread: 0,
        lastReadMessageId: null,
      },
    ]);

    await joinRoomAs(ctx.app, bob, roomId);
    const bobs = await ctx.app.inject({ method: 'GET', url: '/chats', cookies: { sid: bob.sid } });
    expect(bobs.json().chats.map((c: { name: string; role: string }) => [c.name, c.role])).toEqual([
      ['bobs-room', 'owner'],
      ['lobby', 'member'],
    ]);
  });

  it('requires a session', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/chats' })).statusCode).toBe(401);
  });
});

describe('POST /chats/:id/messages', () => {
  it('saves the message and returns it with its author', async () => {
    const sid = alice.sid;
    const body = 'Hello 👋\nsecond line\n\n  indented';
    const res = await send(sid, body);
    expect(res.statusCode).toBe(201);

    const message: Message = res.json().message;
    expect(message).toMatchObject({
      chatId: roomId,
      author: { username: 'alice' },
      body, // multiline, emoji and whitespace preserved
      replyToId: null,
      editedAt: null,
    });
    expect(message.id).toBeGreaterThan(0);

    const page: HistoryResponse = (await history(sid)).json();
    expect(page.messages).toEqual([message]);
  });

  it('accepts exactly 3072 bytes of UTF-8 and rejects 3075', async () => {
    const sid = alice.sid;
    const atLimit = '€'.repeat(MESSAGE_MAX_BYTES / 3); // 1024 chars × 3 bytes
    const overLimit = '€'.repeat(MESSAGE_MAX_BYTES / 3 + 1); // 1025 chars, 3075 bytes
    expect(Buffer.byteLength(atLimit)).toBe(MESSAGE_MAX_BYTES);

    expect((await send(sid, atLimit)).statusCode).toBe(201);
    const res = await send(sid, overLimit);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('validation_error');
  });

  it('counts emoji as 4 bytes', async () => {
    const sid = alice.sid;
    expect((await send(sid, '😀'.repeat(768))).statusCode).toBe(201); // 3072 bytes
    expect((await send(sid, '😀'.repeat(768) + 'a')).statusCode).toBe(400);
  });

  it.each([
    ['empty', ''],
    ['whitespace only', '  \n\t '],
    ['not a string', 42],
  ])('rejects a %s body', async (_label, body) => {
    const sid = alice.sid;
    expect((await send(sid, body)).statusCode).toBe(400);
  });

  it('returns 404 for an unknown chat and 400 for a malformed id', async () => {
    const sid = alice.sid;
    const unknown = '00000000-0000-4000-8000-00000000ffff';
    expect((await send(sid, 'hi', `/chats/${unknown}/messages`)).statusCode).toBe(404);
    expect((await send(sid, 'hi', '/chats/not-a-uuid/messages')).statusCode).toBe(400);
  });

  it('requires a session', async () => {
    expect((await send(undefined, 'hi')).statusCode).toBe(401);
  });
});

describe('GET /chats/:id/messages (history)', () => {
  it('pages newest first with keyset paging', async () => {
    const sid = alice.sid;
    await seedMessages(alice.id, 120);

    const first: HistoryResponse = (await history(sid)).json();
    expect(first.messages).toHaveLength(HISTORY_PAGE_DEFAULT);
    expect(first.messages[0]!.body).toBe('m120');
    expect(first.messages.at(-1)!.body).toBe('m71');
    expect(first.hasMore).toBe(true);

    const second: HistoryResponse = (
      await history(sid, `?before=${first.messages.at(-1)!.id}`)
    ).json();
    expect(second.messages.map((m) => m.body)).toEqual(
      Array.from({ length: 50 }, (_, i) => `m${70 - i}`),
    );
    expect(second.hasMore).toBe(true);

    const third: HistoryResponse = (
      await history(sid, `?before=${second.messages.at(-1)!.id}`)
    ).json();
    expect(third.messages).toHaveLength(20);
    expect(third.messages.at(-1)!.body).toBe('m1');
    expect(third.hasMore).toBe(false);
  });

  it('honours limit and says hasMore=false at an exact boundary', async () => {
    const sid = alice.sid;
    await seedMessages(alice.id, 10);

    const page: HistoryResponse = (await history(sid, '?limit=10')).json();
    expect(page.messages).toHaveLength(10);
    expect(page.hasMore).toBe(false);
    expect((await history(sid, '?limit=3')).json().messages).toHaveLength(3);
  });

  it('returns an empty page for an empty chat', async () => {
    const sid = alice.sid;
    expect((await history(sid)).json()).toEqual({ messages: [], hasMore: false });
  });

  it.each(['?limit=0', '?limit=101', '?limit=abc', '?before=0', '?before=-5'])(
    'rejects %s',
    async (query) => {
      const sid = alice.sid;
      expect((await history(sid, query)).statusCode).toBe(400);
    },
  );

  it('returns 404 for an unknown chat and requires a session', async () => {
    const sid = alice.sid;
    const unknown = '00000000-0000-4000-8000-00000000ffff';
    expect((await history(sid, '', `/chats/${unknown}/messages`)).statusCode).toBe(404);
    expect((await history(undefined)).statusCode).toBe(401);
  });
});

describe('fan-out', () => {
  it('pushes message.new to every tab of every connected user, after saving', async () => {
    const aliceSid = alice.sid;
    const bobSid = await member('bob');
    const aliceTab = await openReadySocket(ctx.app, aliceSid);
    const bobTab1 = await openReadySocket(ctx.app, bobSid);
    const bobTab2 = await openReadySocket(ctx.app, bobSid);

    const res = await send(aliceSid, 'hi bob');
    const saved: Message = res.json().message;

    for (const tab of [aliceTab, bobTab1, bobTab2]) {
      expect(await tab.next()).toEqual({ type: 'message.new', message: saved });
    }
  });

  it('pushes only to members; non-members can neither read nor post', async () => {
    const carol = await registerUser(ctx.app, 'carol');
    const carolTab = await openReadySocket(ctx.app, carol.sid);

    expect((await send(alice.sid, 'members only')).statusCode).toBe(201);
    await carolTab.expectSilence();

    expect((await history(carol.sid)).statusCode).toBe(404);
    expect((await send(carol.sid, 'let me in')).statusCode).toBe(404);
  });

  it('pushes nothing for a rejected message', async () => {
    const aliceSid = alice.sid;
    const tab = await openReadySocket(ctx.app, aliceSid);
    expect((await send(aliceSid, '')).statusCode).toBe(400);
    await tab.expectSilence();
  });

  it('keeps messages for users who were offline (R11)', async () => {
    const aliceSid = alice.sid;
    const bobSid = await member('bob');
    await ctx.app.inject({ method: 'POST', url: '/auth/logout', cookies: { sid: bobSid } });

    await send(aliceSid, 'while you were away');

    const login = await ctx.app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'bob@example.com', password: 'correct-horse' },
    });
    const bobAgain = login.cookies.find((c) => c.name === 'sid')!.value;
    const page: HistoryResponse = (await history(bobAgain)).json();
    expect(page.messages.map((m) => m.body)).toEqual(['while you were away']);
  });
});

describe('utf8Length', () => {
  it.each(['', 'ascii', 'é', '€', '😀', 'a😀b€é\n', '\ud800', 'x\udc00y'])(
    'matches Buffer.byteLength for %j',
    (s) => {
      expect(utf8Length(s)).toBe(Buffer.byteLength(s, 'utf8'));
    },
  );
});
