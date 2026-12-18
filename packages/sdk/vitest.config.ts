import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Test against core's source, so no build step is needed first.
    alias: {
      "@cascope/core": resolve(import.meta.dirname, "../core/src/index.ts"),
      "@cascope/api": resolve(import.meta.dirname, "../api/src/index.ts"),
      "@cascope/indexer": resolve(import.meta.dirname, "../indexer/src/index.ts"),
    },
  },
  test: {
    // Same local chain + fixtures as @cascope/core.
    globalSetup: ["../core/test/anvil.setup.ts"],
    testTimeout: 90_000,
    hookTimeout: 300_000,
  },
});
