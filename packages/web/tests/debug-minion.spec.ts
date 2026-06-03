import { test, expect } from "@playwright/test";
import { readFileSync } from "fs";

const BUILD_CODE = readFileSync("/tmp/build-eyoqagujex.txt", "utf8").trim();

test("minion build shows DPS", async ({ page }) => {
  test.setTimeout(90000);

  await page.goto("/");
  await page.waitForTimeout(2000);

  const textarea = page.locator("textarea").first();
  await textarea.fill(BUILD_CODE);
  const loadBtn = page.locator("button").filter({ hasText: /load|import/i }).first();
  await loadBtn.click();

  // Wait for build load
  await page.waitForTimeout(25000);

  // Click Skills tab
  await page.locator("button").filter({ hasText: "Skills" }).click();
  await page.waitForTimeout(1000);

  await page.screenshot({ path: "test-results/minion-skills.png" });

  // Get text from the page
  const bodyText = await page.evaluate(() => document.body.innerText);
  const lines = bodyText.split("\n").filter(l => l.trim()).slice(0, 50);
  console.log("\n=== Skills panel text ===");
  for (const l of lines) console.log(l);

  // Check selected skill in dropdown
  const selectedSkill = await page.locator("select").first().inputValue();
  const selectedText = await page.locator("select").first().locator("option:checked").textContent();
  console.log(`\nSelected skill index: ${selectedSkill}, text: ${selectedText}`);

  // Query gem counts from Lua
  const gemCounts = await page.evaluate(async () => {
    // @ts-ignore
    const client = window.__calcClient || window.calcClient;
    if (!client) return "no calc client found";
    const result = await client.exec(`
      local results = {}
      local skillsTab = build.skillsTab
      if skillsTab and skillsTab.socketGroupList then
        for i, group in ipairs(skillsTab.socketGroupList) do
          for j, gem in ipairs(group.gemList or {}) do
            local ge = gem.gemData and gem.gemData.grantedEffect
            local isSupport = ge and ge.support
            if not isSupport and gem.nameSpec then
              table.insert(results, gem.nameSpec .. ": count=" .. tostring(gem.count or "nil") .. ", enabled=" .. tostring(gem.enabled))
            end
          end
        end
      end
      return table.concat(results, "\\n")
    `);
    return result;
  });
  console.log("\n=== Gem counts ===");
  console.log(gemCounts);

  // Check for DPS display
  const hasDps = bodyText.match(/[\d,.]+[kKmM]?\s*DPS/);
  console.log(`\nDPS found: ${hasDps ? hasDps[0] : "none"}`);

  expect(hasDps).toBeTruthy();
});
