import { MemoryUpdateInput, type MemoryUpdateInputT } from "@contextvault/schemas";
import { redis } from "../../lib/redis.js";
import { vectorIndex } from "../../lib/vector.js";
import { logger } from "../../lib/logger.js";
import { parseTags } from "../../lib/parseTags.js";

export async function updateMemory(input: MemoryUpdateInputT): Promise<{ id: string; updated: true }> {
  const parsed = MemoryUpdateInput.parse(input);
  const existing = await redis.hgetall<Record<string, string>>(`memory:${parsed.id}`);

  if (!existing || !existing.content) {
    throw new Error(`Memory ${parsed.id} not found`);
  }
  if (existing.userId !== parsed.userId) {
    throw new Error("Not authorized to update this memory");
  }

  const now = Date.now();
  const newContent = parsed.content ?? existing.content;
  const newTags = parsed.tags ?? parseTags(existing.tags);

  await redis.hset(`memory:${parsed.id}`, {
    content: newContent,
    tags: newTags,
    updatedAt: now,
  });

  // If the Vector write fails, put the old Redis values back so the stored
  // text and its search embedding never disagree.
  const ns = vectorIndex.namespace(parsed.userId);
  try {
    await ns.upsert({
      id: parsed.id,
      data: newContent,
      metadata: {
        type: "memory",
        tags: newTags,
        createdAt: Number(existing.createdAt),
      },
    });
  } catch (err) {
    await redis.hset(`memory:${parsed.id}`, {
      content: existing.content,
      tags: parseTags(existing.tags),
      updatedAt: Number(existing.updatedAt),
    });
    logger.error({ err, id: parsed.id }, "Vector upsert failed; restored previous Redis values");
    throw err;
  }

  logger.info({ id: parsed.id }, "Memory updated");

  return { id: parsed.id, updated: true };
}