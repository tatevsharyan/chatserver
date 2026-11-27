import { WS_PATH, WsCloseCode, type ServerEvent } from '@chat/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, resetDb, type TestContext } from './helpers.js';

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

type TestSocket = Awaited<ReturnType<TestContext['app']['injectWS']>>;
const open: TestSocket[] = [];
afterEach(async () => {
  for (const ws of open.splice(0)) ws.terminate();
  await vi.waitFor(() => expect(ctx.app.realtime.size).toBe(0));
});

const HOST = 'chat.test';
const USER = { email: 'alice@example.com', username: 'alice', password: 'correct-horse' };

async function register(): Promise<string> {
  const res = await ctx.app.inject({ method: 'POST', url: '/auth/register', payload: USER });
  expect(res.statusCode).toBe(201);
  return res.cookies.find((c) => c.name === 'sid')!.value;
}

async function login(sid?: string): Promise<string> {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { email: USER.email, password: USER.password },
    ...(sid ? { cookies: { sid } } : {}),
  });
  expect(res.statusCode).toBe(200);
  return res.cookies.find((c) => c.name === 'sid')!.value;
}

/** Opens a socket and buffers its events from the very first one. */
async function connect(opts: { sid?: string; origin?: string } = {}) {
  const buffered: ServerEvent[] = [];
  const waiting: ((e: ServerEvent) => void)[] = [];
  let onClose!: (c: { code: number; reason: string }) => void;
  const closed = new Promise<{ code: number; reason: string }>((r) => (onClose = r));

  const headers: Record<string, string> = { host: HOST };
  if (opts.sid) headers.cookie = `sid=${opts.sid}`;
  if (opts.origin) headers.origin = opts.origin;

  const ws = await ctx.app.injectWS(
    WS_PATH,
    { headers },
    {
      onInit(socket) {
        socket.on('message', (data) => {
          const event = JSON.parse(data.toString()) as ServerEvent;
          const waiter = waiting.shift();
          if (waiter) waiter(event);
          else buffered.push(event);
        });
        socket.on('close', (code, reason) => onClose({ code, reason: reason.toString() }));
      },
    },
  );
  open.push(ws);

  const next = () =>
    buffered.length
      ? Promise.resolve(buffered.shift()!)
      : new Promise<ServerEvent>((r) => waiting.push(r));
  const sendJson = (value: unknown) => ws.send(JSON.stringify(value));
  return { ws, next, closed, sendJson };
}

/** Connects and consumes the hello event. */
async function connectReady(sid: string) {
  const client = await connect({ sid });
  expect((await client.next()).type).toBe('hello');
  return client;
}

describe('WebSocket handshake', () => {
  it('rejects a request without a session cookie', async () => {
    await expect(connect()).rejects.toThrow(/401/);
  });

  it('rejects an unknown session cookie', async () => {
    await expect(connect({ sid: 'not-a-real-token' })).rejects.toThrow(/401/);
  });

  it('rejects a browser on another origin, even with a valid cookie', async () => {
    const sid = await register();
    await expect(connect({ sid, origin: 'http://evil.example' })).rejects.toThrow(/403/);
    await expect(connect({ sid, origin: `http://${HOST}:5173` })).rejects.toThrow(/403/);
    expect(ctx.app.realtime.size).toBe(0);
  });

  it('accepts a same-host origin', async () => {
    const sid = await register();
    const client = await connect({ sid, origin: `https://${HOST}` });
    expect((await client.next()).type).toBe('hello');
  });

  it('sends hello with the signed-in user and registers the socket', async () => {
    const sid = await register();
    const client = await connect({ sid });
    const hello = await client.next();
    expect(hello).toMatchObject({ type: 'hello', user: { username: 'alice' } });

    const userId = hello.type === 'hello' ? hello.user.id : '';
    expect(ctx.app.realtime.isConnected(userId)).toBe(true);
    expect(ctx.app.realtime.connectionsOfUser(userId).size).toBe(1);
  });
});

describe('registry', () => {
  it('tracks several tabs and forgets closed ones', async () => {
    const sid = await register();
    const tab1 = await connectReady(sid);
    await connectReady(sid);
    expect(ctx.app.realtime.size).toBe(2);

    // terminate(): injectWS's in-memory socket doesn't complete a graceful
    // close handshake. scripts/smoke-ws.mjs covers a real close over TCP.
    tab1.ws.terminate();
    await vi.waitFor(() => expect(ctx.app.realtime.size).toBe(1));
  });
});

describe('client events', () => {
  it('records activity on the connection', async () => {
    const sid = await register();
    const client = await connect({ sid });
    const hello = await client.next();
    const userId = hello.type === 'hello' ? hello.user.id : '';
    const [conn] = ctx.app.realtime.connectionsOfUser(userId);
    conn!.lastActivityAt = 0;

    client.sendJson({ type: 'activity' });
    await vi.waitFor(() => expect(conn!.lastActivityAt).toBeGreaterThan(0));
  });

  it('answers bad input with an error event and keeps the socket open', async () => {
    const sid = await register();
    const client = await connectReady(sid);

    client.ws.send('{not json');
    expect(await client.next()).toMatchObject({ type: 'error', error: 'invalid_json' });

    client.sendJson({ type: 'launch-rockets' });
    expect(await client.next()).toMatchObject({ type: 'error', error: 'invalid_event' });

    client.sendJson({ type: 'typing', chatId: 'not-a-uuid' });
    expect(await client.next()).toMatchObject({ type: 'error', error: 'invalid_event' });

    client.ws.send(Buffer.from([1, 2, 3]), { binary: true });
    expect(await client.next()).toMatchObject({ type: 'error', error: 'binary_not_supported' });

    expect(client.ws.readyState).toBe(client.ws.OPEN);
  });
});

describe('ending a session closes only its sockets (R2)', () => {
  it('logout closes every tab of that session, not other sessions', async () => {
    const sidA = await register();
    const sidB = await login();
    const a1 = await connectReady(sidA);
    const a2 = await connectReady(sidA);
    const b1 = await connectReady(sidB);

    const res = await ctx.app.inject({
      method: 'POST',
      url: '/auth/logout',
      cookies: { sid: sidA },
    });
    expect(res.statusCode).toBe(204);

    expect(await a1.closed).toEqual({ code: WsCloseCode.SessionEnded, reason: 'session_ended' });
    expect(await a2.closed).toEqual({ code: WsCloseCode.SessionEnded, reason: 'session_ended' });
    expect(b1.ws.readyState).toBe(b1.ws.OPEN);
    expect(ctx.app.realtime.size).toBe(1);

    // The ended session can't reconnect.
    await expect(connect({ sid: sidA })).rejects.toThrow(/401/);
  });

  it('signing in again over a session closes the old session’s sockets', async () => {
    const oldSid = await register();
    const tab = await connectReady(oldSid);

    const newSid = await login(oldSid);
    expect((await tab.closed).code).toBe(WsCloseCode.SessionEnded);
    await connectReady(newSid);
  });
});
