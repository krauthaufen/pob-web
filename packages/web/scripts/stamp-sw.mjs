/**
 * Stamp dist/sw.js with a hash of the generated game data.
 *
 * Files under /data/ have stable names but mutable contents, so the service
 * worker keys its data cache on this hash. Without the stamp, DATA_VERSION
 * stays constant across deploys and clients serve stale game data forever
 * (that is the bug where new item base types never showed up).
 *
 * Run after `vite build`. Fails loudly rather than shipping an unstamped sw.js.
 */
import { createHash } from "crypto";
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = join(__dirname, "..", "dist");
const dataDir = join(distDir, "data");
const swPath = join(distDir, "sw.js");

if (!existsSync(swPath)) {
  console.error(`stamp-sw: ${swPath} not found — run vite build first.`);
  process.exit(1);
}

const hash = createHash("sha256");

// Hash the correctness-critical data files by content.
for (const f of ["pob-lua.json", "tree.json"]) {
  const p = join(dataDir, f);
  if (!existsSync(p)) {
    console.error(`stamp-sw: missing ${p} — did the data pipeline run?`);
    process.exit(1);
  }
  hash.update(readFileSync(p));
}

// Sprites are large; hashing every PNG would be slow, and they are always
// regenerated alongside the tree data. Name+size is enough to catch changes.
const spritesDir = join(dataDir, "sprites");
if (existsSync(spritesDir)) {
  for (const f of readdirSync(spritesDir).sort()) {
    hash.update(f);
    hash.update(String(statSync(join(spritesDir, f)).size));
  }
}

const version = hash.digest("hex").slice(0, 12);

const sw = readFileSync(swPath, "utf-8");
if (!sw.includes("__DATA_VERSION__")) {
  console.error("stamp-sw: placeholder __DATA_VERSION__ not found in sw.js (already stamped?).");
  process.exit(1);
}
writeFileSync(swPath, sw.replace("__DATA_VERSION__", version));

console.log(`stamp-sw: DATA_VERSION = ${version}`);
