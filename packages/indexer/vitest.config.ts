import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@cascope/core": resolve(import.meta.dirname, "../core/src/index.ts") },
  },
  test: {
    // Indexer tests start their own anvil (they mine, revert and reorg it).
    testTimeout: 120_000,
    hookTimeout: 300_000,
  },
});
