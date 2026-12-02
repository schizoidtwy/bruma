#!/usr/bin/env node
/**
 * Reports raw and gzipped sizes of the production build in dist/.
 * Separates App Code (JS/CSS/HTML/Worker/SW/Manifest/SVG) from binary PNG icons
 * and enforces an optional `--max-gzip-kb <N>` budget gate for CI.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const distDir = path.resolve(process.cwd(), "dist");
if (!fs.existsSync(distDir)) {
  console.error("dist/ not found. Run `npm run build` first.");
  process.exit(1);
}

let maxGzipKb = null;
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--max-gzip-kb" && process.argv[i + 1]) {
    maxGzipKb = Number(process.argv[++i]);
  }
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

let codeRaw = 0;
let codeGzip = 0;
let iconsRaw = 0;
const rows = [];

for (const file of walk(distDir)) {
  const rel = path.relative(distDir, file).replace(/\\/g, "/");
  const data = fs.readFileSync(file);
  const isPng = rel.endsWith(".png");
  const gz = isPng ? data : zlib.gzipSync(data, { level: 9 });

  if (isPng) {
    iconsRaw += data.length;
  } else {
    codeRaw += data.length;
    codeGzip += gz.length;
  }

  rows.push({
    file: rel,
    kind: isPng ? "icon-png" : "app-code",
    rawKB: (data.length / 1024).toFixed(2),
    gzipKB: (gz.length / 1024).toFixed(2),
  });
}

console.table(rows);
const codeGzipKb = codeGzip / 1024;
console.log(
  `APP CODE: ${(codeRaw / 1024).toFixed(2)} KB raw | ${codeGzipKb.toFixed(2)} KB gzip`
);
console.log(`PNG ICONS: ${(iconsRaw / 1024).toFixed(2)} KB`);

if (maxGzipKb !== null && Number.isFinite(maxGzipKb)) {
  if (codeGzipKb > maxGzipKb) {
    console.error(
      `BUDGET EXCEEDED: App code gzip (${codeGzipKb.toFixed(2)} KB) > limit (${maxGzipKb} KB)`
    );
    process.exit(1);
  }
  console.log(`BUDGET OK: ${codeGzipKb.toFixed(2)} KB <= ${maxGzipKb} KB gzip`);
}
