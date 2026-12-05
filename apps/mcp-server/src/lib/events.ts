import { McpEvent, type McpEventT } from "@contextvault/schemas";
import { redis } from "./redis.js";
import { logger } from "./logger.js";
import { env } from "./env.js";

const STREAM_KEY = "mcp:events";

export async function emitEvent(event: McpEventT): Promise<void> {
  try {
    const parsed = McpEvent.parse(event);
    // MAXLEN keeps only the newest N events, so the stream (and the
    // analytics scan over it) stays bounded instead of growing forever.
    await redis.xadd(STREAM_KEY, "*", { payload: parsed }, {
      trim: { type: "MAXLEN", threshold: env.EVENT_STREAM_MAXLEN, comparison: "=" },
    });
  } catch (err) {
    // Never let a logging failure break the actual tool call.
    logger.error({ err }, "Failed to emit event to stream");
  }
}
