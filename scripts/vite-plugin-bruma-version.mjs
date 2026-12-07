/**
 * Single source of truth for Bruma's version: package.json.
 *
 * - `readAppVersion()` feeds Vite/Vitest `define.__APP_VERSION__` (see src/version.ts).
 * - `brumaServiceWorkerVersion()` rewrites dist/sw.js after the build:
 *     `__BRUMA_BUILD_ID__`  -> `<version>-<hash of emitted file names>` (new cache name on every
 *                              deploy that changes code, which also triggers the update banner)
 *     `/*__BRUMA_ASSETS__*\/` -> hashed JS/CSS/worker assets, so the app is fully precached
 *                              (offline-ready) on the first secure visit, not only the second.
 * In dev, public/sw.js is served untouched and the placeholders are harmless literals.
 */
import fs from "node:fs";
import path from "node:path";

export function readAppVersion(root = process.cwd()) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  return String(pkg.version);
}

/** FNV-1a 32-bit, hex. Enough to tell builds apart; no crypto needed. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function brumaServiceWorkerVersion(version) {
  let outDir = "dist";
  let assetFiles = [];

  return {
    name: "bruma-sw-version",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      assetFiles = Object.keys(bundle)
        .filter((f) => /\.(js|css)$/.test(f))
        .sort();
    },
    closeBundle() {
      const swPath = path.join(outDir, "sw.js");
      if (!fs.existsSync(swPath)) {
        this.warn("dist/sw.js not found; skipping version injection");
        return;
      }
      const buildId = `${version}-${fnv1a(assetFiles.join("|"))}`;
      const assets = assetFiles.map((f) => JSON.stringify(`./${f}`)).join(", ");
      let sw = fs.readFileSync(swPath, "utf8");
      if (!sw.includes("__BRUMA_BUILD_ID__") || !sw.includes("/*__BRUMA_ASSETS__*/")) {
        this.error("public/sw.js is missing __BRUMA_BUILD_ID__ or /*__BRUMA_ASSETS__*/ placeholders");
      }
      sw = sw.replaceAll("__BRUMA_BUILD_ID__", buildId).replace("/*__BRUMA_ASSETS__*/", assets);
      fs.writeFileSync(swPath, sw);
      console.log(`[bruma] sw.js cache = bruma-shell-${buildId} (+${assetFiles.length} precached assets)`);
    },
  };
}
