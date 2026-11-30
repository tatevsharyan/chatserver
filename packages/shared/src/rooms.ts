import { z } from 'zod';
import { usernameSchema } from './auth.js';

export const ROOM_NAME_MIN = 3;
export const ROOM_NAME_MAX = 32;
export const ROOM_DESCRIPTION_MAX = 500;

export const MemberRole = z.enum(['owner', 'admin', 'member']);
export type MemberRole = z.infer<typeof MemberRole>;

/** Shown as #name. Unique regardless of case (R1). */
export const roomNameSchema = z
  .string()
  .trim()
  .min(ROOM_NAME_MIN)
  .max(ROOM_NAME_MAX)
  .regex(/^[A-Za-z0-9_-]+$/, 'Only letters, digits, _ and -');

/** Optional; blank becomes null. */
export const roomDescriptionSchema = z
  .string()
  .trim()
  .max(ROOM_DESCRIPTION_MAX)
  .transform((s) => s || null)
  .nullable();

export const CreateRoomRequest = z.object({
  name: roomNameSchema,
  description: roomDescriptionSchema.default(null),
  visibility: z.enum(['public', 'private']),
});
export type CreateRoomRequest = z.input<typeof CreateRoomRequest>;

export const RoomCatalogQuery = z.object({
  /** Matches name or description, case-insensitive. */
  q: z.string().trim().max(100).optional(),
});

export const RoomCatalogEntry = z.object({
  id: z.string().uuid(),
  name: z.string(),
  description: z.string().nullable(),
  memberCount: z.number().int(),
  /** The caller is already a member. */
  joined: z.boolean(),
  /** The caller is banned from this room (R7): joining is refused. */
  banned: z.boolean(),
});
export type RoomCatalogEntry = z.infer<typeof RoomCatalogEntry>;

export const RoomCatalogResponse = z.object({ rooms: z.array(RoomCatalogEntry) });
export type RoomCatalogResponse = z.infer<typeof RoomCatalogResponse>;

export const InviteRequest = z.object({ username: usernameSchema });
export type InviteRequest = z.input<typeof InviteRequest>;

export const Invitation = z.object({
  room: z.object({ id: z.string().uuid(), name: z.string(), description: z.string().nullable() }),
  /** null if the inviter has since deleted their account. */
  invitedBy: z.object({ id: z.string().uuid(), username: z.string() }).nullable(),
  createdAt: z.string(),
});
export type Invitation = z.infer<typeof Invitation>;

export const InvitationsResponse = z.object({ invitations: z.array(Invitation) });
export type InvitationsResponse = z.infer<typeof InvitationsResponse>;

/** Owner only. At least one field. Switching to public drops pending invitations. */
export const UpdateRoomRequest = z
  .object({
    name: roomNameSchema,
    description: roomDescriptionSchema,
    visibility: z.enum(['public', 'private']),
  })
  .partial()
  .refine((o) => Object.keys(o).length > 0, 'Nothing to update');
export type UpdateRoomRequest = z.input<typeof UpdateRoomRequest>;

export const RoomUserParams = z.object({ id: z.string().uuid(), userId: z.string().uuid() });

/** A pending invitation, as the room's admins see it. */
export const RoomInvite = z.object({
  user: z.object({ id: z.string().uuid(), username: z.string() }),
  invitedBy: z.object({ id: z.string().uuid(), username: z.string() }).nullable(),
  createdAt: z.string(),
});
export type RoomInvite = z.infer<typeof RoomInvite>;

export const RoomInvitesResponse = z.object({ invites: z.array(RoomInvite) });
export type RoomInvitesResponse = z.infer<typeof RoomInvitesResponse>;

/** A room ban (R7), as the room's admins see it. */
export const RoomBan = z.object({
  user: z.object({ id: z.string().uuid(), username: z.string() }),
  /** null if the admin who banned has since deleted their account. */
  bannedBy: z.object({ id: z.string().uuid(), username: z.string() }).nullable(),
  createdAt: z.string(),
});
export type RoomBan = z.infer<typeof RoomBan>;

export const RoomBansResponse = z.object({ bans: z.array(RoomBan) });
export type RoomBansResponse = z.infer<typeof RoomBansResponse>;
