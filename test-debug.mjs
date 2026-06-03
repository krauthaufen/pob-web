import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const logs = [];
  page.on('console', msg => logs.push(msg.text()));
  page.on('pageerror', err => console.log(`PAGE ERROR: ${err.message}`));

  await page.goto('http://localhost:5173', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => {
    const el = document.querySelector('span.text-green-400');
    return el && el.textContent === 'Ready';
  }, { timeout: 60000 });
  console.log('Engine ready');
  await page.waitForTimeout(12000);

  // Run Lua diagnostics via a second worker
  const diag = await page.evaluate(async () => {
    const w = new Worker(new URL('/src/worker/calc-worker.ts', window.location.origin), { type: 'module' });
    const results = [];
    const pending = new Map();
    let idCounter = 0;
    w.onmessage = e => {
      const { _id, ...resp } = e.data;
      if (resp.type === 'log') { results.push(`LOG: ${resp.message}`); return; }
      if (_id && pending.has(_id)) { pending.get(_id)(resp); pending.delete(_id); }
    };
    function send(msg) {
      const _id = String(++idCounter);
      return new Promise(res => { pending.set(_id, res); w.postMessage({ ...msg, _id }); });
    }

    await send({ type: 'init' });
    results.push('Init OK');

    // Load build from poe.ninja
    const ninjaResp = await fetch('/poe-ninja-api/poe2/api/profile/characters/krauthaufen-0194/wallensteinplatz/model/0');
    const ninjaData = await ninjaResp.json();
    const pobCode = ninjaData.charModel.pathOfBuildingExport;

    // Decode
    const b64 = pobCode.replace(/-/g, '+').replace(/_/g, '/');
    const binary = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const { inflate } = await import('https://cdn.jsdelivr.net/npm/pako@2.1.0/+esm');
    const xml = inflate(binary, { to: 'string' });
    results.push(`XML length: ${xml.length}`);

    // Load build
    const loadRes = await send({ type: 'loadBuild', xml });
    results.push(`Load: ${JSON.stringify(loadRes)}`);

    // Get stats
    const statsRes = await send({ type: 'getStats' });
    results.push(`Stats: ${JSON.stringify(statsRes)}`);

    // Get skills
    const skillsRes = await send({ type: 'getSkills' });
    results.push(`Skills: ${JSON.stringify(skillsRes).substring(0, 1000)}`);

    // Dump ALL mainOutput keys via exec
    const dumpRes = await send({ type: 'exec', code: `
      local dkjson = require("dkjson")
      if not build or not build.calcsTab or not build.calcsTab.mainOutput then
        print("NO MAIN OUTPUT")
        return
      end
      local output = build.calcsTab.mainOutput
      local keys = {}
      for k, v in pairs(output) do
        if type(v) == "number" and v ~= 0 then
          keys[#keys + 1] = k .. "=" .. tostring(v)
        end
      end
      table.sort(keys)
      print("MAIN OUTPUT KEYS: " .. table.concat(keys, ", "))
      -- Check specific DPS keys
      print("TotalDPS=" .. tostring(output.TotalDPS))
      print("CombinedDPS=" .. tostring(output.CombinedDPS))
      print("FullDPS=" .. tostring(output.FullDPS))
      print("Speed=" .. tostring(output.Speed))
      print("mainSocketGroup=" .. tostring(build.mainSocketGroup))
      -- Check active skill
      if build.calcsTab.mainEnv and build.calcsTab.mainEnv.player then
        local p = build.calcsTab.mainEnv.player
        print("mainSkill exists: " .. tostring(p.mainSkill ~= nil))
        if p.mainSkill then
          print("mainSkill.activeEffect: " .. tostring(p.mainSkill.activeEffect ~= nil))
          if p.mainSkill.activeEffect and p.mainSkill.activeEffect.grantedEffect then
            print("mainSkill name: " .. tostring(p.mainSkill.activeEffect.grantedEffect.name))
          end
        end
      end
    `});
    results.push(`Dump: ${JSON.stringify(dumpRes)}`);

    // Get the LOG messages that were printed
    w.terminate();
    return results;
  });

  console.log('\n=== DIAGNOSTICS ===');
  for (const d of diag) {
    console.log(d);
  }

  // Also get the relevant LOG lines from the diagnostics
  console.log('\n=== LOGS WITH MAIN OUTPUT ===');
  for (const l of logs) {
    if (l.includes('MAIN OUTPUT') || l.includes('TotalDPS') || l.includes('CombinedDPS') ||
        l.includes('FullDPS') || l.includes('mainSocket') || l.includes('mainSkill') ||
        l.includes('NO MAIN')) {
      console.log(l);
    }
  }

  await browser.close();
})();
