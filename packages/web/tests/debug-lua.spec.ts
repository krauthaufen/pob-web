import { test, expect } from "@playwright/test";

test("debug Lua calcsTab state", async ({ page }) => {
  const logs: string[] = [];
  page.on("console", (msg) => logs.push(`[${msg.type()}] ${msg.text()}`));

  await page.goto("/");

  // Wait for build to load
  await page.waitForFunction(() => {
    return document.body.innerText.includes("Allocated");
  }, { timeout: 30000 });
  await page.waitForTimeout(2000);

  // We need to call exec through the calc client
  // The calc client is stored in a React ref - we can't access it directly
  // But we can send messages to the worker using a shared approach

  // Let's add a global helper to window from the App
  // For now, let's check the App's calcClientRef by intercepting
  // Actually let's use postMessage to the existing worker

  // Simpler: evaluate code that creates a new worker and runs exec
  const execResult = await page.evaluate(async () => {
    return new Promise<string>((resolve) => {
      // Create a temporary worker connection
      const w = new Worker(new URL("/src/worker/calc-worker.ts", location.origin), { type: "module" });
      let initDone = false;

      w.onmessage = (e) => {
        const msg = e.data;
        if (msg.type === "init" && msg.success) {
          initDone = true;
          // Now exec our debug code
          w.postMessage({
            _id: "debug1",
            type: "exec",
            code: `
              local results = {}
              results.hasBuild = build ~= nil
              results.hasCalcsTab = build and build.calcsTab ~= nil
              results.hasMainOutput = build and build.calcsTab and build.calcsTab.mainOutput ~= nil
              results.hasSectionList = build and build.calcsTab and build.calcsTab.sectionList ~= nil
              if build and build.calcsTab and build.calcsTab.sectionList then
                results.sectionCount = #build.calcsTab.sectionList
                -- Check first section
                local s = build.calcsTab.sectionList[1]
                if s then
                  results.firstSectionId = s.id
                  results.firstSectionGroup = s.group
                  results.hasSubSection = s.subSection ~= nil
                  if s.subSection then
                    results.subSectionCount = #s.subSection
                    if s.subSection[1] then
                      results.firstSubLabel = s.subSection[1].label
                      results.firstSubRowCount = #s.subSection[1]
                      -- Check first row
                      local row = s.subSection[1][1]
                      if row then
                        results.firstRowLabel = row.label
                        results.firstRowHasFlag = row.flag ~= nil
                        results.firstRowFlag = row.flag
                        -- Check columns
                        results.firstRowColCount = #row
                        if row[1] then
                          results.firstColFormat = row[1].format
                        end
                      end
                    end
                  end
                end
                -- Check CheckFlag
                if build.calcsTab.CheckFlag then
                  results.hasCheckFlag = true
                  local ok, vis = pcall(build.calcsTab.CheckFlag, build.calcsTab, build.calcsTab.sectionList[1])
                  results.checkFlagOk = ok
                  results.checkFlagResult = vis
                  if not ok then results.checkFlagErr = tostring(vis) end
                end
              end
              -- Check mainOutput keys
              if build and build.calcsTab and build.calcsTab.mainOutput then
                local count = 0
                for k, v in pairs(build.calcsTab.mainOutput) do
                  count = count + 1
                end
                results.mainOutputKeyCount = count
              end
              local dkjson = require("dkjson")
              print("DEBUG_RESULT:" .. dkjson.encode(results))
            `
          });
        } else if (msg.type === "log" && typeof msg.message === "string" && msg.message.includes("DEBUG_RESULT:")) {
          resolve(msg.message);
          w.terminate();
        } else if (msg.type === "exec") {
          // exec completed but no debug result yet, check for error
          if (msg.error) {
            resolve("EXEC_ERROR: " + msg.error);
            w.terminate();
          }
        }
      };

      w.postMessage({ _id: "init1", type: "init" });

      // Timeout after 60s
      setTimeout(() => {
        resolve("TIMEOUT");
        w.terminate();
      }, 60000);
    });
  });

  console.log("\n=== Lua Debug Result ===");
  console.log(execResult);
});
