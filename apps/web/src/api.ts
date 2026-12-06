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
  SessionsResponse,
  RevokeOthersResponse,
  type ChangePasswordRequest,
  type LoginRequest,
  type Message,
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
  /** R10: needs the current password. Ends every session. */
  deleteAccount: (password: string) => request('DELETE', '/me', () => undefined, { password }),
  /** Keeps this session, signs out the others. */
  changePassword: (body: ChangePasswordRequest) =>
    request('POST', '/auth/password/change', () => undefined, body),
  /** Always succeeds (204), whether or not the email has an account. */
  forgotPassword: (email: string) =>
    request('POST', '/auth/password/forgot', () => undefined, { email }),
  /** Signs out every session of the account. */
  resetPassword: (token: string, newPassword: string) =>
    request('POST', '/auth/password/reset', () => undefined, { token, newPassword }),
  sessions: () => request('GET', '/sessions', (d) => SessionsResponse.parse(d).sessions),
  revokeSession: (id: string) => request('DELETE', `/sessions/${id}`, () => undefined),
  revokeOtherSessions: () =>
    request('POST', '/sessions/revoke-others', (d) => RevokeOthersResponse.parse(d).revoked),
  /** Owner only (R9). */
  deleteRoom: (chatId: string) => request('DELETE', `/rooms/${chatId}`, () => undefined),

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
  /**
   * Sends one file as a message (multipart). XHR, not fetch, for upload
   * progress. `comment` is the text typed with the file.
   */
  sendFile: (
    chatId: string,
    file: File,
    comment: string,
    replyToId: number | undefined,
    onProgress?: (fraction: number) => void,
  ): Promise<Message> =>
    new Promise((resolve, reject) => {
      const form = new FormData();
      // Fields before the file: the server reads them first.
      form.append('comment', comment);
      if (replyToId) form.append('replyToId', String(replyToId));
      form.append('file', file, file.name);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/chats/${chatId}/messages`);
      xhr.withCredentials = true;
      xhr.responseType = 'json';
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress?.(e.loaded / e.total);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(SendMessageResponse.parse(xhr.response).message);
        } else {
          const body = ApiError.safeParse(xhr.response);
          reject(
            new ApiRequestError(
              xhr.status,
              body.success
                ? body.data
                : { error: 'upload_failed', message: `Upload failed (${xhr.status})` },
            ),
          );
        }
      };
      xhr.onerror = () =>
        reject(
          new ApiRequestError(0, { error: 'network', message: 'Upload failed: network error' }),
        );
      xhr.send(form);
    }),
  members: (chatId: string) =>
    request('GET', `/chats/${chatId}/members`, (d) => ChatMembersResponse.parse(d).members),
  /** Newest first; pass the oldest id you have as `before` for the previous page. */
  history: (chatId: string, before?: number) =>
    request('GET', `/chats/${chatId}/messages${before ? `?before=${before}` : ''}`, (d) =>
      HistoryResponse.parse(d),
    ),
  send: (chatId: string, body: string, replyToId?: number) =>
    request('POST', `/chats/${chatId}/messages`, (d) => SendMessageResponse.parse(d).message, {
      body,
      ...(replyToId ? { replyToId } : {}),
    }),
  /** Author only; for a file message the text is its comment. */
  editMessage: (id: number, body: string) =>
    request('PATCH', `/messages/${id}`, (d) => SendMessageResponse.parse(d).message, { body }),
  deleteMessage: (id: number) => request('DELETE', `/messages/${id}`, () => undefined),
};
