import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { StreamableHTTPTransport } from "@hono/mcp";
import { env } from "./lib/env.js";
import { redis } from "./lib/redis.js";
import { logger } from "./lib/logger.js";
import { createMcpServer } from "./mcp/server.js";
import { requireApiKey } from "./rest/middleware/auth.js";
import { rateLimitMiddleware } from "./rest/middleware/rateLimit.js";
import { generateApiKey, verifyApiKey } from "./lib/apiKeys.js";
import { mcpAuthStorage, type AuthInfo } from "./lib/authContext.js";
import memoriesRoute from "./rest/routes/memories.js";
import documentsRoute from "./rest/routes/documents.js";
import searchRoute from "./rest/routes/search.js";
import contextRoute from "./rest/routes/context.js";
import analyticsRoute from "./rest/routes/analytics.js";

export interface AppOptions {
  /** Require an API key on /mcp. Defaults to the MCP_REQUIRE_API_KEY env var (off). */
  mcpRequireApiKey?: boolean;
}

export function createApp(options: AppOptions = {}) {
  const mcpRequireApiKey = options.mcpRequireApiKey ?? env.MCP_REQUIRE_API_KEY;

  const app = new Hono();
  app.onError((err, c) => {
    logger.error({ err, path: c.req.path }, "Unhandled request error");
    return c.json({ error: "Internal server error" }, 500);
  });
  const mcpServer = createMcpServer();
  const transport = new StreamableHTTPTransport();

  app.use(
    "/api/*",
    cors({
      origin: env.NODE_ENV === "production" ? "https://context-vault-rho.vercel.app" : "http://localhost:3000",
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    })
  );

  app.use("/api/*", rateLimitMiddleware);
  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/events/stream") {
      return next(); // SSE endpoint: browsers' native EventSource can't send auth headers
    }
    return requireApiKey(c, next);
  });

  app.get("/healthz", (c) => c.json({ status: "ok" }));

  app.post("/api/dev/generate-key", async (c) => {
    if (env.NODE_ENV === "production") {
      return c.json({ error: "Not available in production" }, 403);
    }
    const body = await c.req.json().catch(() => ({}));
    const userId = body.userId || "dev-user";
    const role = body.role === "admin" ? "admin" : "user";
    const key = await generateApiKey(userId, role);
    return c.json({ apiKey: key, userId, role });
  });

  // MCP endpoint. Rate-limited per client IP like the REST API.
  // A key is optional by default (so no-auth MCP clients keep working); if a
  // key IS sent it must be valid, and a "user" key is then scoped to its own
  // userId inside every tool call. MCP_REQUIRE_API_KEY=true makes it mandatory.
  app.use("/mcp", rateLimitMiddleware);
  app.all("/mcp", async (c) => {
    const authHeader = c.req.header("Authorization");
    let auth: AuthInfo | null = null;

    if (authHeader) {
      const key = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
      auth = key ? await verifyApiKey(key) : null;
      if (!auth) return c.json({ error: "Invalid API key" }, 401);
    } else if (mcpRequireApiKey) {
      return c.json({ error: "Missing API key" }, 401);
    }

    if (!mcpServer.isConnected()) {
      await mcpServer.connect(transport);
    }
    return mcpAuthStorage.run(auth, () => transport.handleRequest(c));
  });

  app.route("/api/memories", memoriesRoute);
  app.route("/api/documents", documentsRoute);
  app.route("/api/search", searchRoute);
  app.route("/api/context", contextRoute);
  app.route("/api/analytics", analyticsRoute);

  app.get("/api/events/stream", (c) => {
    return streamSSE(c, async (stream) => {
      let lastId = "0";

      while (true) {
        if (stream.closed) break;

        try {
          const entries = await redis.xrange("mcp:events", `(${lastId}`, "+");

          for (const [id, fields] of Object.entries(entries ?? {})) {
            const payload = (fields as Record<string, unknown>).payload;
            if (payload) {
              const dataStr = typeof payload === "string" ? payload : JSON.stringify(payload);
              await stream.writeSSE({ data: dataStr, event: "message", id });
            }
            lastId = id;
          }
        } catch (err) {
          logger.error({ err }, "Error polling event stream");
        }

        await stream.sleep(1000);
      }
    });
  });

  return app;
}
