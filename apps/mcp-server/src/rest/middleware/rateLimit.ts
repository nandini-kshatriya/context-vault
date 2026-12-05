import type { Context, MiddlewareHandler } from "hono";
import { Ratelimit } from "@upstash/ratelimit";
import { redis } from "../../lib/redis.js";

const ratelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(30, "10 s"), // 30 requests per 10 seconds per client
  analytics: true,
  prefix: "ratelimit",
});

/**
 * The client's IP. Render (and most hosts) put the real client IP first in
 * X-Forwarded-For. We limit by IP, not by the API key the caller sends:
 * an unverified key would let an attacker send a fresh random key on every
 * request and never hit the limit.
 */
export function clientIp(c: Context): string {
  const forwarded = c.req.header("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  return first || "unknown";
}

export const rateLimitMiddleware: MiddlewareHandler = async (c, next) => {
  const { success, limit, remaining, reset } = await ratelimit.limit(`ip:${clientIp(c)}`);

  c.header("X-RateLimit-Limit", String(limit));
  c.header("X-RateLimit-Remaining", String(remaining));
  c.header("X-RateLimit-Reset", String(reset));

  if (!success) {
    return c.json({ error: "Rate limit exceeded. Try again shortly." }, 429);
  }

  await next();
};
