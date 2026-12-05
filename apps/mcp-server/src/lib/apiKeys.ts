import { randomBytes, createHash } from "node:crypto";
import { redis } from "./redis.js";
import type { AuthInfo } from "./authContext.js";

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/**
 * Creates a new API key. Only the SHA-256 hash is stored; the raw key is
 * returned once and never saved anywhere.
 * role "user"  -> the key can only access `userId`'s data (the default)
 * role "admin" -> the key can access any userId (for the operator dashboard)
 */
export async function generateApiKey(
  userId: string,
  role: AuthInfo["role"] = "user"
): Promise<string> {
  const rawKey = `cv_${randomBytes(24).toString("hex")}`;
  const hash = hashKey(rawKey);

  await redis.hset(`apikey:${hash}`, {
    userId,
    role,
    createdAt: Date.now(),
  });

  return rawKey;
}

export async function verifyApiKey(rawKey: string): Promise<AuthInfo | null> {
  const hash = hashKey(rawKey);
  const record = await redis.hgetall<Record<string, string>>(`apikey:${hash}`);
  if (!record || !record.userId) return null;
  // Keys created before roles existed have no role field. They are treated
  // as operator (admin) keys so the existing dashboard key keeps working.
  const role: AuthInfo["role"] = record.role === "user" ? "user" : "admin";
  return { userId: String(record.userId), role };
}
