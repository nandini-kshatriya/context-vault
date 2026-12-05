import type { Hono } from "hono";

export interface ReqOpts {
  key?: string;
  ip?: string;
  body?: unknown;
}

/** Send a request straight into the Hono app (no network). */
export function call(app: Hono, method: string, path: string, opts: ReqOpts = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": opts.ip ?? "203.0.113.10",
  };
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  return app.request(path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

let rpcId = 0;

/**
 * One MCP JSON-RPC request over Streamable HTTP. Returns the HTTP status and
 * the parsed JSON-RPC message (the transport may answer as JSON or as SSE).
 */
export async function mcp(app: Hono, method: string, params: unknown, opts: Omit<ReqOpts, "body"> = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-forwarded-for": opts.ip ?? "203.0.113.20",
  };
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  const res = await app.request("/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const text = await res.text();
  let message: any = null;
  if (text.trim().startsWith("{")) {
    message = JSON.parse(text);
  } else {
    const data = text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
    if (data.length) message = JSON.parse(data[data.length - 1]);
  }
  return { status: res.status, message };
}

/** initialize + a tool call, the way a real MCP client starts. */
export async function mcpTool(app: Hono, name: string, args: Record<string, unknown>, opts: Omit<ReqOpts, "body"> = {}) {
  await mcp(app, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  }, opts);
  return mcp(app, "tools/call", { name, arguments: args }, opts);
}

/**
 * Upstash's sliding window blends the current 10 s window with a weighted
 * share of the previous one, so a burst that straddles a window boundary is
 * counted more generously. Rate-limit tests start early in a fresh window so
 * the 31st request is always the one that's refused.
 */
export async function startOfRateLimitWindow(windowMs = 10_000) {
  const into = Date.now() % windowMs;
  if (into > windowMs / 2) await new Promise((r) => setTimeout(r, windowMs - into + 50));
}
