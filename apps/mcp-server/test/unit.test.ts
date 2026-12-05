import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { proxy } from "./setup.js";
import { chunkText } from "../src/lib/chunkText.js";
import { generateApiKey, verifyApiKey } from "../src/lib/apiKeys.js";

describe("chunkText", () => {
  it("splits on sentence boundaries and keeps chunks under the word limit", () => {
    const sentence = "This sentence has exactly eight words in it.";
    const text = Array(10).fill(sentence).join(" ");
    const chunks = chunkText(text, 20);
    expect(chunks.length).toBe(5); // 2 sentences (16 words) per chunk
    for (const c of chunks) {
      expect(c.split(" ").length).toBeLessThanOrEqual(20);
      expect(c.endsWith(".")).toBe(true); // never cut mid-sentence
    }
  });

  it("keeps a single very long sentence whole instead of cutting it", () => {
    const long = Array(50).fill("word").join(" ") + ".";
    expect(chunkText(long, 10)).toEqual([long]);
  });

  it("normalises whitespace", () => {
    expect(chunkText("One.\n\n   Two.")).toEqual(["One. Two."]);
  });
});

describe("API keys", () => {
  it("stores only the SHA-256 hash, never the raw key", async () => {
    const raw = await generateApiKey("alice");
    expect(raw.startsWith("cv_")).toBe(true);

    const keys = await proxy.redis.keys("apikey:*");
    expect(keys).toEqual([`apikey:${createHash("sha256").update(raw).digest("hex")}`]);
    const stored = await proxy.redis.hgetall(keys[0]);
    expect(JSON.stringify(stored)).not.toContain(raw);
  });

  it("verifies a real key and rejects a wrong one", async () => {
    const raw = await generateApiKey("alice");
    expect(await verifyApiKey(raw)).toEqual({ userId: "alice", role: "user" });
    expect(await verifyApiKey(raw + "x")).toBeNull();
    expect(await verifyApiKey("cv_not_a_real_key")).toBeNull();
  });

  it("treats keys created before roles existed as admin keys (keeps old keys working)", async () => {
    const raw = "cv_legacy_key";
    const hash = createHash("sha256").update(raw).digest("hex");
    await proxy.redis.hset(`apikey:${hash}`, { userId: "dashboard", createdAt: Date.now() });
    expect(await verifyApiKey(raw)).toEqual({ userId: "dashboard", role: "admin" });
  });
});
