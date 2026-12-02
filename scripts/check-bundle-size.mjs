#!/usr/bin/env node
/**
 * Reports raw and gzipped sizes of the production build in dist/.
 * Keeps bundle bloat immediately visible to humans and agents.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const distDir = path.resolve(process.cwd(), "dist");
if (!fs.existsSync(distDir)) {
  console.error("dist/ not found. Run `npm run build` first.");
  process.exit(1);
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

let totalRaw = 0;
let totalGzip = 0;
const rows = [];

for (const file of walk(distDir)) {
  const data = fs.readFileSync(file);
  const gz = zlib.gzipSync(data, { level: 9 });
  totalRaw += data.length;
  totalGzip += gz.length;
  rows.push({
    file: path.relative(distDir, file).replace(/\\/g, "/"),
    rawKB: (data.length / 1024).toFixed(2),
    gzipKB: (gz.length / 1024).toFixed(2),
  });
}

console.table(rows);
console.log(
  `TOTAL: ${(totalRaw / 1024).toFixed(2)} KB raw | ${(totalGzip / 1024).toFixed(2)} KB gzip`
);
