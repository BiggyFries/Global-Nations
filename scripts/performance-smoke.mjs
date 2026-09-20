import { chromium } from "playwright";

const browser = await chromium.launch({
  headless: true,
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(error.message));

const navigationStarted = performance.now();
await page.goto(process.env.GAME_URL ?? "http://127.0.0.1:5173", { waitUntil: "networkidle" });
await page.waitForFunction(() => Boolean(window.__globalNations));
const startupWallMs = performance.now() - navigationStarted;

const setup = await page.evaluate(() => {
  const { simulation, globe, start } = window.__globalNations;
  const started = performance.now();
  start({
    seed: 99100, aiCount: 99, tribeCount: 200, difficulty: "stress", tutorial: false,
    playerName: "Performance Republic", playerColor: "#48a8ff", devMode: false,
  });
  if (!simulation.command({ type: "confirm_spawn" })) throw new Error("Full Earth spawn confirmation failed");
  return {
    fullEarthStartMs: performance.now() - started,
    heapBytes: performance.memory?.usedJSHeapSize ?? 0,
    renderer: globe.performanceProfile(),
  };
});

const frameSample = await page.evaluate(async () => {
  const samples = [];
  let previous = performance.now();
  await new Promise((resolve) => {
    const sample = (now) => {
      samples.push(now - previous);
      previous = now;
      if (samples.length >= 180) resolve();
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  samples.sort((a, b) => a - b);
  return {
    averageMs: samples.reduce((total, value) => total + value, 0) / samples.length,
    p95Ms: samples[Math.floor(samples.length * 0.95)],
    p99Ms: samples[Math.floor(samples.length * 0.99)],
    over50Ms: samples.filter((value) => value > 50).length,
  };
});

const beforeLongRun = await page.evaluate(() => {
  globalThis.gc?.();
  const { globe } = window.__globalNations;
  return {
    heapBytes: performance.memory?.usedJSHeapSize ?? 0,
    geometries: globe.renderer.info.memory.geometries,
    textures: globe.renderer.info.memory.textures,
    calls: globe.renderer.info.render.calls,
    triangles: globe.renderer.info.render.triangles,
    nationLabels: document.querySelectorAll(".nation-label").length,
  };
});

const simulationStarted = performance.now();
for (let chunk = 0; chunk < 12; chunk += 1) {
  await page.evaluate(() => window.advanceTime(10000));
  await page.waitForTimeout(25);
}
const acceleratedWallMs = performance.now() - simulationStarted;

const afterLongRun = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  simulation.save();
  globalThis.gc?.();
  return {
    tick: simulation.tick,
    heapBytes: performance.memory?.usedJSHeapSize ?? 0,
    geometries: globe.renderer.info.memory.geometries,
    textures: globe.renderer.info.memory.textures,
    calls: globe.renderer.info.render.calls,
    triangles: globe.renderer.info.render.triangles,
    nationLabels: document.querySelectorAll(".nation-label").length,
    attackLabels: document.querySelectorAll(".attack-troop-label").length,
    activeBuildings: simulation.buildings.filter((building) => building.integrity > 0).length,
    activeAttacks: simulation.attacks.filter((attack) => attack.active).length,
    history: {
      attacks: simulation.attacks.length,
      fleets: simulation.navalExpeditions.length,
      tradeShips: simulation.tradeShips.length,
      warships: simulation.warships.length,
      missiles: simulation.missiles.length,
    },
    save: {
      bytes: simulation.lastSaveBytes,
      durationMs: simulation.lastSaveDurationMs,
      storedCharacters: localStorage.getItem("global-nations-save-v2")?.length ?? 0,
    },
    renderer: globe.performanceProfile(),
  };
});

if (errors.length) throw new Error(`Browser console errors:\n${errors.join("\n")}`);
if (afterLongRun.geometries > beforeLongRun.geometries + 1) {
  throw new Error(`Renderer geometry growth detected: ${beforeLongRun.geometries} -> ${afterLongRun.geometries}`);
}
if (afterLongRun.calls > 30 || afterLongRun.nationLabels > 24) {
  throw new Error(`Renderer workload exceeded the laptop budget: ${JSON.stringify(afterLongRun)}`);
}
if (afterLongRun.save.bytes > 2_000_000 || afterLongRun.save.durationMs > 100) {
  throw new Error(`Autosave exceeded the pause/size budget: ${JSON.stringify(afterLongRun.save)}`);
}
if (acceleratedWallMs / 1_200 >= 100) {
  throw new Error(`Simulation exceeded the 100 ms tick budget: ${acceleratedWallMs / 1_200} ms/tick`);
}
await browser.close();
console.log(JSON.stringify({
  startupWallMs,
  setup,
  frameSample,
  beforeLongRun,
  acceleratedWallMs,
  afterLongRun,
  errors,
}, null, 2));
