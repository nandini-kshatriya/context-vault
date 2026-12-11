// seed-contextvault.mjs
// Adds varied demo memories and one document to your live ContextVault,
// by calling the MCP endpoint exactly like Claude Desktop does.
//
// Run:  node seed-contextvault.mjs
// Needs Node 18 or newer (for built-in fetch). Safe to run once;
// running it again adds duplicates.

const BASE = process.env.CV_BASE ?? "https://context-vault-mcp-server.onrender.com";
const USER_ID = "test-user-1"; // the user your dashboard shows by default

const MEMORIES = [
  { content: "I'm allergic to peanuts and shellfish.", tags: ["health", "food"] },
  { content: "My manager is Priya and our 1:1 meeting is every Thursday at 4 pm.", tags: ["work", "meetings"] },
  { content: "I prefer TypeScript over JavaScript for new projects.", tags: ["preferences", "coding"] },
  { content: "My laptop is a MacBook Air M2 with 16 GB RAM.", tags: ["devices"] },
  { content: "I'm planning a trip to Goa in March with two friends.", tags: ["travel"] },
  { content: "Our production database is PostgreSQL 16 hosted on Neon.", tags: ["work", "infrastructure"] },
  { content: "I go to the gym on Monday, Wednesday and Friday mornings.", tags: ["health", "routine"] },
  { content: "One of my goals this year is to learn Rust.", tags: ["goals", "coding"] },
  { content: "My favourite book is Atomic Habits by James Clear.", tags: ["books"] },
  { content: "I'm vegetarian and I don't eat eggs.", tags: ["food", "preferences"] },
  { content: "Deployments to production only happen on Tuesdays and Thursdays.", tags: ["work", "process"] },
  { content: "My sister's birthday is on 14 August.", tags: ["family", "dates"] },
];

const DOCUMENT = {
  title: "WebhookForge project notes",
  content:
    "WebhookForge is a webhook delivery service built with FastAPI, PostgreSQL, Redis and Celery. " +
    "When an event is published, it is saved once and fanned out to every subscriber listening for that event type. " +
    "A Celery worker sends each delivery with an HMAC-SHA256 signature so the receiver can verify it. " +
    "If a delivery fails, it is retried with exponential backoff and jitter: about 30 seconds, then 1, 2 and 4 minutes. " +
    "After 5 failed attempts the delivery moves to a dead-letter state, and an operator can click Redeliver once the subscriber is fixed. " +
    "Idempotency keys stop duplicate events when a producer retries the same publish request. " +
    "The dashboard is built with React and deployed on Vercel, and the API runs on Render.",
};

// A few searches to show search-by-meaning after seeding.
const CHECKS = [
  "food I can't eat",
  "when do I meet my boss",
  "exercise routine",
  "vacation plans",
];

let rpcId = 0;

async function mcp(method, params) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  // The server answers as plain JSON or as Server-Sent Events ("data: {...}").
  const json = text.trim().startsWith("{")
    ? text
    : text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).pop();
  const msg = JSON.parse(json);
  if (msg.error) throw new Error(msg.error.message);
  return msg.result;
}

async function tool(name, args) {
  const result = await mcp("tools/call", { name, arguments: args });
  const text = result?.content?.[0]?.text ?? "";
  if (result?.isError) throw new Error(text);
  return text ? JSON.parse(text) : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wakeServer() {
  process.stdout.write("Waking the server (free tier can take up to a minute)... ");
  for (let i = 0; i < 12; i++) {
    try {
      const res = await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) { console.log("awake."); return; }
    } catch { /* still starting */ }
    await sleep(5000);
  }
  throw new Error("Server did not wake up. Open it in the browser and try again.");
}

async function main() {
  await wakeServer();

  await mcp("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "seed-script", version: "1.0.0" },
  });

  console.log(`\nAdding ${MEMORIES.length} memories for ${USER_ID}:`);
  let ok = 0;
  for (const m of MEMORIES) {
    try {
      await tool("memory_store", { content: m.content, userId: USER_ID, tags: m.tags });
      console.log(`  OK    ${m.content}`);
      ok++;
    } catch (err) {
      console.log(`  FAIL  ${m.content}\n        ${err.message}`);
    }
    await sleep(600); // stay well under the 30-requests-per-10-seconds limit
  }

  console.log("\nAdding one document:");
  try {
    await tool("document_ingest", { title: DOCUMENT.title, content: DOCUMENT.content, userId: USER_ID });
    console.log(`  OK    ${DOCUMENT.title}`);
  } catch (err) {
    console.log(`  FAIL  ${DOCUMENT.title}\n        ${err.message}`);
  }

  console.log("\nTrying a few searches by meaning:");
  for (const query of CHECKS) {
    await sleep(600);
    try {
      const results = await tool("memory_search", { query, userId: USER_ID, topK: 1 });
      const top = results?.[0];
      console.log(`  "${query}"\n     -> ${top ? `${top.content}  (${Math.round(top.score * 100)}% match)` : "no result"}`);
    } catch (err) {
      console.log(`  "${query}" FAILED: ${err.message}`);
    }
  }

  console.log(`\nDone: ${ok}/${MEMORIES.length} memories added. Open your dashboard's Memories, Search and Monitor pages to see them.`);
}

main().catch((err) => {
  console.error(`\nStopped: ${err.message}`);
  process.exit(1);
});
