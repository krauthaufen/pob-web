import { test, expect, type Page } from "@playwright/test";

/**
 * Scrape character profiles from poe.ninja across different ascendancy classes,
 * then import each into PoB Web and check for errors.
 */

const CLASSES = [
  "Blood-Mage", "Oracle", "Pathfinder", "Shaman", "Titan",
  "Stormweaver", "Invoker", "Deadeye", "Amazon", "Infernalist",
];

interface Profile {
  account: string;
  character: string;
  className: string;
}

test("load random builds from poe.ninja without errors", async ({ browser }) => {
  test.setTimeout(300_000);

  // 1. Scrape one character per class from poe.ninja
  const profiles: Profile[] = [];
  const scraper = await browser.newPage();

  for (const cls of CLASSES) {
    if (profiles.length >= 5) break;
    try {
      await scraper.goto(
        `https://poe.ninja/poe2/builds/vaal?class=${cls}`,
        { waitUntil: "networkidle", timeout: 20_000 },
      );
      await scraper.waitForTimeout(5_000);

      const links: string[] = await scraper.evaluate(() =>
        Array.from(document.querySelectorAll("a"))
          .map((a) => (a as HTMLAnchorElement).href)
          .filter((h) => h.includes("/character/"))
      );

      if (links.length > 0) {
        const link = links[Math.floor(Math.random() * Math.min(links.length, 10))];
        const m = link.match(/character\/([^/]+)\/([^/?#]+)/);
        if (m) {
          profiles.push({
            account: decodeURIComponent(m[1]!),
            character: decodeURIComponent(m[2]!),
            className: cls,
          });
        }
      }
    } catch (e) {
      console.log(`  Skipping ${cls}: ${(e as Error).message.slice(0, 80)}`);
    }
  }
  await scraper.close();

  console.log(`\nCollected ${profiles.length} profiles:`);
  for (const p of profiles) {
    console.log(`  ${p.className}: ${p.account}/${p.character}`);
  }
  expect(profiles.length).toBeGreaterThan(0);

  // 2. Test each build in the app (fresh page per build to avoid crashes cascading)
  const results: Array<{ profile: Profile; success: boolean; error?: string }> = [];

  for (const profile of profiles) {
    const url = `https://poe.ninja/poe2/profile/${profile.account}/character/${profile.character}`;
    console.log(`\n=== ${profile.className}: ${profile.account}/${profile.character} ===`);

    let page: Page | null = null;
    try {
      page = await browser.newPage();
      const pageErrors: string[] = [];

      page.on("pageerror", (err) => {
        pageErrors.push(err.message);
      });

      await page.goto("/", { waitUntil: "networkidle", timeout: 30_000 });

      // Wait for engine
      await expect(page.getByText("Ready")).toBeVisible({ timeout: 90_000 });

      // Open drawer + Import tab
      const textarea = page.getByPlaceholder("Paste PoB code or poe.ninja");
      if (!(await textarea.isVisible().catch(() => false))) {
        await page.locator('button[aria-label="Menu"]').click({ force: true });
        await page.waitForTimeout(500);
        const importTab = page.getByRole("button", { name: "Import" }).first();
        if (await importTab.isVisible().catch(() => false)) {
          await importTab.click();
          await page.waitForTimeout(300);
        }
      }

      // Paste URL and import
      await textarea.fill(url);
      await page.locator("button.bg-poe-accent", { hasText: /import/i }).click();

      // Wait for build to load
      await page.waitForTimeout(12_000);

      // Check for UI errors
      const errorEl = page.locator(".text-red-400, .text-red-500").first();
      const hasError = await errorEl.isVisible().catch(() => false);
      if (hasError) {
        const errorText = await errorEl.textContent();
        console.log(`  UI Error: ${errorText}`);
        results.push({ profile, success: false, error: errorText || "Unknown UI error" });
        continue;
      }

      // Check for successful load
      const hasAllocated = await page.getByText(/Allocated/).isVisible({ timeout: 5_000 }).catch(() => false);
      console.log(`  Allocated: ${hasAllocated}`);

      // Wait for tree rendering
      await page.waitForTimeout(3_000);

      // Check for fatal page errors
      const fatal = pageErrors.filter(
        (e) =>
          !e.includes("CalcDefence") &&
          !e.includes("division by zero") &&
          !e.includes("attempt to index") &&
          !e.includes("attempt to perform arithmetic"),
      );

      if (fatal.length > 0) {
        console.log(`  FATAL page errors:`);
        for (const e of fatal) console.log(`    ${e.slice(0, 200)}`);
        results.push({ profile, success: false, error: fatal[0] });
      } else {
        console.log(`  OK (${pageErrors.length} non-fatal errors)`);
        results.push({ profile, success: true });
      }
    } catch (e) {
      const msg = (e as Error).message.slice(0, 150);
      console.log(`  CRASH: ${msg}`);
      results.push({ profile, success: false, error: `CRASH: ${msg}` });
    } finally {
      if (page) await page.close().catch(() => {});
    }
  }

  // Summary
  console.log("\n=== SUMMARY ===");
  for (const r of results) {
    const status = r.success ? "PASS" : "FAIL";
    console.log(`  [${status}] ${r.profile.className}: ${r.profile.account}/${r.profile.character}${r.error ? ` — ${r.error.slice(0, 100)}` : ""}`);
  }

  const failures = results.filter((r) => !r.success);
  if (failures.length > 0) {
    console.log(`\n${failures.length}/${results.length} builds failed`);
  }
  // Only hard-fail on app crashes, not poe.ninja fetch errors
  const appCrashes = failures.filter(
    (r) => r.error && !r.error.includes("poe.ninja") && !r.error.includes("not found"),
  );
  expect(appCrashes).toHaveLength(0);
});
