import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who is calling, as proven by an API key.
 * - "user" keys may only touch their own userId.
 * - "admin" keys (the dashboard's operator key) may browse any userId.
 */
export interface AuthInfo {
  userId: string;
  role: "user" | "admin";
}

/**
 * Carries the caller's AuthInfo through an MCP request, so tool handlers can
 * check it without the MCP SDK having to know about our auth.
 */
export const mcpAuthStorage = new AsyncLocalStorage<AuthInfo | null>();

/**
 * Returns an error message if `auth` is not allowed to act on `userId`,
 * or null if access is fine. No auth (dev mode / open MCP) = no restriction.
 */
export function scopeError(auth: AuthInfo | null | undefined, userId: string | undefined): string | null {
  if (!auth || auth.role === "admin") return null;
  if (userId !== auth.userId) {
    return "This API key can only access its own userId";
  }
  return null;
}
