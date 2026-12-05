import { serve } from "@hono/node-server";
import { env } from "./lib/env.js";
import { logger } from "./lib/logger.js";
import { createApp } from "./app.js";

const app = createApp();

serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  logger.info(`ContextVault MCP server listening on port ${info.port}`);
});
