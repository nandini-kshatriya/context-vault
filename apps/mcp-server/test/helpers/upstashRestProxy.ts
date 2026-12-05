/**
 * A tiny stand-in for Upstash's REST API, backed by a REAL local Redis.
 *
 * @upstash/redis talks HTTP: it POSTs a command as a JSON array
 * (["HSET", "k", "f", "v"]) and reads back {"result": ...}. This server
 * speaks that protocol and runs each command on a local Redis, so the app's
 * real Redis code (hashes, sets, streams, the rate limiter's Lua scripts)
 * runs unchanged in tests and in CI.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import Redis from "ioredis";

type Json = unknown;

function encode(value: Json, base64: boolean): Json {
  if (!base64) return value;
  if (typeof value === "string") return value === "OK" ? "OK" : Buffer.from(value, "utf8").toString("base64");
  if (Array.isArray(value)) return value.map((v) => encode(v, base64));
  return value;
}

async function run(redis: Redis, cmd: Json[]): Promise<{ result?: Json; error?: string }> {
  try {
    const [name, ...args] = cmd.map((a) => (typeof a === "string" ? a : JSON.stringify(a)));
    let result = (await redis.call(name, ...args)) as Json;
    // ioredis turns HGETALL replies into objects; Upstash returns the raw
    // flat [field, value, ...] array, so flatten it back.
    if (result && typeof result === "object" && !Array.isArray(result)) {
      result = Object.entries(result as Record<string, Json>).flat();
    }
    return { result };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export async function startUpstashRestProxy(redisUrl: string): Promise<{ url: string; redis: Redis; close: () => Promise<void> }> {
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      const base64 = req.headers["upstash-encoding"] === "base64";
      const body = JSON.parse(raw || "[]") as Json[] | Json[][];
      const path = (req.url ?? "/").replace(/\/+$/, "");

      res.setHeader("content-type", "application/json");

      if (path === "/pipeline" || path === "/multi-exec") {
        const out = [];
        for (const cmd of body as Json[][]) {
          const r = await run(redis, cmd);
          out.push(r.error ? { error: r.error } : { result: encode(r.result, base64) });
        }
        res.end(JSON.stringify(out));
        return;
      }

      const r = await run(redis, body as Json[]);
      if (r.error) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: r.error }));
        return;
      }
      res.end(JSON.stringify({ result: encode(r.result, base64) }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    redis,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      redis.disconnect();
    },
  };
}
