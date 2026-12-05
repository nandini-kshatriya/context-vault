import { describe, expect, it } from "vitest";
import { proxy } from "./setup.js";
import { mcp, mcpTool, startOfRateLimitWindow } from "./helpers/http.js";
import { createApp } from "../src/app.js";
import { generateApiKey } from "../src/lib/apiKeys.js";

const init = {
  protocolVersion: "2025-03-26",
  capabilities: {},
  clientInfo: { name: "test-client", version: "1.0.0" },
};

const toolResult = (message: any) => JSON.parse(message.result.content[0].text);

describe("MCP endpoint, default (open) mode: works like today for Claude Desktop", () => {
  const app = createApp({ mcpRequireApiKey: false });

  it("lists all 9 tools without a key", async () => {
    await mcp(app, "initialize", init);
    const { status, message } = await mcp(app, "tools/list", {});
    expect(status).toBe(200);
    const names = message.result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual([
      "analytics_summary", "context_build", "document_ingest", "document_search",
      "memory_delete", "memory_retrieve", "memory_search", "memory_store", "memory_update",
    ]);
  });

  it("stores and searches a memory end to end, and logs both calls to the event stream", async () => {
    const stored = await mcpTool(app, "memory_store", { content: "Nandini prefers TypeScript", userId: "demo" });
    expect(stored.status).toBe(200);
    expect(toolResult(stored.message).id).toBeTruthy();

    const found = await mcpTool(app, "memory_search", { query: "TypeScript", userId: "demo" });
    expect(toolResult(found.message)[0].content).toBe("Nandini prefers TypeScript");

    const events = await proxy.redis.xrange("mcp:events", "-", "+");
    const tools = events.map(([, fields]) => JSON.parse(fields[1]).toolName);
    expect(tools).toEqual(["memory_store", "memory_search"]);
  });

  it("rejects a key that is sent but invalid", async () => {
    const { status } = await mcp(app, "tools/list", {}, { key: "cv_wrong" });
    expect(status).toBe(401);
  });

  it("is rate-limited per IP like the REST API", async () => {
    await startOfRateLimitWindow();
    for (let i = 0; i < 30; i++) {
      const { status } = await mcp(app, "tools/list", {}, { ip: "192.0.2.50" });
      expect(status).toBe(200);
    }
    const { status } = await mcp(app, "tools/list", {}, { ip: "192.0.2.50" });
    expect(status).toBe(429);
  });
});

describe("MCP with a user-scoped key", () => {
  const app = createApp({ mcpRequireApiKey: false });

  it("can use its own userId but not someone else's", async () => {
    const aliceKey = await generateApiKey("alice");

    const own = await mcpTool(app, "memory_store", { content: "Alice's note", userId: "alice" }, { key: aliceKey });
    expect(own.message.result.isError).toBeFalsy();

    const other = await mcpTool(app, "memory_search", { query: "note", userId: "bob" }, { key: aliceKey });
    expect(other.message.result.isError).toBe(true);
    expect(other.message.result.content[0].text).toContain("only access its own userId");

    // the refused call is still recorded, as an error
    const events = await proxy.redis.xrange("mcp:events", "-", "+");
    const last = JSON.parse(events[events.length - 1][1][1]);
    expect(last).toMatchObject({ toolName: "memory_search", status: "error" });
  });
});

describe("MCP_REQUIRE_API_KEY=true", () => {
  const app = createApp({ mcpRequireApiKey: true });

  it("refuses calls without a key", async () => {
    const { status } = await mcp(app, "tools/list", {});
    expect(status).toBe(401);
  });

  it("accepts a valid key", async () => {
    const key = await generateApiKey("alice");
    await mcp(app, "initialize", init, { key });
    const { status, message } = await mcp(app, "tools/list", {}, { key });
    expect(status).toBe(200);
    expect(message.result.tools).toHaveLength(9);
  });
});
