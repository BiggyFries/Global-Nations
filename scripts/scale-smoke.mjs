import { chromium } from "playwright";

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

await page.goto(process.env.GAME_URL ?? "http://127.0.0.1:5173", { waitUntil: "networkidle" });
const result = await page.evaluate(() => {
  const { simulation, globe, start } = window.__globalNations;
  start({
    seed: 99100, aiCount: 99, tribeCount: 200, difficulty: "stress", tutorial: false,
    playerName: "Scale Republic", playerColor: "#48a8ff", devMode: false,
  });
  if (!simulation.command({ type: "confirm_spawn" })) throw new Error("Full Earth spawn confirmation failed");
  const startTime = performance.now();
  window.advanceTime(10000);
  const elapsedMs = performance.now() - startTime;
  return {
    elapsedMs,
    averageTickMs: elapsedMs / 100,
    tick: simulation.tick,
    totalEntities: simulation.nations.length,
    fullNations: simulation.nations.filter((nation) => nation.kind !== "tribe").length,
    tribes: simulation.nations.filter((nation) => nation.kind === "tribe").length,
    alive: simulation.nations.filter((nation) => nation.alive).length,
    hash: simulation.stateHash(),
    worldTypedArrayBytes: simulation.world.terrain.byteLength
      + simulation.world.elevation.byteLength
      + simulation.world.visualTerrain.byteLength
      + simulation.world.visualElevation.byteLength
      + simulation.owner.byteLength
      + simulation.falloutUntil.byteLength
      + simulation.cellDefenseMultiplier.byteLength,
    renderer: {
      ...globe.performanceProfile(),
      geometries: globe.renderer.info.memory.geometries,
      textures: globe.renderer.info.memory.textures,
    },
  };
});

if (result.fullNations !== 100 || result.tribes !== 200 || result.tick < 100) {
  throw new Error(`Full Earth population check failed: ${JSON.stringify(result)}`);
}
if (result.averageTickMs >= 100) throw new Error(`Simulation exceeded the 100 ms tick budget: ${JSON.stringify(result)}`);
if (errors.length) throw new Error(`Browser console errors:\n${errors.join("\n")}`);

await browser.close();
console.log(JSON.stringify({ ...result, errors }, null, 2));
