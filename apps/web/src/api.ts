import {
  ApiError,
  AuthResponse,
  ChatListResponse,
  ChatMembersResponse,
  HistoryResponse,
  SendMessageResponse,
  type LoginRequest,
  type RegisterRequest,
} from '@chat/shared';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
  ) {
    super(body.message ?? body.error);
  }
}

async function request<T>(
  method: string,
  url: string,
  parse: (data: unknown) => T,
  body?: unknown,
): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data: unknown = res.status === 204 ? undefined : await res.json();
  if (!res.ok) throw new ApiRequestError(res.status, ApiError.parse(data));
  return parse(data);
}

export const api = {
  /** Resolves to null when not signed in. */
  me: () =>
    request('GET', '/me', (d) => AuthResponse.parse(d).user).catch((e: unknown) => {
      if (e instanceof ApiRequestError && e.status === 401) return null;
      throw e;
    }),
  register: (body: RegisterRequest) =>
    request('POST', '/auth/register', (d) => AuthResponse.parse(d).user, body),
  login: (body: LoginRequest) =>
    request('POST', '/auth/login', (d) => AuthResponse.parse(d).user, body),
  logout: () => request('POST', '/auth/logout', () => undefined),

  chats: () => request('GET', '/chats', (d) => ChatListResponse.parse(d).chats),
  members: (chatId: string) =>
    request('GET', `/chats/${chatId}/members`, (d) => ChatMembersResponse.parse(d).members),
  /** Newest first; pass the oldest id you have as `before` for the previous page. */
  history: (chatId: string, before?: number) =>
    request('GET', `/chats/${chatId}/messages${before ? `?before=${before}` : ''}`, (d) =>
      HistoryResponse.parse(d),
    ),
  send: (chatId: string, body: string) =>
    request('POST', `/chats/${chatId}/messages`, (d) => SendMessageResponse.parse(d).message, {
      body,
    }),
};
