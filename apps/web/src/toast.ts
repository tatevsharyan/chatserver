/**
 * Toasts: short messages at the corner of the screen. A tiny store outside
 * React, so any code (query cache handlers, realtime events) can raise one.
 */

export type ToastKind = 'error' | 'info';

export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

/** How long a toast stays, unless dismissed. */
export const TOAST_MS: Record<ToastKind, number> = { error: 8000, info: 5000 };
/** Older ones make way beyond this. */
export const MAX_TOASTS = 4;

/**
 * Adds a toast. The same text again replaces the old one (a burst of
 * identical failures shows once), and only the newest MAX_TOASTS stay.
 */
export function pushToast(list: readonly Toast[], toast: Toast): Toast[] {
  const rest = list.filter((t) => t.text !== toast.text);
  return [...rest, toast].slice(-MAX_TOASTS);
}

export function dropToast(list: readonly Toast[], id: number): Toast[] {
  return list.filter((t) => t.id !== id);
}

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function set(next: Toast[]) {
  toasts = next;
  for (const id of [...timers.keys()]) {
    if (!next.some((t) => t.id === id)) {
      clearTimeout(timers.get(id));
      timers.delete(id);
    }
  }
  for (const l of listeners) l();
}

export function dismissToast(id: number): void {
  set(dropToast(toasts, id));
}

function show(kind: ToastKind, text: string): void {
  const id = nextId++;
  set(pushToast(toasts, { id, kind, text }));
  timers.set(
    id,
    setTimeout(() => dismissToast(id), TOAST_MS[kind]),
  );
}

export const toast = {
  error: (text: string) => show('error', text),
  info: (text: string) => show('info', text),
};

/** For useSyncExternalStore. */
export const toastStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => toasts,
};
