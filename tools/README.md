# PoB on the command line

`pob.mjs` runs the site's PoB engine (same WASM, data and Lua wrapper) in Node: a character's numbers, and what a change does to them. About 9 s to start, 1.5 s for each variant.

```bash
poe chars NAME > /tmp/h.json                       # ~/projects/poe-tools; a PoB XML or share code works too
node tools/pob.mjs /tmp/h.json --skill Cyclone          # the numbers
node tools/pob.mjs /tmp/h.json changes.json             # what each variant changes: [before, after, percent]
node tools/pob.mjs /tmp/h.json --skill Cyclone --top 15 --points 4 --by TotalEHP   # notables worth walking to, best per point first
```

`--config enemyIsBoss=Pinnacle,...` sets PoB's configuration, `--part "Blood-Enhanced"` the part of a skill, `--stats A,B` shows more of PoB's outputs, `--verbose` its log.

```json
{ "skill": "Cyclone",
  "base": { },
  "variants": [
    { "name": "gloves", "equip": { "Gloves": "Rarity: RARE\nOblivion Knuckle\nOrnate Gauntlets\nImplicits: 0\n+137 to maximum Life" } },
    { "name": "quality", "gems": [ { "do": "set", "skill": "Cyclone", "quality": 40 } ],
      "passives": { "remove": ["Integrated Efficiency"], "add": ["Advanced Thaumaturgy"] } } ] }
```

`equip`, `unequip`, `gems`, `passives` and `custom` are written as for the PoEtry API (`~/projects/poetry/api/README.md`), items also as a trade listing's JSON; `config` is `{ option: value }`. Differences: a passive is added **with the way to it** (the notes say which nodes and how many points), an item text wants `Implicits: N`.

Defences are reliable. Damage is an average that assumes PoB's configuration: compare variants with it, and use the simulator for combos, triggers and minions.
