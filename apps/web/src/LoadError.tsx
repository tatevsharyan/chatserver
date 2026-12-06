/** A first load that failed, with a way to try again (background failures are toasts). */
export function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p className="error load-error" role="alert">
      Could not load {what}.{' '}
      <button className="link" onClick={onRetry}>
        Retry
      </button>
    </p>
  );
}
