import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  FILE_MAX_BYTES,
  IMAGE_MAX_BYTES,
  sniffImage,
  type HistoryResponse,
  type Message,
} from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WS_TEST_HOST, closeAllSockets, openReadySocket } from './ws-client.js';
import {
  createRoomAs,
  createTestApp,
  fakePng,
  joinRoomAs,
  multipart,
  registerUser,
  resetDb,
  type TestContext,
  type TestUser,
} from './helpers.js';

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

function upload(
  user: TestUser,
  chatId: string,
  file: { filename: string; data: Buffer; type?: string } | null,
  extra: { comment?: string; origin?: string } = {},
) {
  const parts = [];
  if (extra.comment !== undefined) parts.push({ name: 'comment', value: extra.comment });
  if (file) parts.push({ name: 'file', ...file });
  const { payload, headers } = multipart(parts);
  return ctx.app.inject({
    method: 'POST',
    url: `/chats/${chatId}/messages`,
    payload,
    headers: { ...headers, host: WS_TEST_HOST, ...(extra.origin ? { origin: extra.origin } : {}) },
    cookies: { sid: user.sid },
  });
}
const download = (user: TestUser, id: string, query = '') =>
  ctx.app.inject({ method: 'GET', url: `/files/${id}${query}`, cookies: { sid: user.sid } });
const as = (user: TestUser, method: 'GET' | 'POST', url: string, payload?: object) =>
  ctx.app.inject({ method, url, cookies: { sid: user.sid }, ...(payload ? { payload } : {}) });
const filesOnDisk = (chatId: string) => {
  const dir = path.join(ctx.filesDir, chatId);
  return existsSync(dir) ? readdirSync(dir) : [];
};

describe('sniffImage', () => {
  it.each([
    ['png', fakePng(16), 'image/png'],
    ['jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]), 'image/jpeg'],
    ['gif', Buffer.from('GIF89a......'), 'image/gif'],
    ['webp', Buffer.from('RIFF\0\0\0\0WEBP'), 'image/webp'],
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), null],
    ['text', Buffer.from('hello world!'), null],
  ])('%s', (_label, bytes, expected) => {
    expect(sniffImage(new Uint8Array(bytes))).toBe(expected);
  });
});

describe('sending a file', () => {
  it('saves the file, returns the message with its attachment, and fans it out', async () => {
    const bobTab = await openReadySocket(ctx.app, bob.sid);
    const res = await upload(
      alice,
      room,
      { filename: 'notes.txt', data: Buffer.from('hello file') },
      { comment: '  read this  ' },
    );
    expect(res.statusCode).toBe(201);
    const message: Message = res.json().message;
    expect(message.body).toBe('');
    expect(message.attachments).toEqual([
      { id: expect.any(String), name: 'notes.txt', size: 10, isImage: false, comment: 'read this' },
    ]);
    expect(filesOnDisk(room)).toEqual([message.attachments[0]!.id]); // no .part left behind

    expect(await bobTab.next()).toEqual({ type: 'message.new', message });
    const history: HistoryResponse = (await as(bob, 'GET', `/chats/${room}/messages`)).json();
    expect(history.messages[0]!.attachments).toEqual(message.attachments);
  });

  it('decides "image" from the bytes, not the name', async () => {
    const png = await upload(alice, room, { filename: 'photo.txt', data: fakePng() });
    expect(png.json().message.attachments[0].isImage).toBe(true);
    const fake = await upload(alice, room, {
      filename: 'fake.png',
      data: Buffer.from('not an image'),
      type: 'image/png',
    });
    expect(fake.json().message.attachments[0].isImage).toBe(false);
    const svg = await upload(alice, room, {
      filename: 'logo.svg',
      data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      type: 'image/svg+xml',
    });
    expect(svg.json().message.attachments[0].isImage).toBe(false);
  });

  it('enforces 3 MB for images and 20 MB for other files (§9)', async () => {
    expect(
      (await upload(alice, room, { filename: 'a.png', data: fakePng(IMAGE_MAX_BYTES) })).statusCode,
    ).toBe(201);
    const bigImage = await upload(alice, room, {
      filename: 'b.zip',
      data: fakePng(IMAGE_MAX_BYTES + 1),
    });
    expect(bigImage.statusCode).toBe(413);
    expect(bigImage.json().error).toBe('file_too_large');

    // A 3 MB+ non-image is fine.
    const mid = Buffer.alloc(IMAGE_MAX_BYTES + 1, 0x61);
    expect((await upload(alice, room, { filename: 'c.bin', data: mid })).statusCode).toBe(201);

    expect(
      (await upload(alice, room, { filename: 'd.bin', data: Buffer.alloc(FILE_MAX_BYTES, 0x61) }))
        .statusCode,
    ).toBe(201);
    const tooBig = await upload(alice, room, {
      filename: 'e.bin',
      data: Buffer.alloc(FILE_MAX_BYTES + 1, 0x61),
    });
    expect(tooBig.statusCode).toBe(413);
    expect(tooBig.json().error).toBe('file_too_large');

    // Rejected uploads leave nothing on disk: only the three accepted files.
    expect(filesOnDisk(room)).toHaveLength(3);
  });

  it('rejects an empty file, a missing file and a second file', async () => {
    expect((await upload(alice, room, { filename: 'x', data: Buffer.alloc(0) })).json().error).toBe(
      'empty_file',
    );
    expect((await upload(alice, room, null, { comment: 'no file' })).json().error).toBe(
      'file_required',
    );
    const two = multipart([
      { name: 'file', filename: 'a.txt', data: Buffer.from('a') },
      { name: 'file', filename: 'b.txt', data: Buffer.from('b') },
    ]);
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/chats/${room}/messages`,
      ...two,
      cookies: { sid: alice.sid },
    });
    expect(res.statusCode).toBe(400);
    expect(filesOnDisk(room)).toEqual([]);
  });

  it('checks permission before storing anything', async () => {
    const carol = await registerUser(ctx.app, 'carol');
    const res = await upload(carol, room, { filename: 'a.txt', data: Buffer.from('x') });
    expect(res.statusCode).toBe(404);
    expect(filesOnDisk(room)).toEqual([]);
  });

  it('refuses a foreign Origin (cross-site form upload)', async () => {
    const res = await upload(
      alice,
      room,
      { filename: 'a.txt', data: Buffer.from('x') },
      { origin: 'http://evil.example' },
    );
    expect(res.statusCode).toBe(403);
    expect(
      (
        await upload(
          alice,
          room,
          { filename: 'a.txt', data: Buffer.from('x') },
          { origin: `http://${WS_TEST_HOST}` },
        )
      ).statusCode,
    ).toBe(201);
  });

  it('cleans the original filename (no paths, no control characters)', async () => {
    const res = await upload(alice, room, {
      filename: '../../etc/pass\twd',
      data: Buffer.from('x'),
    });
    expect(res.json().message.attachments[0].name).toBe('passwd');
    expect(filesOnDisk(room)).toHaveLength(1);
  });

  it('follows the DM rules (R4/R5): no files into a frozen DM', async () => {
    await as(alice, 'POST', '/friend-requests', { username: 'bob' });
    const req = (await as(bob, 'GET', '/friends')).json().incoming[0];
    await as(bob, 'POST', `/friend-requests/${req.id}/accept`);
    const dm = (await as(alice, 'POST', `/dms/${bob.id}`)).json().chat.id;
    expect(
      (await upload(alice, dm, { filename: 'a.txt', data: Buffer.from('x') })).statusCode,
    ).toBe(201);
    await as(bob, 'POST', `/bans/${alice.id}`);
    expect(
      (await upload(alice, dm, { filename: 'b.txt', data: Buffer.from('x') })).statusCode,
    ).toBe(403);
  });
});

describe('downloading (R8)', () => {
  async function send(data: Buffer, filename: string): Promise<string> {
    const res = await upload(alice, room, { filename, data });
    expect(res.statusCode).toBe(201);
    return res.json().message.attachments[0].id;
  }

  it('serves a file as a download with the original UTF-8 name', async () => {
    const id = await send(Buffer.from('report body'), 'отчёт 2026 (final).txt');
    const res = await download(bob, id);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('report body');
    expect(res.headers['content-type']).toBe('application/octet-stream');
    // ASCII fallback (non-ASCII → _), then the exact name, percent-encoded as UTF-8.
    const utf8 = `${encodeURIComponent('отчёт 2026')}%20%28final%29.txt`;
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="_____ 2026 (final).txt"; filename*=UTF-8''${utf8}`,
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-cache');
  });

  it('shows images inline only on request, and never non-images', async () => {
    const img = await send(fakePng(), 'pic.png');
    const inline = await download(bob, img, '?inline=1');
    expect(inline.headers['content-type']).toBe('image/png');
    expect(inline.headers['content-disposition']).toMatch(/^inline;/);
    expect(inline.headers['content-security-policy']).toContain('sandbox');
    expect((await download(bob, img)).headers['content-disposition']).toMatch(/^attachment;/);

    const html = await send(Buffer.from('<script>alert(1)</script>'), 'page.html');
    const res = await download(bob, html, '?inline=1');
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toMatch(/^attachment;/);
  });

  it('follows current membership: a banned user gets 404, the file stays on disk', async () => {
    const id = await send(Buffer.from('secret'), 'plan.txt');
    expect((await download(bob, id)).statusCode).toBe(200);

    await as(alice, 'POST', `/rooms/${room}/bans/${bob.id}`);
    const res = await download(bob, id);
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('file_not_found');
    expect(filesOnDisk(room)).toEqual([id]);

    await ctx.app.inject({
      method: 'DELETE',
      url: `/rooms/${room}/bans/${bob.id}`,
      cookies: { sid: alice.sid },
    });
    await joinRoomAs(ctx.app, bob, room);
    expect((await download(bob, id)).statusCode).toBe(200);
  });

  it('loses access on leaving, and is 404 for strangers and unknown ids', async () => {
    const id = await send(Buffer.from('x'), 'a.txt');
    await as(bob, 'POST', `/rooms/${room}/leave`);
    expect((await download(bob, id)).statusCode).toBe(404);
    const carol = await registerUser(ctx.app, 'carol');
    expect((await download(carol, id)).statusCode).toBe(404);
    expect((await download(alice, '11111111-1111-4111-8111-111111111111')).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'GET', url: `/files/${id}` })).statusCode).toBe(401);
  });
});
