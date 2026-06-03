/**
 * Extract the passive tree data from PoB's Lua tree data into the web app's
 * runtime tree.json.
 *
 * The renderer (packages/web/src/components/PassiveTree/) consumes a JSON
 * serialization of the Lua table returned by
 *   vendor/PathOfBuilding-PoE2/src/TreeData/<version>/tree.lua
 * plus four computed top-level bounds fields (min_x/max_x/min_y/max_y).
 *
 * Everything is done inside the WASM Lua VM using PoB's own dkjson, so the
 * tree-data body is byte-for-byte identical to the legacy hand-generated
 * tree.json (dkjson sorts object keys and emits [] for empty tables).
 *
 * The four top-level min_x/max_x/min_y/max_y fields are recomputed here from
 * actual node positions (same orbit math as tree-processor.ts, excluding
 * ascendancy clusters). NOTE: these differ from the legacy file's values,
 * whose original derivation was lost with the original generator script and
 * did not match this tree's geometry. They are unused by the renderer, which
 * computes its own bounds at runtime, so the values are informational only.
 *
 * Usage:  node packages/pob-data/extract-tree.mjs [version]
 *         (defaults to latestTreeVersion from GameVersions.lua, e.g. 0_5)
 */
import { readFileSync, writeFileSync, unlinkSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pobRoot = join(__dirname, "..", "..", "vendor", "PathOfBuilding-PoE2");
const luaWasmDir = join(__dirname, "..", "lua-wasm", "dist");
const outPath = join(__dirname, "..", "web", "public", "data", "tree.json");

// 1. Determine tree version --------------------------------------------------
function detectLatestVersion() {
  const gv = readFileSync(join(pobRoot, "src", "GameVersions.lua"), "utf-8");
  const m = gv.match(/treeVersionList\s*=\s*\{([^}]*)\}/);
  if (!m) throw new Error("Could not parse treeVersionList from GameVersions.lua");
  const versions = [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]);
  if (!versions.length) throw new Error("treeVersionList is empty");
  return versions[versions.length - 1];
}

const arg = process.argv[2];
// Allow passing an explicit tree.lua path (handy for diffing old versions).
const explicitPath = arg && arg.endsWith(".lua") ? arg : null;
const version = explicitPath ? "(explicit)" : (arg || detectLatestVersion());
const treeLuaPath = explicitPath || join(pobRoot, "src", "TreeData", version, "tree.lua");
console.log(`Extracting tree version ${version}`);
console.log(`  source: ${treeLuaPath}`);

// 2. Boot the WASM Lua VM ----------------------------------------------------
const wasmBinary = readFileSync(join(luaWasmDir, "lua.wasm"));
let mjsCode = readFileSync(join(luaWasmDir, "lua.mjs"), "utf8");
mjsCode = mjsCode.replace(/ENVIRONMENT_IS_WEB\s*=\s*[^;]+/, "ENVIRONMENT_IS_WEB = false");
mjsCode = mjsCode.replace(/ENVIRONMENT_IS_WORKER\s*=\s*[^;]+/, "ENVIRONMENT_IS_WORKER = false");
mjsCode = mjsCode.replace(/ENVIRONMENT_IS_NODE\s*=\s*[^;]+/, "ENVIRONMENT_IS_NODE = true");
const tmpPath = join(luaWasmDir, "_extract_tree.mjs");
writeFileSync(tmpPath, mjsCode);

// dkjson blocks globals via `local _ENV = nil` but forgets to capture
// table.sort (used by sortedkeys during encode) — patch it so encode works
// under strict Lua 5.2 in the WASM VM.
let dkjson = readFileSync(join(pobRoot, "runtime", "lua", "dkjson.lua"), "utf-8");
dkjson = dkjson.replace(
  "local _ENV = nil -- blocking globals in Lua 5.2",
  "local _tsort = table.sort\nlocal _ENV = nil -- blocking globals in Lua 5.2"
).replace("table.sort(keys,", "_tsort(keys,");

try {
  const { default: createModule } = await import(tmpPath);
  const Module = await createModule({ wasmBinary });
  const FS = Module.FS;
  const bridge_init = Module.cwrap("bridge_init", "number", []);
  const bridge_exec = Module.cwrap("bridge_exec", "string", ["string"]);

  bridge_init();

  function mkdirp(path) {
    const parts = path.split("/").filter(Boolean);
    let c = "";
    for (const p of parts) { c += "/" + p; try { FS.mkdir(c); } catch {} }
  }

  mkdirp("/lua");
  FS.writeFile("/lua/dkjson.lua", dkjson);
  FS.writeFile("/tree.lua", readFileSync(treeLuaPath, "utf-8"));

  // Load the tree, compute bounds (mirrors tree-processor.ts calcNodePos,
  // excluding ascendancy clusters), then dkjson-encode the whole table.
  const err = bridge_exec(`
    package.path = "/lua/?.lua;" .. package.path
    local dkjson = require("dkjson")
    local ok, tree = pcall(dofile, "/tree.lua")
    if not ok then error("failed to load tree.lua: " .. tostring(tree)) end

    local c = tree.constants
    local orbitRadii = c.orbitRadii
    local skillsPerOrbit = c.skillsPerOrbit
    local anglesByOrbit = c.orbitAnglesByOrbit
    local minX, minY, maxX, maxY = math.huge, math.huge, -math.huge, -math.huge
    for _, node in pairs(tree.nodes) do
      if not node.ascendancyName and node.group and node.orbit and node.orbitIndex then
        local group = tree.groups[node.group]
        if group then
          -- Lua arrays are 1-based; orbit/orbitIndex are 0-based in the data.
          local radius = orbitRadii[node.orbit + 1] or 0
          local x, y
          if radius == 0 then
            x, y = group.x, group.y
          else
            local angle
            local angles = anglesByOrbit and anglesByOrbit[node.orbit + 1]
            if angles then
              angle = angles[node.orbitIndex + 1] or 0
            else
              angle = (2 * math.pi * node.orbitIndex) / (skillsPerOrbit[node.orbit + 1] or 1)
            end
            x = group.x + radius * math.sin(angle)
            y = group.y - radius * math.cos(angle)
          end
          if x < minX then minX = x end
          if x > maxX then maxX = x end
          if y < minY then minY = y end
          if y > maxY then maxY = y end
        end
      end
    end
    tree.min_x = minX
    tree.max_x = maxX
    tree.min_y = minY
    tree.max_y = maxY

    local s = dkjson.encode(tree)
    local f = io.open("/tree.json", "w")
    f:write(s)
    f:close()
    print(string.format("bounds x[%g, %g] y[%g, %g]", minX, maxX, minY, maxY))
  `);
  if (err) { console.error("Lua encode failed:", err); process.exit(1); }

  const raw = FS.readFile("/tree.json", { encoding: "utf8" });
  writeFileSync(outPath, raw);

  const sizeMB = (Buffer.byteLength(raw) / 1024 / 1024).toFixed(2);
  console.log(`Done: ${outPath} (${sizeMB}MB)`);
} finally {
  try { unlinkSync(tmpPath); } catch {}
}
