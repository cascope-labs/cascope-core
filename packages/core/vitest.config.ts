import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/anvil.setup.ts"],
    testTimeout: 90_000,
    hookTimeout: 300_000,
  },
});
