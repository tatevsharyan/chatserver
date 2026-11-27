import { ClientEvent, WS_PATH } from '@chat/shared';
import fastifyWebsocket from '@fastify/websocket';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authOf, requireAuth } from '../auth/hooks.js';
import { toPublicUser } from '../auth/users.js';
import type { Config } from '../config.js';
import { HttpError } from '../http/errors.js';
import type { Connection, ConnectionRegistry } from './registry.js';

/** Client events are tiny; anything bigger is a bug or abuse. */
const MAX_PAYLOAD_BYTES = 16 * 1024;

/**
 * Blocks cross-site WebSocket hijacking. Browsers always send Origin on a WS
 * handshake. SameSite=Lax doesn't help here: other ports on the same host
 * count as the same site. Clients without Origin (curl, Node) are not browsers
 * and can't ride a victim's cookie.
 */
function originAllowed(request: FastifyRequest, allowed: readonly string[]): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host || allowed.includes(origin);
  } catch {
    return false;
  }
}

function handleMessage(
  registry: ConnectionRegistry,
  conn: Connection,
  data: Buffer | ArrayBuffer | Buffer[],
  isBinary: boolean,
): void {
  if (isBinary) {
    registry.send(conn, { type: 'error', error: 'binary_not_supported' });
    return;
  }
  let json: unknown;
  try {
    json = JSON.parse(data.toString());
  } catch {
    registry.send(conn, { type: 'error', error: 'invalid_json' });
    return;
  }
  const parsed = ClientEvent.safeParse(json);
  if (!parsed.success) {
    registry.send(conn, {
      type: 'error',
      error: 'invalid_event',
      message: parsed.error.issues[0]?.message,
    });
    return;
  }

  const event = parsed.data;
  switch (event.type) {
    case 'activity':
      conn.lastActivityAt = Date.now();
      break;
    case 'typing':
      // Accepted; fan-out comes with rooms (step 6+).
      break;
  }
}

export async function registerRealtime(
  app: FastifyInstance,
  registry: ConnectionRegistry,
  config: Config,
): Promise<void> {
  await app.register(fastifyWebsocket, { options: { maxPayload: MAX_PAYLOAD_BYTES } });

  app.get(
    WS_PATH,
    {
      websocket: true,
      // Runs before the upgrade, so failures are plain HTTP 403/401 responses.
      preValidation: [
        async (request) => {
          if (!originAllowed(request, config.WS_ALLOWED_ORIGINS)) {
            throw new HttpError(403, 'forbidden_origin', 'Origin not allowed');
          }
        },
        requireAuth,
      ],
    },
    (socket, request) => {
      const { user, session } = authOf(request);
      const now = Date.now();
      const conn: Connection = {
        socket,
        userId: user.id,
        sessionId: session.id,
        connectedAt: now,
        lastActivityAt: now,
      };
      registry.add(conn);

      // Attach listeners synchronously so no early message is lost.
      socket.on('message', (data, isBinary) => handleMessage(registry, conn, data, isBinary));
      socket.on('close', () => registry.remove(conn));
      socket.on('error', (err) => request.log.warn({ err }, 'websocket error'));

      registry.send(conn, { type: 'hello', user: toPublicUser(user) });
    },
  );
}
