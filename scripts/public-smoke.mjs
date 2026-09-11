import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const gameUrl = process.argv[2] ?? "https://global-nations-game.msboe651999.chatgpt.site/";
const output = new URL("../artifacts/public-smoke/", import.meta.url);
await mkdir(output, { recursive: true });
const shot = (name) => fileURLToPath(new URL(name, output));

const browser = await chromium.launch({
  headless: true,
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(error.message));

await page.goto(gameUrl, { waitUntil: "networkidle" });
await page.click("#start-game");
await page.click('[data-action="confirm-spawn"]');
await page.locator("#attack-population").fill("99");

const target = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  for (const nation of simulation.nations) if (nation.kind !== "human") nation.aiNextTick = Number.MAX_SAFE_INTEGER;
  const { world } = simulation;
  const neighbors = (cell) => {
    const x = cell % world.width;
    const y = Math.floor(cell / world.width);
    const result = [
      y * world.width + ((x - 1 + world.width) % world.width),
      y * world.width + ((x + 1) % world.width),
    ];
    if (y > 0) result.push((y - 1) * world.width + x);
    if (y < world.height - 1) result.push((y + 1) * world.width + x);
    return result;
  };
  globe.focusCell(simulation.nations[0].capital);
  for (const owned of world.landCells) {
    if (simulation.owner[owned] !== simulation.playerId) continue;
    for (const cell of neighbors(owned)) {
      if (world.terrain[cell] === 0 || world.riverMask?.[cell] || simulation.owner[cell] === simulation.playerId) continue;
      const point = globe.screenPositionForCell(cell);
      if (point.visible && point.x > 100 && point.x < 960 && point.y > 100 && point.y < 610) {
        return { cell, point, initialLand: simulation.nations[0].land };
      }
    }
  }
  throw new Error("No visible adjacent attack target");
});

await page.mouse.click(target.point.x, target.point.y, { button: "right" });
await page.click('[data-radial-action="attack"]');
await page.evaluate(() => window.advanceTime(5100));
const state = await page.evaluate((cell) => ({
  game: JSON.parse(window.render_game_to_text()),
  owner: window.__globalNations.simulation.owner[cell],
}), target.cell);
await page.screenshot({ path: shot("github-pages-gameplay.png") });

if (state.game.mode !== "playing" || state.game.attackCommitment !== 0.99) {
  throw new Error(`Production controls failed: ${JSON.stringify(state.game)}`);
}
if (state.owner !== state.game.player.id || state.game.player.landCells <= target.initialLand) {
  throw new Error(`Production capture failed: ${JSON.stringify({ target, state })}`);
}
if (errors.length) throw new Error(`Production console errors:\n${errors.join("\n")}`);

await browser.close();
console.log(JSON.stringify({
  gameUrl,
  replayHash: state.game.replayHash,
  capturedCell: target.cell,
  landBefore: target.initialLand,
  landAfter: state.game.player.landCells,
  attackCommitment: state.game.attackCommitment,
  errors,
}, null, 2));
