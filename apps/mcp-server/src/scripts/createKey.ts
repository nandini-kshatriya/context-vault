/**
 * Create an API key from the command line (works against any environment,
 * including production, because it talks to Redis directly).
 *
 *   pnpm --filter @contextvault/mcp-server key:create -- --user alice
 *   pnpm --filter @contextvault/mcp-server key:create -- --user ops --admin
 *
 * The raw key is printed once. Only its SHA-256 hash is stored.
 */
import { generateApiKey } from "../lib/apiKeys.js";

const args = process.argv.slice(2);
const userIdx = args.indexOf("--user");
const userId = userIdx >= 0 ? args[userIdx + 1] : undefined;
const role = args.includes("--admin") ? "admin" : "user";

if (!userId) {
  console.error("Usage: key:create -- --user <userId> [--admin]");
  process.exit(1);
}

const key = await generateApiKey(userId, role);
console.log(`API key for ${userId} (${role}), shown once:\n${key}`);
process.exit(0);
