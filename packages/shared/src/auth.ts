import { z } from 'zod';

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export const emailSchema = z.string().trim().toLowerCase().email().max(254);

export const usernameSchema = z
  .string()
  .trim()
  .min(USERNAME_MIN)
  .max(USERNAME_MAX)
  .regex(/^[A-Za-z0-9_]+$/, 'Only letters, digits and _');

export const passwordSchema = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);

export const RegisterRequest = z.object({
  email: emailSchema,
  username: usernameSchema,
  password: passwordSchema,
  remember: z.boolean().default(false),
});
export type RegisterRequest = z.input<typeof RegisterRequest>;

export const LoginRequest = z.object({
  email: emailSchema,
  // Not checked against password rules: a wrong password is a 401, not a 400.
  password: z.string().min(1).max(PASSWORD_MAX),
  remember: z.boolean().default(false),
});
export type LoginRequest = z.input<typeof LoginRequest>;

export const PublicUser = z.object({
  id: z.string().uuid(),
  email: z.string(),
  username: z.string(),
  createdAt: z.string(),
});
export type PublicUser = z.infer<typeof PublicUser>;

export const AuthResponse = z.object({ user: PublicUser });
export type AuthResponse = z.infer<typeof AuthResponse>;

/** Error body returned by every non-2xx API response. */
export const ApiError = z.object({
  error: z.string(),
  message: z.string().optional(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});
export type ApiError = z.infer<typeof ApiError>;

/** DELETE /me: the current password confirms it (R10). */
export const DeleteAccountRequest = z.object({ password: z.string().min(1).max(PASSWORD_MAX) });
export type DeleteAccountRequest = z.input<typeof DeleteAccountRequest>;
