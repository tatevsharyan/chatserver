/** Postgres unique_violation, possibly wrapped by the driver/ORM. Returns the constraint name. */
export function uniqueViolation(err: unknown): string | null {
  const e = err as { code?: string; constraint?: string; cause?: unknown };
  if (e?.code === '23505') return e.constraint ?? '';
  return e?.cause ? uniqueViolation(e.cause) : null;
}
