/**
 * The PoB engine in Node, on the same WASM, shims and Lua wrapper as the site: both are read
 * out of packages/web/src/worker, so there is one copy of them.
 */
import { readFileSync } from "fs";
import { inflateSync } from "zlib";
import { fileURLToPath } from "url";

const web = fileURLToPath(new URL("../packages/web/", import.meta.url));

/** The value of a template literal `const NAME = `...`` in a source file. */
function literal(source, name) {
  const at = source.indexOf(`const ${name} = \``);
  if (at < 0) throw new Error(`${name} not found`);
  const from = source.indexOf("`", at);
  let to = from + 1;
  while (source[to] !== "`") to += source[to] === "\\" ? 2 : 1;
  const text = source.slice(from, to + 1);
  if (text.includes("${")) throw new Error(`${name} has a substitution`);
  return new Function("return " + text)();
}

function patched(path, text) {
  // the two patches of calc-worker.ts loadPobFiles
  if (path === "runtime/lua/dkjson.lua")
    return text.replace("local concat = table.concat", "local concat = table.concat\nlocal sort = table.sort").replace(/table\.sort\(/g, "sort(");
  if (path === "src/Modules/CalcDefence.lua")
    return text.replace(
      'local lifeProtected = output["FrostShieldLife"] / (output["FrostShieldDamageMitigation"] / 100) * (1 - output["FrostShieldDamageMitigation"] / 100)',
      'local lifeProtected = (output["FrostShieldDamageMitigation"] or 0) > 0 and (output["FrostShieldLife"] / (output["FrostShieldDamageMitigation"] / 100) * (1 - output["FrostShieldDamageMitigation"] / 100)) or 0');
  return text;
}

export async function boot({ log = () => {} } = {}) {
  const createModule = (await import(web + "wasm/lua.mjs")).default;
  const Module = await createModule({ wasmBinary: readFileSync(web + "wasm/lua.wasm"), print: log, printErr: log });
  const { FS } = Module;
  const run = Module.cwrap("bridge_exec", "string", ["string"]);
  const callJson = Module.cwrap("bridge_call_json", "string", ["string", "string"]);
  Module.cwrap("bridge_init", "number", [])();
  const exec = (lua) => { const e = run(lua); if (e) throw new Error(e); };

  const shims = readFileSync(web + "src/worker/lua-shims.ts", "utf-8");
  for (const s of ["JIT_SHIM", "BIT_SHIM", "GSUB_COMPAT_SHIM", "UTF8_SHIM"]) exec(literal(shims, s));
  const made = new Set();
  const mkdirp = (p) => { let c = ""; for (const s of p.split("/").filter(Boolean)) { c += "/" + s; if (!made.has(c)) { made.add(c); try { FS.mkdir(c); } catch {} } } };
  const { files } = JSON.parse(readFileSync(web + "public/data/pob-lua.json", "utf-8"));
  for (const [path, text] of Object.entries(files)) {
    const at = "/pob/" + path;
    mkdirp(at.slice(0, at.lastIndexOf("/")));
    FS.writeFile(at, patched(path, text));
  }
  mkdirp("/pob/user");
  exec('package.path = "/pob/runtime/lua/?.lua;/pob/runtime/lua/?/init.lua;" .. package.path');
  FS.chdir("/pob/src");
  exec(literal(readFileSync(web + "src/worker/calc-worker.ts", "utf-8"), "HEADLESS_WRAPPER"));

  /** Calls a global Lua function that takes and returns JSON. */
  const call = (name, arg = {}) => {
    const text = callJson(name, JSON.stringify(arg));
    let r;
    try { r = JSON.parse(text); } catch { throw new Error(`${name}: ${text}`); }
    if (r && r.error) throw new Error(`${name}: ${r.error}`);
    return r;
  };
  return { exec, call, version: (files["src/manifest.xml"].match(/<Version number="([^"]+)"/) || [])[1] };
}

/** A PoB XML out of what a file holds: XML, a share code, or null (a character JSON). */
export function xmlOf(text) {
  const t = text.trim();
  if (t.startsWith("<")) return t;
  if (t.startsWith("{")) return null;
  return inflateSync(Buffer.from(t.replace(/-/g, "+").replace(/_/g, "/"), "base64")).toString("utf8");
}
