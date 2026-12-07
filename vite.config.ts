import { defineConfig } from "vite";
import { brumaServiceWorkerVersion, readAppVersion } from "./scripts/vite-plugin-bruma-version.mjs";

const APP_VERSION = readAppVersion();

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [brumaServiceWorkerVersion(APP_VERSION)],
  server: {
    host: true,
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: true,
    port: 4173,
    strictPort: false,
  },
  worker: {
    format: "es",
  },
  build: {
    target: "es2022",
    minify: "esbuild",
    sourcemap: false,
    cssMinify: true,
    assetsInlineLimit: 4096,
    rollupOptions: {
      output: {
        manualChunks: undefined,
      },
    },
  },
});
