import { describe, expect, it } from 'vitest';
import { firstUnreadId, isAtBottom, onArrival, pillLabel } from './scroll';

const ME = 'me';
const msg = (id: number, author: string | null = 'other') => ({
  id,
  author: author ? { id: author } : null,
});

describe('isAtBottom', () => {
  it('allows a little slack', () => {
    expect(isAtBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 })).toBe(true);
    expect(isAtBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 570 })).toBe(true);
    expect(isAtBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 500 })).toBe(false);
  });
});

describe('onArrival (R12)', () => {
  it('follows new messages when at the bottom', () => {
    expect(onArrival([msg(1), msg(2)], 1, true, ME)).toEqual({ kind: 'follow' });
  });

  it('never moves a scrolled-up view: counts messages from others on the pill', () => {
    expect(onArrival([msg(1), msg(2), msg(3)], 1, false, ME)).toEqual({ kind: 'pill', count: 2 });
  });

  it('follows my own message even when scrolled up', () => {
    expect(onArrival([msg(1), msg(2), msg(3, ME)], 1, false, ME)).toEqual({ kind: 'follow' });
  });

  it('ignores edits, deletes of the newest message and older pages: nothing newer', () => {
    expect(onArrival([msg(1), msg(2)], 3, false, ME)).toEqual({ kind: 'none' });
    expect(onArrival([msg(1), msg(2)], 2, false, ME)).toEqual({ kind: 'none' });
    expect(onArrival([], 2, false, ME)).toEqual({ kind: 'none' });
  });

  it('counts "deleted user" messages as from others', () => {
    expect(onArrival([msg(1), msg(2, null)], 1, false, ME)).toEqual({ kind: 'pill', count: 1 });
  });
});

describe('firstUnreadId', () => {
  const list = [msg(5), msg(6, ME), msg(7), msg(8)];

  it('is the first message from someone else after my marker', () => {
    expect(firstUnreadId(list, 5, ME, false)).toBe(7);
  });

  it('is undefined when nothing was unread', () => {
    expect(firstUnreadId(list, null, ME, false)).toBeUndefined();
    expect(firstUnreadId(list, 8, ME, false)).toBeUndefined();
  });

  it('waits until the message before it is loaded', () => {
    // Marker at 3, oldest loaded 5, more pages above: the boundary is further up.
    expect(firstUnreadId(list, 3, ME, true)).toBeUndefined();
    // No more pages: everything loaded is after the marker.
    expect(firstUnreadId(list, 3, ME, false)).toBe(5);
  });
});

describe('pillLabel', () => {
  it('says how many', () => {
    expect(pillLabel(1)).toBe('1 new message ↓');
    expect(pillLabel(3)).toBe('3 new messages ↓');
    expect(pillLabel(250)).toBe('99+ new messages ↓');
  });
});
