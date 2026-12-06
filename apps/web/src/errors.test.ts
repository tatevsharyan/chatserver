import { describe, expect, it } from 'vitest';
import {
  ApiRequestError,
  NETWORK_MESSAGE,
  SERVER_MESSAGE,
  errorMessage,
  isSessionLost,
  networkError,
  toApiError,
} from './errors';

describe('error messages', () => {
  it("uses the server's message, or its field issues", () => {
    expect(
      errorMessage(new ApiRequestError(403, toApiError(403, { error: 'x', message: 'No' }))),
    ).toBe('No');
    const issues = toApiError(400, {
      error: 'validation_error',
      issues: [{ path: 'name', message: 'Too short' }],
    });
    expect(errorMessage(new ApiRequestError(400, issues))).toBe('name: Too short');
  });

  it('never shows a raw server error', () => {
    expect(toApiError(500, { error: 'internal_error' }).message).toBe(SERVER_MESSAGE);
    expect(toApiError(502, undefined)).toEqual({ error: 'http_502', message: SERVER_MESSAGE });
  });

  it('copes with a non-JSON 4xx', () => {
    expect(toApiError(413, undefined).message).toBe('Request failed (413)');
  });

  it('says the server is unreachable when the network fails', () => {
    expect(errorMessage(networkError())).toBe(NETWORK_MESSAGE);
    expect(errorMessage(new TypeError('Failed to fetch'))).toBe(NETWORK_MESSAGE);
  });

  it('knows a lost session from a wrong password', () => {
    expect(isSessionLost(new ApiRequestError(401, { error: 'unauthenticated' }))).toBe(true);
    expect(isSessionLost(new ApiRequestError(401, { error: 'invalid_credentials' }))).toBe(false);
    expect(isSessionLost(new ApiRequestError(403, { error: 'wrong_password' }))).toBe(false);
  });
});
