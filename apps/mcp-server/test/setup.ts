/**
 * Runs before every test file:
 * 1. starts the Upstash-REST proxy over a real local Redis (TEST_REDIS_URL,
 *    default redis://127.0.0.1:6379/14) and points the app at it,
 * 2. swaps Upstash Vector for the in-memory fake.
 */
import { afterAll, beforeEach, vi } from "vitest";
import { startUpstashRestProxy } from "./helpers/upstashRestProxy.js";
import { fakeVector } from "./helpers/fakeVector.js";

const redisUrl = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6379/14";
const proxy = await startUpstashRestProxy(redisUrl);

process.env.UPSTASH_REDIS_REST_URL = proxy.url;
process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
process.env.UPSTASH_VECTOR_REST_URL = "https://fake-vector.invalid";
process.env.UPSTASH_VECTOR_REST_TOKEN = "test-token";
process.env.NODE_ENV = "test";
process.env.EVENT_STREAM_MAXLEN = "50";

vi.mock("../src/lib/vector.js", async () => {
  const { fakeVector } = await import("./helpers/fakeVector.js");
  return { vectorIndex: fakeVector };
});

beforeEach(async () => {
  await proxy.redis.flushdb();
  fakeVector.reset();
});

afterAll(async () => {
  await proxy.close();
});

export { proxy };
