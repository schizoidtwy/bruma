/**
 * App version, injected at build/test time from package.json (single source of truth)
 * via `define.__APP_VERSION__` in vite.config.ts and vitest.config.ts.
 */
declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string =
  typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0-dev";
