import { PRESENCE_AFK_AFTER_MS, type PresenceStatus } from '@chat/shared';
import type { Connection, ConnectionRegistry } from './registry.js';

/** How often idle tabs are checked; keeps AFK changes well under 2 s (§3). */
export const PRESENCE_SWEEP_MS = 1_000;

/**
 * Rule R3: online if any tab was active within the AFK window, AFK if every
 * tab is idle longer than that, offline when there are no tabs.
 */
export function computeStatus(
  conns: Iterable<Pick<Connection, 'lastActivityAt'>>,
  now: number,
  afkAfterMs = PRESENCE_AFK_AFTER_MS,
): PresenceStatus {
  let any = false;
  for (const conn of conns) {
    if (now - conn.lastActivityAt <= afkAfterMs) return 'online';
    any = true;
  }
  return any ? 'afk' : 'offline';
}

export type PresencePublisher = (userId: string, status: PresenceStatus) => void;

/**
 * Remembers the last status sent for every user who isn't offline, and
 * publishes only changes. Recomputed right away on connect, disconnect and
 * activity, and by a periodic sweep for tabs that go idle.
 */
export class PresenceTracker {
  private readonly last = new Map<string, Exclude<PresenceStatus, 'offline'>>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly registry: ConnectionRegistry,
    private readonly publish: PresencePublisher,
    private readonly now: () => number = Date.now,
  ) {
    registry.onUserChange((userId) => this.recompute(userId));
  }

  statusOf(userId: string): PresenceStatus {
    return this.last.get(userId) ?? 'offline';
  }

  recompute(userId: string): void {
    const status = computeStatus(this.registry.connectionsOfUser(userId), this.now());
    if (status === this.statusOf(userId)) return;
    if (status === 'offline') this.last.delete(userId);
    else this.last.set(userId, status);
    this.publish(userId, status);
  }

  /** Every connected user is in `last`, so this covers them all. */
  sweep(): void {
    for (const userId of [...this.last.keys()]) this.recompute(userId);
  }

  start(intervalMs = PRESENCE_SWEEP_MS): void {
    this.stop();
    this.timer = setInterval(() => this.sweep(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
