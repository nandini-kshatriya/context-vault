import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { proxy } from "./setup.js";
import { fakeVector } from "./helpers/fakeVector.js";
import { call, startOfRateLimitWindow } from "./helpers/http.js";
import { createApp } from "../src/app.js";
import { generateApiKey } from "../src/lib/apiKeys.js";
import { storeMemory } from "../src/mcp/tools/memoryStore.js";
import { updateMemory } from "../src/mcp/tools/memoryUpdate.js";
import { ingestDocument } from "../src/mcp/tools/documentIngest.js";
import { emitEvent } from "../src/lib/events.js";

const app = createApp();

/** The kind of key the live dashboard uses today: created before roles existed. */
async function legacyDashboardKey() {
  const raw = "cv_dashboard_legacy";
  await proxy.redis.hset(`apikey:${createHash("sha256").update(raw).digest("hex")}`, {
    userId: "dev-user",
    createdAt: Date.now(),
  });
  return raw;
}

describe("API key auth on /api/*", () => {
  it("rejects a request with no key", async () => {
    const res = await call(app, "GET", "/api/memories?userId=alice");
    expect(res.status).toBe(401);
  });

  it("rejects an invalid key", async () => {
    const res = await call(app, "GET", "/api/memories?userId=alice", { key: "cv_wrong" });
    expect(res.status).toBe(401);
  });

  it("lets the SSE event stream through without a key (EventSource can't send headers)", async () => {
    const controller = new AbortController();
    const res = await app.request("/api/events/stream", {
      headers: { "x-forwarded-for": "203.0.113.99" },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    controller.abort();
  });
});

describe("user-scoped keys (namespace isolation can't be bypassed with someone else's userId)", () => {
  it("a user key reads its own data but gets 403 for another user's", async () => {
    const aliceKey = await generateApiKey("alice");
    await storeMemory({ content: "Alice likes green tea", userId: "alice" });
    await storeMemory({ content: "Bob likes black coffee", userId: "bob" });

    const own = await call(app, "GET", "/api/memories?userId=alice", { key: aliceKey });
    expect(own.status).toBe(200);
    const body = await own.json();
    expect(body.memories.map((m: any) => m.content)).toEqual(["Alice likes green tea"]);

    const other = await call(app, "GET", "/api/memories?userId=bob", { key: aliceKey });
    expect(other.status).toBe(403);

    const search = await call(app, "POST", "/api/search", { key: aliceKey, body: { query: "coffee", userId: "bob" } });
    expect(search.status).toBe(403);
  });

  it("a user key can't edit or delete another user's memory", async () => {
    const aliceKey = await generateApiKey("alice");
    const { id } = await storeMemory({ content: "Bob's secret", userId: "bob" });

    const patch = await call(app, "PATCH", `/api/memories/${id}`, { key: aliceKey, body: { userId: "bob", content: "hacked" } });
    expect(patch.status).toBe(403);
    const del = await call(app, "DELETE", `/api/memories/${id}?userId=bob`, { key: aliceKey });
    expect(del.status).toBe(403);
    expect(await proxy.redis.hget(`memory:${id}`, "content")).toBe("Bob's secret");
  });

  it("a user key only ever sees its own analytics", async () => {
    const aliceKey = await generateApiKey("alice");
    await emitEvent({ toolName: "memory_search", status: "success", durationMs: 10, userId: "alice", timestamp: Date.now() });
    await emitEvent({ toolName: "memory_store", status: "success", durationMs: 20, userId: "bob", timestamp: Date.now() });

    const res = await call(app, "GET", "/api/analytics", { key: aliceKey });
    expect(res.status).toBe(200);
    expect((await res.json()).totalCalls).toBe(1);
    expect((await call(app, "GET", "/api/analytics?userId=bob", { key: aliceKey })).status).toBe(403);
  });

  it("the existing dashboard key (no role) still works for any userId", async () => {
    const key = await legacyDashboardKey();
    await storeMemory({ content: "Bob likes black coffee", userId: "bob" });
    const res = await call(app, "GET", "/api/memories?userId=bob", { key });
    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(1);
  });
});

describe("dual-database read path and namespace isolation", () => {
  it("search gets ids + scores from Vector, then the full record from Redis", async () => {
    const key = await legacyDashboardKey();
    await storeMemory({ content: "Prefers dark mode in every editor", userId: "alice", tags: ["ui"] });
    await storeMemory({ content: "Allergic to peanuts", userId: "alice" });

    const res = await call(app, "POST", "/api/search", { key, body: { query: "dark mode editor", userId: "alice", topK: 1 } });
    const results = await res.json();
    expect(results).toHaveLength(1);
    expect(results[0].content).toBe("Prefers dark mode in every editor");
    expect(results[0].metadata.tags).toEqual(["ui"]); // hydrated from Redis
    expect(results[0].score).toBeGreaterThan(0);
  });

  it("one user's memories never appear in another user's search", async () => {
    const key = await legacyDashboardKey();
    await storeMemory({ content: "Alice's bank PIN hint is her cat", userId: "alice" });

    const res = await call(app, "POST", "/api/search", { key, body: { query: "bank PIN hint cat", userId: "bob" } });
    expect(await res.json()).toEqual([]);
  });
});

describe("rate limiting: 30 requests per 10 s per client IP", () => {
  it("the 31st request from one IP gets 429; another IP is unaffected", async () => {
    const key = await legacyDashboardKey();
    await startOfRateLimitWindow();
    for (let i = 0; i < 30; i++) {
      const res = await call(app, "GET", "/api/memories?userId=alice", { key, ip: "198.51.100.1" });
      expect(res.status).toBe(200);
    }
    const blocked = await call(app, "GET", "/api/memories?userId=alice", { key, ip: "198.51.100.1" });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("X-RateLimit-Remaining")).toBe("0");

    const otherIp = await call(app, "GET", "/api/memories?userId=alice", { key, ip: "198.51.100.2" });
    expect(otherIp.status).toBe(200);
  });

  it("random fake keys can't dodge the limit (it counts by IP, not by key)", async () => {
    await startOfRateLimitWindow();
    for (let i = 0; i < 30; i++) {
      const res = await call(app, "GET", "/api/memories?userId=alice", { key: `cv_fake_${i}`, ip: "198.51.100.3" });
      expect(res.status).toBe(401);
    }
    const res = await call(app, "GET", "/api/memories?userId=alice", { key: "cv_fake_31", ip: "198.51.100.3" });
    expect(res.status).toBe(429);
  });
});

describe("rollback keeps Redis and Vector in sync", () => {
  it("if the Vector write fails, the memory is removed from Redis too", async () => {
    fakeVector.upsertsBeforeFailure = 0;
    await expect(storeMemory({ content: "will fail", userId: "alice" })).rejects.toThrow("simulated");
    expect(await proxy.redis.keys("memory:*")).toEqual([]);
    expect(await proxy.redis.smembers("user:alice:memories")).toEqual([]);
  });

  it("if updating the Vector fails, Redis keeps the old content", async () => {
    const { id } = await storeMemory({ content: "original text", userId: "alice", tags: ["a"] });
    fakeVector.upsertsBeforeFailure = 0;
    await expect(updateMemory({ id, userId: "alice", content: "new text" })).rejects.toThrow("simulated");
    expect(await proxy.redis.hget(`memory:${id}`, "content")).toBe("original text");
  });

  it("if a document fails half-way, nothing from it is left behind", async () => {
    const sentence = "This sentence has exactly eight words in it. ";
    const content = sentence.repeat(120); // 960 words -> 3 chunks of up to 400 words
    fakeVector.upsertsBeforeFailure = 1; // chunk 0 indexes, chunk 1 fails
    await expect(ingestDocument({ title: "Big doc", userId: "alice", content })).rejects.toThrow("simulated");

    expect(await proxy.redis.keys("document:*")).toEqual([]);
    expect(await proxy.redis.smembers("user:alice:documents")).toEqual([]);
    expect(fakeVector.namespaces.get("alice")?.size ?? 0).toBe(0);
  });
});

describe("event stream", () => {
  it("is trimmed so it can't grow forever (EVENT_STREAM_MAXLEN = 50 in tests)", async () => {
    for (let i = 0; i < 60; i++) {
      await emitEvent({ toolName: "memory_search", status: "success", durationMs: i, timestamp: Date.now() });
    }
    expect(await proxy.redis.xlen("mcp:events")).toBe(50);
  });
});
