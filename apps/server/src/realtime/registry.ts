import type { ServerEvent } from '@chat/shared';
import type { WebSocket } from '@fastify/websocket';

/** One open WebSocket (one browser tab). */
export interface Connection {
  socket: WebSocket;
  userId: string;
  sessionId: string;
  connectedAt: number;
  /** Last `activity` event or connect time (presence, R3). */
  lastActivityAt: number;
  /** Cleared before each heartbeat ping, set again by the pong. */
  alive: boolean;
}

function addTo(map: Map<string, Set<Connection>>, key: string, conn: Connection): void {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(conn);
}

function removeFrom(map: Map<string, Set<Connection>>, key: string, conn: Connection): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(conn);
  if (set.size === 0) map.delete(key);
}

/**
 * In-memory index of open sockets (DESIGN.md §3, §6). Postgres stays the
 * source of truth; this only knows who is connected to this process.
 */
export class ConnectionRegistry {
  private readonly byUser = new Map<string, Set<Connection>>();
  private readonly bySession = new Map<string, Set<Connection>>();
  private readonly listeners: ((userId: string) => void)[] = [];

  /** Called after a user gains or loses a socket (presence hooks in here). */
  onUserChange(listener: (userId: string) => void): void {
    this.listeners.push(listener);
  }

  private changed(userId: string): void {
    for (const listener of this.listeners) listener(userId);
  }

  add(conn: Connection): void {
    addTo(this.byUser, conn.userId, conn);
    addTo(this.bySession, conn.sessionId, conn);
    this.changed(conn.userId);
  }

  /** Safe to call twice (e.g. closeSession, then the socket's close event). */
  remove(conn: Connection): void {
    if (!this.byUser.get(conn.userId)?.has(conn)) return;
    removeFrom(this.byUser, conn.userId, conn);
    removeFrom(this.bySession, conn.sessionId, conn);
    this.changed(conn.userId);
  }

  /** Every open connection. */
  *all(): IterableIterator<Connection> {
    for (const set of this.byUser.values()) yield* set;
  }

  connectionsOfUser(userId: string): ReadonlySet<Connection> {
    return this.byUser.get(userId) ?? new Set();
  }

  connectionsOfSession(sessionId: string): ReadonlySet<Connection> {
    return this.bySession.get(sessionId) ?? new Set();
  }

  isConnected(userId: string): boolean {
    return this.byUser.has(userId);
  }

  get size(): number {
    let n = 0;
    for (const set of this.byUser.values()) n += set.size;
    return n;
  }

  send(conn: Connection, event: ServerEvent): void {
    if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(JSON.stringify(event));
  }

  /** Sends to every tab of a user. */
  sendToUser(userId: string, event: ServerEvent): void {
    for (const conn of this.connectionsOfUser(userId)) this.send(conn, event);
  }

  /** Sends to every open socket of every user. */
  broadcast(event: ServerEvent): void {
    const data = JSON.stringify(event);
    for (const set of this.byUser.values()) {
      for (const conn of set) {
        if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(data);
      }
    }
  }

  /** Closes every socket of a session (sign-out, revoke: R2). */
  closeSession(sessionId: string, code: number, reason: string): void {
    // Copy first: 'close' handlers remove entries while we iterate.
    for (const conn of [...this.connectionsOfSession(sessionId)]) {
      this.remove(conn);
      conn.socket.close(code, reason);
    }
  }
}
