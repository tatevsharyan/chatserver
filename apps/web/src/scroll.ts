/**
 * Scroll decisions for the message list (R12, DESIGN.md §7), kept pure so
 * they can be tested without a browser.
 */

/** "At the bottom" if within this many px of it. */
export const BOTTOM_SLACK_PX = 40;

export interface ScrollBox {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

export const isAtBottom = (el: ScrollBox, slack = BOTTOM_SLACK_PX) =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= slack;

interface Msg {
  id: number;
  author: { id: string } | null;
}

export type Arrival =
  /** Nothing newer than what we'd seen (an edit, a delete, an older page). */
  | { kind: 'none' }
  /** Newer messages: follow them, or count them on the pill. */
  | { kind: 'follow' }
  | { kind: 'pill'; count: number };

/**
 * What to do when the newest loaded message changes. Follow when the user is
 * at the bottom or sent the newest one; otherwise never move the view, just
 * count what arrived from others (R12).
 */
export function onArrival(
  list: readonly Msg[],
  seenNewestId: number,
  atBottom: boolean,
  myUserId: string,
): Arrival {
  const last = list.at(-1);
  if (!last || last.id <= seenNewestId) return { kind: 'none' };
  if (atBottom || last.author?.id === myUserId) return { kind: 'follow' };
  const count = list.filter((m) => m.id > seenNewestId && m.author?.id !== myUserId).length;
  return count > 0 ? { kind: 'pill', count } : { kind: 'none' };
}

/**
 * Where the "New" divider goes: before the first message from someone else
 * after my read marker, but only once the message before it is loaded, so it
 * never sits at the top of a page with more unread above it.
 */
export function firstUnreadId(
  list: readonly Msg[],
  readUpTo: number | null,
  myUserId: string,
  hasOlder: boolean,
): number | undefined {
  if (readUpTo === null || list.length === 0) return undefined;
  if (hasOlder && list[0]!.id > readUpTo) return undefined; // the boundary is further up
  return list.find((m) => m.id > readUpTo && m.author?.id !== myUserId)?.id;
}

export const pillLabel = (count: number) =>
  `${count > 99 ? '99+' : count} new message${count === 1 ? '' : 's'} ↓`;
