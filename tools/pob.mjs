#!/usr/bin/env node
/**
 * Path of Building's numbers for a character on the command line, with changes compared.
 * Usage and the format of the changes: README.md beside this file.
 */
import { readFileSync } from "fs";
import { boot, xmlOf } from "./engine.mjs";

const args = process.argv.slice(2);
const options = {}, files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) options[args[i].slice(2)] = args[i + 1] === undefined || args[i + 1].startsWith("--") ? true : args[++i];
  else files.push(args[i]);
}
const known = ["skill", "part", "config", "top", "points", "by", "verbose", "stats"];
const wrong = Object.keys(options).filter((k) => !known.includes(k));
if (!files.length || files.length > 2 || wrong.length) {
  if (wrong.length) console.error("unknown option: --" + wrong.join(", --"));
  console.error("usage: pob.mjs BUILD [CHANGES.json] [--skill NAME] [--part N|NAME] [--config k=v,k=v] [--stats a,b]\n       pob.mjs BUILD --top N [--points P] [--by STAT] [--skill NAME]\nBUILD: a character's JSON (poe chars NAME), a PoB XML or a share code; - reads stdin");
  process.exit(1);
}
const read = (f) => readFileSync(f === "-" ? 0 : f, "utf-8");

const LUA = String.raw`
local dkjson = require("dkjson")
local function lower(s) return (tostring(s or ""):lower()) end
local function frame()
  build.modFlag = true; build.buildFlag = true
  local ok, err = pcall(runCallback, "OnFrame")
  if not ok then error("PoB could not calculate this: " .. tostring(err), 0) end
end
local function answer(f)
  return function(text)
    local ok, r = pcall(f, dkjson.decode(text))
    return dkjson.encode(ok and r or { error = tostring(r) })
  end
end
local function groupOf(skill)
  local names = {}
  for i, g in ipairs(build.skillsTab.socketGroupList) do
    for k, gem in ipairs(g.gemList or {}) do
      if gem.gemData and not gem.gemData.grantedEffect.support then
        if lower(gem.nameSpec) == lower(skill) then return i, g, k end
        names[#names+1] = gem.nameSpec
      end
    end
  end
  error("no skill \"" .. tostring(skill) .. "\"; there is: " .. table.concat(names, ", "), 0)
end
local function gemIndex(g, name)
  for k, gem in ipairs(g.gemList) do if lower(gem.nameSpec) == lower(name) then return k end end
  error("\"" .. tostring(name) .. "\" is not in the group", 0)
end
local function gemData(name, support)
  for id, gem in pairs(build.data.gems) do
    if lower(gem.name) == lower(name) and (support == nil or (gem.grantedEffect.support or false) == support) then return id, gem end
  end
  error("no gem \"" .. tostring(name) .. "\"", 0)
end
local function nodeOf(what, alloc)
  if type(what) == "number" then return build.spec.nodes[what] or error("no passive " .. what, 0) end
  local hits, ids = {}, {}
  for id, n in pairs(build.spec.nodes) do
    if lower(n.dn) == lower(what) and (n.alloc or false) == alloc and (alloc or n.path) then hits[#hits+1] = n; ids[#ids+1] = id end
  end
  if #hits == 1 then return hits[1] end
  if #hits == 0 then error("no passive \"" .. what .. "\" to " .. (alloc and "remove" or "add"), 0) end
  error("several passives are \"" .. what .. "\", say which by id: " .. table.concat(ids, ", "), 0)
end

function toolConfig(j)
  return answer(function(a)
    local set = build.configTab.configSets[build.configTab.activeConfigSetId]
    local vars = build.data and LoadModule("Modules/ConfigOptions") or {}
    for k, v in pairs(a) do
      local found = false
      for _, o in ipairs(vars) do if o.var == k then found = true end end
      if not found then error("no configuration \"" .. k .. "\"", 0) end
      set.input[k] = v
    end
    build.configTab:BuildModList()
    frame()
    return { ok = true }
  end)(j)
end

function toolChange(j)
  return answer(function(a)
    for k in pairs(a) do
      if not ({ name = 1, equip = 1, unequip = 1, gems = 1, passives = 1, custom = 1, config = 1 })[k] then error("unknown change: " .. k, 0) end
    end
    local notes = {}
    for _, slotName in ipairs(a.unequip or {}) do
      local slot = build.itemsTab.slots[slotName] or error("no slot \"" .. slotName .. "\"", 0)
      slot:SetSelItemId(0)
    end
    for slotName, it in pairs(a.equip or {}) do
      local slot = build.itemsTab.slots[slotName] or error("no slot \"" .. slotName .. "\"", 0)
      if type(it) == "table" then
        -- (a listing has its rune lines as descriptions, PoB's import wants plain text)
        for i, line in ipairs(it.runeMods or {}) do
          if type(line) == "table" then it.runeMods[i] = line.description end
        end
        local was = slot.selItemId
        build.importTab:ImportItem(it, slotName)
        if slot.selItemId == was then error("PoB could not read the item for " .. slotName, 0) end
      else
        local item = new("Item"):Item(it)
        if not item.base then error("PoB does not know the base of the item for " .. slotName, 0) end
        for _, l in ipairs(item.explicitModLines or {}) do if l.extra then notes[#notes+1] = "not read by PoB: " .. l.line end end
        build.itemsTab:AddItem(item, true)
        slot:SetSelItemId(item.id)
      end
    end
    build.itemsTab:PopulateSlots()
    for _, e in ipairs(a.gems or {}) do
      local tab = build.skillsTab
      if e["do"] == "new" then
        local id, gem = gemData(e.gem, false)
        local g = { label = "", enabled = true, gemList = {} }
        g.gemList[1] = { nameSpec = gem.name, gemId = id, level = e.level or 1, quality = e.quality or 0, enabled = true, enableGlobal1 = true, enableGlobal2 = true, count = 1 }
        table.insert(tab.socketGroupList, g)
        tab:ProcessSocketGroup(g)
      else
        local _, g = groupOf(e.skill)
        if e["do"] == "add" then
          local id, gem = gemData(e.gem, true)
          g.gemList[#g.gemList+1] = { nameSpec = gem.name, gemId = id, level = e.level or 1, quality = e.quality or 0, enabled = true, enableGlobal1 = true, enableGlobal2 = true, count = 1 }
        elseif e["do"] == "remove" then table.remove(g.gemList, gemIndex(g, e.gem))
        elseif e["do"] == "swap" then
          local x = g.gemList[gemIndex(g, e.gem)]
          local id, gem = gemData(e["with"], true)
          x.gemId = id; x.nameSpec = gem.name; x.skillId = nil
        elseif e["do"] == "set" then
          local x = g.gemList[gemIndex(g, e.gem or e.skill)]
          x.level = e.level or x.level; x.quality = e.quality or x.quality
        else error("\"do\" is add, remove, swap, set or new", 0) end
        tab:ProcessSocketGroup(g)
      end
    end
    local p = a.passives or {}
    for _, x in ipairs(p.remove or {}) do
      local n = nodeOf(x, true)
      if #n.depends > 1 then notes[#notes+1] = "removing " .. n.dn .. " also cuts off " .. (#n.depends - 1) .. " more" end
      build.spec:DeallocNode(n)
    end
    for _, x in ipairs(p.add or {}) do
      local n = nodeOf(x, false)
      if not n.path then error("no way to " .. n.dn, 0) end
      local way = {}
      for _, x in ipairs(n.path) do if x ~= n then way[#way+1] = x.dn end end
      notes[#notes+1] = n.dn .. ": " .. #n.path .. " points" .. (#way > 0 and ", by way of " .. table.concat(way, ", ") or "")
      build.spec:AllocNode(n)
    end
    if a.custom then
      local set = build.configTab.configSets[build.configTab.activeConfigSetId]
      set.input.customMods = (set.input.customMods and set.input.customMods .. "\n" or "") .. table.concat(a.custom, "\n")
      build.configTab:BuildModList()
    end
    frame()
    return { notes = notes }
  end)(j)
end

function toolSkill(j)
  return answer(function(a)
    local i, g, k = groupOf(a.skill)
    build.mainSocketGroup = i
    local active = 0
    for n, s in ipairs(g.displaySkillList or {}) do if lower(s.activeEffect.grantedEffect.name) == lower(a.skill) then active = n end end
    if active > 0 then g.mainActiveSkill = active end
    if a.weaponSet ~= nil then build.itemsTab.activeItemSet.weaponSet = a.weaponSet end
    frame()
    holdMainSkillsWeapons()
    return { ok = true }
  end)(j)
end

function toolStats(j)
  return answer(function(a)
    local out, seen = {}, {}
    local o = build.calcsTab.mainOutput
    for k, v in pairs(o) do if type(v) == "number" and v == v and v < math.huge and v > -math.huge then out[k] = v end end
    if type(o.Minion) == "table" then for _, k in ipairs({ "TotalDPS", "CombinedDPS", "Life" }) do if type(o.Minion[k]) == "number" then out["Minion." .. k] = o.Minion[k] end end end
    local sk = build.calcsTab.mainEnv.player.mainSkill
    local parts = {}
    for i, s in ipairs(sk.activeEffect.grantedEffect.statSets or {}) do parts[i] = s.label or tostring(i) end
    local _, spent, asc = pcall(build.spec.CountAllocNodes, build.spec)
    return { stats = out, skill = sk.activeEffect.grantedEffect.name, parts = parts,
      weaponSet = build.calcsTab.mainEnv.weaponSet, weapon = (build.calcsTab.mainEnv.player.weaponData1 or {}).name, passives = spent, ascendancy = asc }
  end)(j)
end

function toolPart(j)
  return answer(function(a)
    local g = build.skillsTab.socketGroupList[build.mainSocketGroup]
    local s = g.displaySkillList[g.mainActiveSkill or 1]
    local sets, at = s.activeEffect.grantedEffect.statSets, tonumber(a.part)
    for i, x in ipairs(sets) do if lower(x.label) == lower(a.part) then at = i end end
    if not at or not sets[at] then error("no part \"" .. tostring(a.part) .. "\"", 0) end
    s.activeEffect.srcInstance.statSet = { index = at }
    if s.activeEffect.srcInstance.statSetMain then s.activeEffect.srcInstance.statSetMain.index = at end
    frame()
    return { ok = true }
  end)(j)
end

-- The passives worth walking to: every notable and keystone within so many points, with what
-- the whole way there changes.
function toolTop(j)
  return answer(function(a)
    local calc, base = build.calcsTab:GetMiscCalculator()
    local res = {}
    for id, n in pairs(build.spec.nodes) do
      if not n.alloc and n.path and #n.path <= a.points and (n.type == "Notable" or n.type == "Keystone") and not n.ascendancyName then
        local add = {}
        for _, x in ipairs(n.path) do add[x] = true end
        local ok, o = pcall(calc, { addNodes = add }, true)
        if ok then
          local function d(k) return (o[k] or 0) - (base[k] or 0) end
          res[#res+1] = { id = id, name = n.dn, points = #n.path, keystone = n.type == "Keystone" or nil, by = d(a.by), dps = d("CombinedDPS"), life = d("Life"), ehp = d("TotalEHP"), says = n.sd }
        end
      end
    end
    table.sort(res, function(x, y) return x.by / x.points > y.by / y.points end)
    local top = {}
    for i = 1, math.min(#res, a.top) do top[i] = res[i] end
    return { of = #res, base = { by = base[a.by], dps = base.CombinedDPS, life = base.Life, ehp = base.TotalEHP }, top = top }
  end)(j)
end
`;

const quiet = () => {};
// (what PoB prints comes through console.log)
const luaPrint = console.log;
console.log = options.verbose ? console.error : quiet;
const pob = await boot({ log: console.log });
pob.exec(LUA);

const text = read(files[0]);
let xml = xmlOf(text);
if (!xml) {
  pob.exec("newBuild()");
  xml = pob.call("pobWebImportCharacter", { charJson: text }).xml;
}
const value = (v) => (v === "true" ? true : v === "false" ? false : v !== "" && !isNaN(v) ? Number(v) : v);
const config = options.config ? Object.fromEntries(options.config.split(",").map((kv) => { const i = kv.indexOf("="); return [kv.slice(0, i), value(kv.slice(i + 1))]; })) : null;

let set = null;
function load(changes) {
  pob.call("pobWebLoadBuild", { xml });
  if (config) pob.call("toolConfig", config);
  const all = [...(file.base ? [file.base] : []), ...(changes ? [changes] : [])];
  const notes = all.flatMap((c) => { const { config: own, ...rest } = c; if (own) pob.call("toolConfig", own); return [].concat(pob.call("toolChange", rest).notes || []).filter((x) => typeof x === "string"); });
  if (skill) {
    pob.call("toolSkill", { skill, ...(set ? { weaponSet: set } : {}) });
    if (!set) {
      // the weapon set the skill is used with: the one it does more with
      const dps = (s) => { pob.call("toolSkill", { skill, weaponSet: s }); const r = pob.call("toolStats").stats; return Math.max(r.CombinedDPS || 0, r["Minion.TotalDPS"] || 0); };
      const [one, two] = [dps(1), dps(2)];
      pob.call("toolSkill", { skill, weaponSet: two > one ? 2 : 1 });
      set = pob.call("toolStats").weaponSet;
    }
    if (options.part) pob.call("toolPart", { part: options.part });
  }
  return { notes, ...pob.call("toolStats") };
}

const file = files[1] ? JSON.parse(read(files[1])) : {};
const skill = options.skill || file.skill;
const main = ["CombinedDPS", "TotalDPS", "AverageHit", "Speed", "CritChance", "CritMultiplier", "Minion.TotalDPS", "ManaCost", "Life", "Mana", "EnergyShield", "Ward", "Spirit", "SpiritReserved", "Armour", "Evasion", "PhysicalDamageReduction", "BlockChance",
  "FireResist", "ColdResist", "LightningResist", "ChaosResist", "FireResistOverCap", "ColdResistOverCap", "LightningResistOverCap", "TotalEHP", "PhysicalMaximumHitTaken", "FireMaximumHitTaken", "ColdMaximumHitTaken", "LightningMaximumHitTaken", "ChaosMaximumHitTaken", "LifeRegenRecovery", "StunThreshold", "EffectiveMovementSpeedMod", "Str", "Dex", "Int", "ReqStr", "ReqDex", "ReqInt",
  ...(options.stats ? options.stats.split(",") : [])];
const round = (v) => (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 1000) / 1000);

try {
  const base = load(null);
  const result = { pob: pob.version, skill: base.skill, parts: base.parts, weaponSet: base.weaponSet, weapon: base.weapon, passives: base.passives, ascendancy: base.ascendancy,
    base: Object.fromEntries(main.filter((k) => k in base.stats).map((k) => [k, round(base.stats[k])])) };
  if (options.top) {
    const by = options.by || "CombinedDPS";
    if (!(by in base.stats)) throw new Error(`no stat "${by}"`);
    Object.assign(result, pob.call("toolTop", { top: Number(options.top) || 15, points: Number(options.points) || 4, by }));
  }
  if (file.variants) result.variants = file.variants.map((v, i) => {
    const name = v.name || `variant ${i + 1}`;
    try {
      const now = load(v);
      const change = {};
      for (const k of main) {
        const [a, b] = [base.stats[k] || 0, now.stats[k] || 0];
        if (Math.abs(a - b) > 5e-4) change[k] = [round(a), round(b), ...(a && /DPS|Hit|EHP|Life$|Armour/.test(k) ? [`${b > a ? "+" : ""}${(100 * (b - a) / a).toFixed(1)}%`] : [])];
      }
      return { name, change, ...(now.notes.length ? { notes: now.notes } : {}) };
    } catch (e) { return { name, error: e.message }; }
  });
  luaPrint(JSON.stringify(result, null, 1).replace(/\[\n\s+([^\[\]{}]*?)\n\s+\]/g, (_, x) => "[" + x.replace(/\n\s+/g, " ") + "]"));
} catch (e) { console.error(e.message); process.exit(1); }
