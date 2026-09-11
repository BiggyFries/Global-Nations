// Run the installed skill client unchanged, using the same hardware-backed
// Chrome as our other suites. Its default SwiftShader path stalls on the
// high-resolution globe in this macOS environment.
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const client = process.env.WEB_GAME_CLIENT ?? resolve(homedir(), ".codex/skills/develop-web-game/scripts/web_game_playwright_client.js");
const { chromium } = createRequire(client)("playwright");
const launch = chromium.launch.bind(chromium);
chromium.launch = async (options) => {
  const browser = await launch({
    ...options,
    executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    args: (options.args ?? []).filter((arg) => !arg.startsWith("--use-gl=") && !arg.startsWith("--use-angle=")),
  });
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args) => {
    const page = await newPage(...args);
    const goto = page.goto.bind(page);
    page.goto = async (...navigation) => {
      const response = await goto(...navigation);
      // The globe's initial map/mesh build outlasts the generic client's 500 ms
      // startup delay. Wait for its published ready hook before input begins.
      await page.waitForFunction(() => Boolean(window.__globalNations), undefined, { timeout: 90_000 });
      return response;
    };
    return page;
  };
  return browser;
};
await import(pathToFileURL(client).href);
