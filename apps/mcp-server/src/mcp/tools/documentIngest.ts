import { randomUUID } from "node:crypto";
import { DocumentIngestInput, type DocumentIngestInputT } from "@contextvault/schemas";
import { redis } from "../../lib/redis.js";
import { vectorIndex } from "../../lib/vector.js";
import { chunkText } from "../../lib/chunkText.js";
import { logger } from "../../lib/logger.js";

export async function ingestDocument(
  input: DocumentIngestInputT
): Promise<{ documentId: string; chunkCount: number }> {
  const parsed = DocumentIngestInput.parse(input);
  const documentId = randomUUID();
  const now = Date.now();

  await redis.hset(`document:${documentId}`, {
    title: parsed.title,
    userId: parsed.userId,
    sourceUrl: parsed.sourceUrl ?? "",
    createdAt: now,
  });
  await redis.sadd(`user:${parsed.userId}:documents`, documentId);

  const chunks = chunkText(parsed.content);
  const ns = vectorIndex.namespace(parsed.userId);

  // If any chunk fails to index, remove everything written for this
  // document (Redis + any chunks already in Vector), so a half-ingested
  // document never shows up.
  try {
    for (let i = 0; i < chunks.length; i++) {
      const chunkId = `${documentId}:chunk:${i}`;

      await redis.hset(`document:${documentId}:chunk:${i}`, {
        documentId,
        chunkIndex: i,
        content: chunks[i],
      });

      await ns.upsert({
        id: chunkId,
        data: chunks[i],
        metadata: {
          type: "document_chunk",
          documentId,
          chunkIndex: i,
        },
      });
    }
  } catch (err) {
    const chunkKeys = chunks.map((_, i) => `document:${documentId}:chunk:${i}`);
    await redis.del(`document:${documentId}`, ...chunkKeys);
    await redis.srem(`user:${parsed.userId}:documents`, documentId);
    await ns.delete(chunks.map((_, i) => `${documentId}:chunk:${i}`)).catch(() => undefined);
    logger.error({ err, documentId }, "Document ingest failed; rolled back partial writes");
    throw err;
  }

  logger.info({ documentId, chunkCount: chunks.length }, "Document ingested");

  return { documentId, chunkCount: chunks.length };
}