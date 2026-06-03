import { test, expect } from "@playwright/test";

test("debug panels after build load", async ({ page }) => {
  const logs: string[] = [];
  const errors: string[] = [];

  page.on("console", (msg) => logs.push(`[${msg.type()}] ${msg.text()}`));
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto("/");

  // Wait for engine to be ready and build to load
  await page.waitForFunction(() => {
    const text = document.body.innerText;
    return text.includes("Ready");
  }, { timeout: 30000 });

  // Wait extra for calc to complete
  await page.waitForTimeout(5000);

  // Click the burger menu to open drawer
  const burger = page.getByLabel("Menu");
  await burger.click();
  await page.waitForTimeout(500);

  // Check what's visible in the drawer
  const drawerText = await page.locator("aside").innerText();
  console.log("\n=== Stats Panel Content ===");
  console.log(drawerText.substring(0, 2000));

  // Switch to Skills tab
  const skillsTab = page.getByRole("button", { name: "Skills" });
  if (await skillsTab.isVisible()) {
    await skillsTab.click();
    await page.waitForTimeout(500);
    const skillsText = await page.locator("aside").innerText();
    console.log("\n=== Skills Panel Content ===");
    console.log(skillsText.substring(0, 2000));
  }

  // Switch to Defence tab
  const defenceTab = page.getByRole("button", { name: "Defence" });
  if (await defenceTab.isVisible()) {
    await defenceTab.click();
    await page.waitForTimeout(500);
    const defenceText = await page.locator("aside").innerText();
    console.log("\n=== Defence Panel Content ===");
    console.log(defenceText.substring(0, 2000));
  }

  // Print relevant console logs
  console.log("\n=== Relevant Console Logs ===");
  for (const log of logs) {
    if (log.includes("[PoB]") || log.includes("error") || log.includes("Error") || log.includes("fail") || log.includes("calcDisplay") || log.includes("getCalcDisplay")) {
      console.log(log);
    }
  }

  console.log("\n=== Page Errors ===");
  for (const err of errors) console.log(err);

  // Check calcDisplay state from the store
  const storeState = await page.evaluate(() => {
    const store = (window as any).__ZUSTAND_DEVTOOLS__?.store;
    // Try to get store state via the module
    return {
      bodyText: document.body.innerText.substring(0, 500),
    };
  });
  console.log("\n=== Body Text ===");
  console.log(storeState.bodyText);
});
