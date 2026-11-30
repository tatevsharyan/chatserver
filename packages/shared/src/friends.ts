import { z } from 'zod';
import { usernameSchema } from './auth.js';
import { PresenceStatus } from './presence.js';

export const FRIEND_REQUEST_TEXT_MAX = 500;

export const UserRef = z.object({ id: z.string().uuid(), username: z.string() });
export type UserRef = z.infer<typeof UserRef>;

export const UserIdParams = z.object({ userId: z.string().uuid() });
export const RequestIdParams = z.object({ id: z.string().uuid() });

export const SendFriendRequest = z.object({
  username: usernameSchema,
  text: z
    .string()
    .trim()
    .max(FRIEND_REQUEST_TEXT_MAX)
    .transform((s) => s || null)
    .nullable()
    .default(null),
});
export type SendFriendRequest = z.input<typeof SendFriendRequest>;

/** `accepted` when the other person had already asked you (mutual requests). */
export const SendFriendRequestResponse = z.object({ result: z.enum(['requested', 'accepted']) });
export type SendFriendRequestResponse = z.infer<typeof SendFriendRequestResponse>;

/** A pending request. `user` is the other person (sender for incoming, recipient for outgoing). */
export const FriendRequest = z.object({
  id: z.string().uuid(),
  user: UserRef,
  text: z.string().nullable(),
  createdAt: z.string(),
});
export type FriendRequest = z.infer<typeof FriendRequest>;

export const Friend = z.object({
  user: UserRef,
  status: PresenceStatus,
  /** The DM with this friend, if one was opened. */
  dmChatId: z.string().uuid().nullable(),
});
export type Friend = z.infer<typeof Friend>;

export const FriendsResponse = z.object({
  friends: z.array(Friend),
  incoming: z.array(FriendRequest),
  outgoing: z.array(FriendRequest),
  /** Users I have blocked (not who blocked me: that stays private). */
  blocked: z.array(UserRef),
});
export type FriendsResponse = z.infer<typeof FriendsResponse>;
