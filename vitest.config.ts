import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { buildDefines } from "./scripts/fingerprint.mjs";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: buildDefines(fileURLToPath(new URL(".", import.meta.url))),
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // tests that render whole reports take over 5 s (the default limit) on the Windows build machine
    testTimeout: 30_000,
  },
});
