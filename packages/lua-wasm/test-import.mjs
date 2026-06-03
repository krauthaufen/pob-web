import { readFileSync, writeFileSync, unlinkSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { inflate } from "pako";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webPkg = join(__dirname, "..", "web");
const pobBundle = join(webPkg, "public/data/pob-lua.json");

// Decode build code to XML
const buildCode = readFileSync(join(__dirname, "..", "..", "example"), "utf-8").trim();
const b64 = buildCode.replace(/-/g, "+").replace(/_/g, "/");
const binary = Buffer.from(b64, "base64");
const xml = inflate(binary, { to: "string" });
console.log("Build XML length:", xml.length);
console.log("First 200 chars:", xml.substring(0, 200));

// Load WASM
const wasmBinary = readFileSync(join(__dirname, "dist", "lua.wasm"));
const mjsPath = join(__dirname, "dist", "lua.mjs");
let mjsCode = readFileSync(mjsPath, "utf8");
mjsCode = mjsCode.replace(/ENVIRONMENT_IS_WEB\s*=\s*[^;]+/, "ENVIRONMENT_IS_WEB = false");
mjsCode = mjsCode.replace(/ENVIRONMENT_IS_WORKER\s*=\s*[^;]+/, "ENVIRONMENT_IS_WORKER = false");
mjsCode = mjsCode.replace(/ENVIRONMENT_IS_NODE\s*=\s*[^;]+/, "ENVIRONMENT_IS_NODE = true");
const tmpPath = join(__dirname, "dist", "_test_import.mjs");
writeFileSync(tmpPath, mjsCode);

try {
  const { default: createModule } = await import(tmpPath);
  const Module = await createModule({ wasmBinary });
  const FS = Module.FS;
  const bridge_init = Module.cwrap("bridge_init", "number", []);
  const bridge_exec = Module.cwrap("bridge_exec", "string", ["string"]);
  const bridge_call_json = Module.cwrap("bridge_call_json", "string", ["string", "string"]);

  bridge_init();

  // Shims
  bridge_exec(`
    jit = { opt = { start = function() end }, version = "pob-web" }
    arg = {}
    bit = {}
    bit.band = bit32.band; bit.bor = bit32.bor; bit.bxor = bit32.bxor
    bit.lshift = bit32.lshift; bit.rshift = bit32.rshift; bit.arshift = bit32.arshift
    bit.bnot = bit32.bnot
    function bit.tobit(x) x = x % 4294967296; if x >= 2147483648 then x = x - 4294967296 end; return x end
    function bit.bswap(x) x = bit32.band(x, 0xFFFFFFFF); local b0 = bit32.band(x, 0xFF); local b1 = bit32.band(bit32.rshift(x, 8), 0xFF); local b2 = bit32.band(bit32.rshift(x, 16), 0xFF); local b3 = bit32.band(bit32.rshift(x, 24), 0xFF); return bit.tobit(b0 * 16777216 + b1 * 65536 + b2 * 256 + b3) end
    function bit.tohex(x, n) n = n or 8; if n < 0 then return string.format("%0" .. (-n) .. "X", bit32.band(x, 0xFFFFFFFF)) end; return string.format("%0" .. n .. "x", bit32.band(x, 0xFFFFFFFF)) end
    function bit.rol(x, n) return bit32.lrotate(x, n) end
    function bit.ror(x, n) return bit32.rrotate(x, n) end
    do local u = {}; u.reverse = string.reverse; u.gsub = string.gsub; u.find = string.find; u.sub = string.sub; u.match = string.match; u.len = string.len; u.byte = string.byte; u.char = string.char; u.gmatch = string.gmatch; u.format = string.format; u.rep = string.rep; u.lower = string.lower; u.upper = string.upper
    function u.next(s, i, step) step = step or 1; if step > 0 then local p = i; for _ = 1, step do if p > #s then return nil end; p = p + 1 end; return p else local p = i; for _ = 1, -step do if p <= 0 then return nil end; p = p - 1 end; return p end end
    package.preload["lua-utf8"] = function() return u end end
  `);

  // Load files
  const bundle = JSON.parse(readFileSync(pobBundle, "utf-8"));
  function mkdirp(path) { const parts = path.split("/").filter(Boolean); let c = ""; for (const p of parts) { c += "/" + p; try { FS.mkdir(c); } catch {} } }
  for (const [path, content] of Object.entries(bundle.files)) {
    const fp = `/pob/${path}`;
    mkdirp(fp.substring(0, fp.lastIndexOf("/")));
    FS.writeFile(fp, content);
  }
  mkdirp("/pob/user");

  bridge_exec(`package.path = "/pob/runtime/lua/?.lua;/pob/runtime/lua/?/init.lua;" .. package.path`);
  FS.chdir("/pob/src");

  // Boot with patched HeadlessWrapper
  let hw = readFileSync(join(__dirname, "..", "..", "vendor/PathOfBuilding-PoE2/src/HeadlessWrapper.lua"), "utf-8").replace(/^#@\n/, "");
  hw = hw.replace(
    /runCallback\("OnFrame"\)[\s\S]*?build = mainObject\.main\.modes\["BUILD"\]/,
    `local ok, frameErr = pcall(runCallback, "OnFrame")
if not ok then print("OnFrame error (non-fatal): " .. tostring(frameErr)) end
if mainObject.promptMsg then print("PoB startup warning: " .. tostring(mainObject.promptMsg)); mainObject.promptMsg = nil end
build = mainObject.main.modes["BUILD"]`
  );

  console.log("\nBooting PoB...");
  let err = bridge_exec(hw);
  if (err) { console.error("Boot failed:", err); process.exit(1); }
  console.log("Boot OK");

  // Now try loading the build via bridge_call_json
  console.log("\nLoading build via pobWebLoadBuild...");

  // First define pobWebLoadBuild
  err = bridge_exec(`
    local dkjson = require("dkjson")
    function pobWebLoadBuild(jsonArg)
      local args = dkjson.decode(jsonArg)
      if not args or not args.xml then
        return dkjson.encode({ error = "missing xml field" })
      end
      -- SetMode
      local setOk, setErr = pcall(function()
        mainObject.main:SetMode("BUILD", false, args.name or "Imported Build", args.xml)
      end)
      if not setOk then
        return dkjson.encode({ error = "SetMode failed: " .. tostring(setErr) })
      end
      -- OnFrame (may error in calcs, that's OK)
      local frameOk, frameErr = pcall(runCallback, "OnFrame")
      if not frameOk then
        print("OnFrame after load (non-fatal): " .. tostring(frameErr))
      end
      if mainObject.promptMsg then
        print("PoB warning: " .. tostring(mainObject.promptMsg))
        mainObject.promptMsg = nil
      end
      -- Update build reference
      build = mainObject.main.modes["BUILD"]
      return dkjson.encode({ success = true })
    end
  `);
  if (err) { console.error("Define pobWebLoadBuild failed:", err); process.exit(1); }

  const result = bridge_call_json("pobWebLoadBuild", JSON.stringify({ xml, name: "Test Build" }));
  console.log("Result:", result);

  // Try getting stats
  err = bridge_exec(`
    local dkjson = require("dkjson")
    function pobWebGetStats(jsonArg)
      if not build or not build.calcsTab then
        return dkjson.encode({ error = "no build loaded" })
      end
      local output = build.calcsTab.mainOutput
      if not output then
        return dkjson.encode({ error = "no calc output" })
      end
      local stats = {}
      for _, key in ipairs({"TotalDPS","CombinedDPS","Life","EnergyShield","Mana","Armour","Evasion","FireResist","ColdResist","LightningResist","ChaosResist","CritChance","Speed"}) do
        if output[key] then stats[key] = output[key] end
      end
      return dkjson.encode(stats)
    end
  `);
  const statsResult = bridge_call_json("pobWebGetStats", "{}");
  console.log("Stats:", statsResult);

} finally {
  try { unlinkSync(tmpPath); } catch {}
}
