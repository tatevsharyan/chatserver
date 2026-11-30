import {
  ACTIVITY_THROTTLE_MS,
  type ChatMember,
  type FriendsResponse,
  type PresenceStatus,
} from '@chat/shared';
import type { QueryClient } from '@tanstack/react-query';

export const membersKey = (chatId: string) => ['members', chatId] as const;

/** Applies a `presence` event to every loaded member list and the friends list. */
export function applyPresence(qc: QueryClient, userId: string, status: PresenceStatus): void {
  qc.setQueryData<FriendsResponse>(
    ['friends'],
    (data) =>
      data && {
        ...data,
        friends: data.friends.map((f) => (f.user.id === userId ? { ...f, status } : f)),
      },
  );
  for (const [key, members] of qc.getQueriesData<ChatMember[]>({ queryKey: ['members'] })) {
    if (!members) continue;
    if (members.some((m) => m.user.id === userId)) {
      qc.setQueryData<ChatMember[]>(key, (list) =>
        list?.map((m) => (m.user.id === userId ? { ...m, status } : m)),
      );
    } else {
      // Someone we haven't listed yet (e.g. just registered): reload the list.
      void qc.invalidateQueries({ queryKey: key, exact: true });
    }
  }
}

const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus'];

/**
 * Calls `report` on user input in this tab, at most once per
 * ACTIVITY_THROTTLE_MS. `report` returns false if it couldn't send (socket
 * not open), so the next input tries again. Returns a cleanup function.
 */
export function trackActivity(report: () => boolean): () => void {
  let lastSent = 0;
  const onActivity = () => {
    const now = Date.now();
    if (now - lastSent < ACTIVITY_THROTTLE_MS) return;
    if (report()) lastSent = now;
  };
  const onVisibility = () => {
    if (document.visibilityState === 'visible') onActivity();
  };
  for (const type of ACTIVITY_EVENTS) {
    window.addEventListener(type, onActivity, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, onActivity, true);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

const ORDER: Record<PresenceStatus, number> = { online: 0, afk: 1, offline: 2 };

/** Online first, then AFK, then offline; by name within each group. */
export function sortMembers(members: readonly ChatMember[]): ChatMember[] {
  return [...members].sort(
    (a, b) =>
      ORDER[a.status] - ORDER[b.status] ||
      a.user.username.localeCompare(b.user.username, undefined, { sensitivity: 'base' }),
  );
}
