import { WS_PATH, type ServerEvent } from '@chat/shared';
import type { FastifyInstance } from 'fastify';
import { expect, vi } from 'vitest';

export const WS_TEST_HOST = 'chat.test';

type TestSocket = Awaited<ReturnType<FastifyInstance['injectWS']>>;
const openSockets: TestSocket[] = [];

/** For afterEach: drop every socket and wait until the server has forgotten them. */
export async function closeAllSockets(app: FastifyInstance): Promise<void> {
  // terminate(): injectWS's in-memory socket never completes a graceful close.
  for (const ws of openSockets.splice(0)) ws.terminate();
  await vi.waitFor(() => expect(app.realtime.size).toBe(0));
}

export interface SocketOptions {
  sid?: string;
  origin?: string;
  /** Keep `presence` events. Off by default so other tests see only their own events. */
  presence?: boolean;
}

/** Opens a socket through injectWS and buffers its events from the very first one. */
export async function openSocket(app: FastifyInstance, opts: SocketOptions = {}) {
  const buffered: ServerEvent[] = [];
  const waiting: ((e: ServerEvent) => void)[] = [];
  let onClose!: (c: { code: number; reason: string }) => void;
  const closed = new Promise<{ code: number; reason: string }>((r) => (onClose = r));

  const headers: Record<string, string> = { host: WS_TEST_HOST };
  if (opts.sid) headers.cookie = `sid=${opts.sid}`;
  if (opts.origin) headers.origin = opts.origin;

  const ws = await app.injectWS(
    WS_PATH,
    { headers },
    {
      onInit(socket) {
        socket.on('message', (data) => {
          const event = JSON.parse(data.toString()) as ServerEvent;
          if (event.type === 'presence' && !opts.presence) return;
          const waiter = waiting.shift();
          if (waiter) waiter(event);
          else buffered.push(event);
        });
        socket.on('close', (code, reason) => onClose({ code, reason: reason.toString() }));
        // injectWS builds its client without ws's client setup, so autoPong is
        // off. Browsers always answer pings; do the same here.
        socket.on('ping', (payload) => socket.pong(payload));
      },
    },
  );
  openSockets.push(ws);

  const next = () =>
    buffered.length
      ? Promise.resolve(buffered.shift()!)
      : new Promise<ServerEvent>((r) => waiting.push(r));

  /** Fails if any event arrives within `ms`. */
  const expectSilence = async (ms = 100) => {
    await new Promise((r) => setTimeout(r, ms));
    expect(buffered).toEqual([]);
  };

  const sendJson = (value: unknown) => ws.send(JSON.stringify(value));
  return { ws, next, closed, sendJson, expectSilence };
}

/** Opens a socket and consumes its hello event. */
export async function openReadySocket(
  app: FastifyInstance,
  sid: string,
  opts: Omit<SocketOptions, 'sid'> = {},
) {
  const client = await openSocket(app, { ...opts, sid });
  expect((await client.next()).type).toBe('hello');
  return client;
}
