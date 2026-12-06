import {
  ApiError,
  AuthResponse,
  ChatListResponse,
  ChatMembersResponse,
  ChatResponse,
  FriendsResponse,
  MarkReadResponse,
  SendFriendRequestResponse,
  InvitationsResponse,
  RoomCatalogResponse,
  RoomBansResponse,
  RoomInvitesResponse,
  type CreateRoomRequest,
  type UpdateRoomRequest,
  HistoryResponse,
  SendMessageResponse,
  type LoginRequest,
  type RegisterRequest,
} from '@chat/shared';

/** Human-readable error: field-level validation issues when there are any. */
function describe(body: ApiError): string {
  if (body.issues?.length) {
    return body.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ');
  }
  return body.message ?? body.error;
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
  ) {
    super(describe(body));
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
  createRoom: (body: CreateRoomRequest) =>
    request('POST', '/rooms', (d) => ChatResponse.parse(d).chat, body),
  catalog: (q: string) =>
    request(
      'GET',
      `/rooms/public${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      (d) => RoomCatalogResponse.parse(d).rooms,
    ),
  join: (chatId: string) =>
    request('POST', `/rooms/${chatId}/join`, (d) => ChatResponse.parse(d).chat),
  leave: (chatId: string) => request('POST', `/rooms/${chatId}/leave`, () => undefined),
  invite: (chatId: string, username: string) =>
    request('POST', `/rooms/${chatId}/invites`, () => undefined, { username }),
  invitations: () => request('GET', '/invites', (d) => InvitationsResponse.parse(d).invitations),
  declineInvite: (chatId: string) => request('DELETE', `/invites/${chatId}`, () => undefined),
  updateRoom: (chatId: string, body: UpdateRoomRequest) =>
    request('PATCH', `/rooms/${chatId}`, (d) => ChatResponse.parse(d).chat, body),
  makeAdmin: (chatId: string, userId: string) =>
    request('POST', `/rooms/${chatId}/admins/${userId}`, () => undefined),
  removeAdmin: (chatId: string, userId: string) =>
    request('DELETE', `/rooms/${chatId}/admins/${userId}`, () => undefined),
  roomInvites: (chatId: string) =>
    request('GET', `/rooms/${chatId}/invites`, (d) => RoomInvitesResponse.parse(d).invites),
  revokeInvite: (chatId: string, userId: string) =>
    request('DELETE', `/rooms/${chatId}/invites/${userId}`, () => undefined),
  ban: (chatId: string, userId: string) =>
    request('POST', `/rooms/${chatId}/bans/${userId}`, () => undefined),
  unban: (chatId: string, userId: string) =>
    request('DELETE', `/rooms/${chatId}/bans/${userId}`, () => undefined),
  roomBans: (chatId: string) =>
    request('GET', `/rooms/${chatId}/bans`, (d) => RoomBansResponse.parse(d).bans),
  friends: () => request('GET', '/friends', (d) => FriendsResponse.parse(d)),
  sendFriendRequest: (username: string, text: string) =>
    request('POST', '/friend-requests', (d) => SendFriendRequestResponse.parse(d).result, {
      username,
      text,
    }),
  acceptFriendRequest: (id: string) =>
    request('POST', `/friend-requests/${id}/accept`, () => undefined),
  declineFriendRequest: (id: string) =>
    request('POST', `/friend-requests/${id}/decline`, () => undefined),
  cancelFriendRequest: (id: string) => request('DELETE', `/friend-requests/${id}`, () => undefined),
  removeFriend: (userId: string) => request('DELETE', `/friends/${userId}`, () => undefined),
  block: (userId: string) => request('POST', `/bans/${userId}`, () => undefined),
  unblock: (userId: string) => request('DELETE', `/bans/${userId}`, () => undefined),
  openDm: (userId: string) => request('POST', `/dms/${userId}`, (d) => ChatResponse.parse(d).chat),
  markRead: (chatId: string, messageId: number) =>
    request('POST', `/chats/${chatId}/read`, (d) => MarkReadResponse.parse(d), { messageId }),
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
