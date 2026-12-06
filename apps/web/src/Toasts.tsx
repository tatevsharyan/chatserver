import { useSyncExternalStore } from 'react';
import { dismissToast, toastStore } from './toast';

/** The toast stack: bottom right, full width on phones. Errors are announced assertively. */
export function Toasts() {
  const list = useSyncExternalStore(toastStore.subscribe, toastStore.get);
  return (
    <div className="toasts">
      {list.map((t) => (
        <div
          key={t.id}
          className={`toast ${t.kind}`}
          role={t.kind === 'error' ? 'alert' : 'status'}
        >
          <span>{t.text}</span>
          <button className="link" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
