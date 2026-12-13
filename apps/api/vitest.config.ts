import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@prisma/client": fileURLToPath(
        new URL("./test/prisma-client.stub.ts", import.meta.url),
      ),
    },
  },
  test: {
    globals: true,
    environment: "node",
    testTimeout: 15000,
  },
});
