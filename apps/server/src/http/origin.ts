import type { FastifyRequest } from 'fastify';

/**
 * Blocks cross-site requests that ride the session cookie: WebSocket
 * hijacking, and multipart uploads (a <form> can POST multipart/form-data
 * cross-site without a CORS preflight). SameSite=Lax doesn't help between
 * ports of one host, which count as the same site. Browsers always send
 * Origin on these requests; clients without one (curl, Node) are not browsers
 * and can't ride a victim's cookie.
 */
export function originAllowed(request: FastifyRequest, allowed: readonly string[]): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host || allowed.includes(origin);
  } catch {
    return false;
  }
}
