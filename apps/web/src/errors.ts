import { ApiError } from '@chat/shared';

export const NETWORK_MESSAGE = 'Can’t reach the server. Check your connection and try again.';
export const SERVER_MESSAGE = 'Something went wrong on the server. Please try again.';

/** Human-readable text: field-level validation issues when there are any. */
function describe(body: ApiError): string {
  if (body.issues?.length) {
    return body.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ');
  }
  return body.message ?? body.error;
}

export class ApiRequestError extends Error {
  constructor(
    /** 0 when the request never got an answer. */
    readonly status: number,
    readonly body: ApiError,
  ) {
    super(describe(body));
  }
}

/**
 * The error body for a failed response, whatever came back: our JSON error,
 * a proxy's HTML page, or nothing. 5xx never shows a raw code.
 */
export function toApiError(status: number, data: unknown): ApiError {
  const parsed = ApiError.safeParse(data);
  if (status >= 500) {
    return {
      error: parsed.success ? parsed.data.error : `http_${status}`,
      message: SERVER_MESSAGE,
    };
  }
  if (parsed.success) return parsed.data;
  return { error: `http_${status}`, message: `Request failed (${status})` };
}

export const networkError = () =>
  new ApiRequestError(0, { error: 'network', message: NETWORK_MESSAGE });

/** This browser's session is gone (revoked, expired, password reset elsewhere). */
export function isSessionLost(err: unknown): boolean {
  return (
    err instanceof ApiRequestError && err.status === 401 && err.body.error === 'unauthenticated'
  );
}

/** Text for a toast or an inline error line. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  // fetch() rejects with a TypeError when the network is down.
  if (err instanceof TypeError) return NETWORK_MESSAGE;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong.';
}
