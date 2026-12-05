import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    // All files share one Redis database, so run them one at a time.
    fileParallelism: false,
    testTimeout: 15000,
  },
});
