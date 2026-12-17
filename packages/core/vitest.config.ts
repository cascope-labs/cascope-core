import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/anvil.setup.ts"],
    testTimeout: 30_000,
  },
});
