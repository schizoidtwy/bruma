import { defineConfig } from "vitest/config";
import { readAppVersion } from "./scripts/vite-plugin-bruma-version.mjs";

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
  },
  test: {
    globals: true,
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
