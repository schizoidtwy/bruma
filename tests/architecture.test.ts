/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

/**
 * Executable version of the dependency rules in docs/ARCHITECTURE.md §3.
 * Fails the suite whenever a layer imports something it must not, or when
 * src/core/ / src/controller/ touch a browser global (breaking Node tests and native portability).
 * Uses Vite's import.meta.glob (raw) so no @types/node dev dependency is needed.
 */

const RAW = import.meta.glob("../src/**/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** "../src/core/types.ts" -> "core/types.ts" */
const SOURCES: ReadonlyMap<string, string> = new Map(
  Object.entries(RAW).map(([k, v]) => [k.replace(/^\.\.\/src\//, ""), v])
);

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function dirOf(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}

type Layer = "core" | "workers" | "audio" | "platform" | "controller" | "debug" | "ui" | "root";

interface ImportRef {
  readonly from: string;
  readonly to: string;
  readonly typeOnly: boolean;
}

function layerOf(rel: string): Layer {
  const top = rel.split("/")[0] ?? "";
  if (rel === "app.ts" || rel === "main.ts" || rel === "version.ts") return "root";
  return top as Layer;
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const IMPORT_RE = /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/g;

function collectImports(): ImportRef[] {
  const refs: ImportRef[] = [];
  for (const [rel, raw] of SOURCES) {
    for (const m of stripComments(raw).matchAll(IMPORT_RE)) {
      const spec = m[3]!;
      const typeOnly = Boolean(m[2]);
      if (!spec.startsWith(".")) {
        refs.push({ from: rel, to: `npm:${spec}`, typeOnly });
        continue;
      }
      refs.push({ from: rel, to: normalize(`${dirOf(rel)}/${spec.split("?")[0]!}`), typeOnly });
    }
  }
  return refs;
}

/** Layers each layer may import at runtime (value imports). Own layer is always allowed. */
const ALLOWED_VALUE: Record<Layer, readonly Layer[]> = {
  core: [],
  workers: ["core"],
  audio: ["core"],
  platform: ["core"],
  controller: ["core"],
  debug: ["core"],
  ui: ["core", "debug"],
  root: ["core", "workers", "audio", "platform", "controller", "debug", "ui", "root"],
};

/** Extra layers allowed for `import type` only (erased at build time). */
const ALLOWED_TYPE_ONLY: Partial<Record<Layer, readonly Layer[]>> = {
  controller: ["audio", "workers"],
  ui: ["root", "controller"],
};

const BROWSER_GLOBALS =
  /\b(window|document|navigator|localStorage|sessionStorage|AudioContext|OfflineAudioContext|HTMLAudioElement|HTMLElement|MediaMetadata|requestAnimationFrame|matchMedia)\b/;

describe("architecture: layer dependency rules (docs/ARCHITECTURE.md §3)", () => {
  const refs = collectImports();

  it("finds the source tree", () => {
    expect(refs.length).toBeGreaterThan(20);
  });

  it("has zero runtime npm imports in src/ (zero-bloat invariant)", () => {
    const npm = refs.filter((r) => r.to.startsWith("npm:") && !r.typeOnly);
    expect(npm).toEqual([]);
  });

  it("respects allowed layer edges", () => {
    const violations: string[] = [];
    for (const r of refs) {
      if (r.to.startsWith("npm:")) continue;
      const fromLayer = layerOf(r.from);
      const toLayer = layerOf(r.to);
      if (fromLayer === toLayer) continue;
      const allowed =
        ALLOWED_VALUE[fromLayer].includes(toLayer) ||
        (r.typeOnly && (ALLOWED_TYPE_ONLY[fromLayer] ?? []).includes(toLayer));
      if (!allowed) {
        violations.push(`${r.from} -> ${r.to}${r.typeOnly ? " (type)" : ""}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps src/core/ and src/controller/ free of browser globals", () => {
    const offenders: string[] = [];
    for (const [rel, raw] of SOURCES) {
      const layer = layerOf(rel);
      if (layer !== "core" && layer !== "controller") continue;
      const lines = stripComments(raw)
        .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')
        .split("\n");
      lines.forEach((line, i) => {
        const m = BROWSER_GLOBALS.exec(line);
        if (m) offenders.push(`${rel}:${i + 1} uses ${m[1]}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("never imports AudioWorklet anywhere (invariant #2)", () => {
    const hits = [...SOURCES]
      .filter(([, raw]) => /\baudioWorklet\b|\bAudioWorkletNode\b/.test(stripComments(raw)))
      .map(([rel]) => rel);
    expect(hits).toEqual([]);
  });
});
