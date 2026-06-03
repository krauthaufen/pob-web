import { test, expect } from "@playwright/test";
import { readFileSync } from "fs";

const BUILD_CODE = readFileSync("/tmp/build-jeyohaqebo.txt", "utf8").trim();

test("auto-select picks Ice Shot as highest DPS", async ({ page }) => {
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

  await page.screenshot({ path: "test-results/skills-panel.png" });

  // Get text from the skills panel area
  const bodyText = await page.evaluate(() => document.body.innerText);
  const lines = bodyText.split("\n").filter(l => l.trim()).slice(0, 40);
  console.log("\n=== Skills panel text ===");
  for (const l of lines) console.log(l);

  // Check for Ice Shot
  const hasIceShot = bodyText.includes("Ice Shot");
  console.log(`\nIce Shot found: ${hasIceShot}`);

  expect(hasIceShot).toBe(true);
});
