import { z } from 'zod';
import { MemberRole } from './rooms.js';

/** DESIGN.md §6, rule R3. */
export const PresenceStatus = z.enum(['online', 'afk', 'offline']);
export type PresenceStatus = z.infer<typeof PresenceStatus>;

/** A user is AFK once every tab has been idle for longer than this. */
export const PRESENCE_AFK_AFTER_MS = 60_000;
/** Clients send `activity` at most this often. Must stay well below the AFK threshold. */
export const ACTIVITY_THROTTLE_MS = 10_000;

export const ChatMember = z.object({
  user: z.object({ id: z.string().uuid(), username: z.string() }),
  role: MemberRole,
  status: PresenceStatus,
});
export type ChatMember = z.infer<typeof ChatMember>;

export const ChatMembersResponse = z.object({ members: z.array(ChatMember) });
export type ChatMembersResponse = z.infer<typeof ChatMembersResponse>;
