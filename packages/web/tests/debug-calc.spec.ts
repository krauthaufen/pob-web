import { test, expect } from "@playwright/test";

test("debug calcDisplay and skills", async ({ page }) => {
  const logs: string[] = [];
  page.on("console", (msg) => logs.push(`[${msg.type()}] ${msg.text()}`));
  page.on("pageerror", (err) => logs.push(`[PAGE_ERROR] ${err.message}`));

  await page.goto("/");

  // Wait for engine ready + build loaded
  await page.waitForFunction(() => {
    const text = document.body.innerText;
    return text.includes("Ready") && text.includes("Allocated");
  }, { timeout: 30000 });
  await page.waitForTimeout(2000);

  // Access the calc client via window and test exec
  const result = await page.evaluate(async () => {
    // Find the calc client - it's stored in a ref, let's use the worker directly
    // We can't access React refs, so let's create a temporary worker connection
    const w = new Worker(new URL("/src/worker/calc-worker.ts", location.origin), { type: "module" });

    // Actually, let's just use the existing page's store state
    // Check what's in the DOM
    return {
      bodyTextLength: document.body.innerText.length,
      hasCanvas: document.querySelectorAll("canvas").length,
    };
  });

  // Let's check via a different approach - add a debug endpoint to the app
  // For now, check console logs for errors
  console.log("\n=== All Console Logs ===");
  for (const log of logs) {
    console.log(log);
  }
});
