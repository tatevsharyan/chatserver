import type { PublicUser } from '@chat/shared';
import type { UserRow } from '../db/schema.js';

export function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    createdAt: user.createdAt.toISOString(),
  };
}
