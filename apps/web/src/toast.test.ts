import { describe, expect, it } from 'vitest';
import { MAX_TOASTS, dropToast, pushToast, type Toast } from './toast';

const t = (id: number, text = `toast ${id}`): Toast => ({ id, kind: 'error', text });

describe('toast queue', () => {
  it('adds newest last', () => {
    expect(pushToast([t(1)], t(2)).map((x) => x.id)).toEqual([1, 2]);
  });

  it('shows the same text once: a repeat replaces the old one', () => {
    const list = pushToast([t(1, 'offline'), t(2)], t(3, 'offline'));
    expect(list.map((x) => x.id)).toEqual([2, 3]);
  });

  it(`keeps only the newest ${MAX_TOASTS}`, () => {
    let list: Toast[] = [];
    for (let i = 1; i <= MAX_TOASTS + 2; i++) list = pushToast(list, t(i));
    expect(list.map((x) => x.id)).toEqual([3, 4, 5, 6]);
  });

  it('dismisses by id', () => {
    expect(dropToast([t(1), t(2)], 1).map((x) => x.id)).toEqual([2]);
  });
});
