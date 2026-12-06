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

/** POST /auth/password/change: the current password confirms it (§5). */
export const ChangePasswordRequest = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX),
  newPassword: passwordSchema,
});
export type ChangePasswordRequest = z.input<typeof ChangePasswordRequest>;

/** POST /auth/password/forgot: always 204, whether or not the email is registered. */
export const ForgotPasswordRequest = z.object({ email: emailSchema });
export type ForgotPasswordRequest = z.input<typeof ForgotPasswordRequest>;

/** POST /auth/password/reset: the token from the e-mailed link. */
export const ResetPasswordRequest = z.object({
  token: z.string().min(1).max(128),
  newPassword: passwordSchema,
});
export type ResetPasswordRequest = z.input<typeof ResetPasswordRequest>;

/** One signed-in browser, for the Sessions screen (§5). */
export const SessionInfo = z.object({
  id: z.string().uuid(),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  /** The browser making this request. */
  current: z.boolean(),
});
export type SessionInfo = z.infer<typeof SessionInfo>;

export const SessionsResponse = z.object({ sessions: z.array(SessionInfo) });
export type SessionsResponse = z.infer<typeof SessionsResponse>;

export const RevokeOthersResponse = z.object({ revoked: z.number().int() });
export type RevokeOthersResponse = z.infer<typeof RevokeOthersResponse>;
