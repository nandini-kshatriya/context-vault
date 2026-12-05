import type { Context } from "hono";
import { scopeError, type AuthInfo } from "../lib/authContext.js";

/** The caller's verified API key info, if any (set by requireApiKey). */
export function getAuth(c: Context): AuthInfo | undefined {
  return c.get("auth") as AuthInfo | undefined;
}

/**
 * Returns a 403 response if the caller's API key is a "user" key for a
 * different userId than the one requested; otherwise null.
 */
export function forbidIfOutOfScope(c: Context, userId: string | undefined): Response | null {
  const err = scopeError(getAuth(c), userId);
  return err ? c.json({ error: err }, 403) : null;
}
