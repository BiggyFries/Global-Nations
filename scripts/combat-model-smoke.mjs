import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const out = "output/combat-model-smoke";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(60_000);
const errors = [];
page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
page.on("pageerror", (err) => errors.push(err.message));
try {
  await page.goto(process.env.GAME_URL ?? "http://127.0.0.1:5173", { waitUntil: "networkidle", timeout: 90_000 });
  await page.waitForFunction(() => Boolean(window.__globalNations));
  await page.locator("#start-game").click();
  await page.locator('[data-action="confirm-spawn"]').click();
  await page.evaluate(() => { window.__globalNations.simulation.paused = true; });

  // Use real globe coordinates and production renderer, with controlled
  // fixtures so every model and both directions of a battle are visible.
  const setup = await page.evaluate(() => {
    const { simulation: sim, globe } = window.__globalNations;
    const { width: w, height: h } = sim.world;
    const cell = (lon, lat) => Math.floor((90 - lat) / 180 * h) * w + Math.floor((lon + 180) / 360 * w);
    const center = cell(13, 24);
    const p = sim.nations[0], enemy = sim.nations[1];
    for (const n of sim.nations) { n.aiNextTick = 1e9; n.capital = -1; }
    p.population = 100000; enemy.population = 100000;
    p.name = "Azure Republic"; p.color = "#48a8ff"; p.kind = "human";
    enemy.name = "Crimson Union"; enemy.color = "#ff596d"; enemy.kind = "human";
    p.land = 0; enemy.land = 0;
    sim.attacks.length = 0; sim.buildings.length = 0; sim.navalExpeditions.length = 0; sim.tradeShips.length = 0; sim.warships.length = 0;
    for (let dy = -12; dy <= 12; dy++) for (let dx = -18; dx <= 18; dx++) {
      const c = center + dy * w + dx;
      if (sim.world.terrain[c] === 0 || sim.world.riverMask?.[c]) continue;
      const owner = dx < 0 ? p : enemy;
      sim.owner[c] = owner.id; owner.land++;
    }
    sim.recalculateAllNations();
    sim.tick = 200; sim.mapRevision++;
    sim.command({ type: "attack", cell: center, commitment: 0.25 });
    sim.playerId = 2;
    sim.command({ type: "attack", cell: center - 1, commitment: 0.25 });
    sim.playerId = 1;
    if (sim.attacks.length !== 2) throw new Error(`Reciprocal fronts failed: ${sim.commandFailure()}`);
    globe.focusCell(center, 3.55);
    globe.updateTextures(sim.nations, []);
    return { center, water: cell(-28, 24), w };
  });
  await page.evaluate(() => window.advanceTime(100));
  await page.waitForTimeout(600);
  let state = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
  if (state.mutualBattles.length !== 1 || state.performance.mutualBattleCells < 2) throw new Error(`Missing mutual shader: ${JSON.stringify(state.mutualBattles)}`);
  await page.screenshot({ path: `${out}/mutual-fronts.png` });
  const saveResult = await page.evaluate(() => {
    const { simulation: sim } = window.__globalNations;
    sim.paused = false;
    sim.step(9);
    const front = sim.attacks[0];
    const before = front.capturedCells;
    sim.save();
    const hash = sim.stateHash();
    sim.step(7);
    if (!sim.load()) throw new Error("Combat save failed to load");
    if (sim.stateHash() !== hash) throw new Error("Combat replay hash changed after load");
    sim.paused = false;
    sim.step(9);
    if (sim.attacks[0].capturedCells !== before) throw new Error("Saved front advanced early");
    sim.step(1);
    if (sim.attacks[0].capturedCells !== before + 1) throw new Error("Saved front missed the 2-second advance");
    sim.paused = true;
    return { hash, captureTick: sim.attacks[0].lastCaptureTick };
  });
  await page.keyboard.press("Space");
  await page.waitForTimeout(200);
  state = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
  if (state.mutualBattles.some((battle) => battle.shaderVisible)) throw new Error("Strategic Review did not hide the reciprocal shader");
  await page.screenshot({ path: `${out}/strategic-fronts.png` });
  await page.keyboard.press("Space");
  await page.evaluate(() => {
    const { simulation: sim } = window.__globalNations;
    if (!sim.command({ type: "stop_attacks" })) throw new Error("Stop fronts rejected");
    window.advanceTime(100);
  });
  await page.waitForTimeout(300);
  state = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
  if (state.mutualBattles.length || state.performance.mutualBattleCells) throw new Error("Stopped front left a stale combat shader");
  await page.screenshot({ path: `${out}/stopped-fronts.png` });

  const types = ["capital", "city", "fortress", "port", "university", "market", "silo", "sam", "archive", "exchange", "command", "gardens", "mars"];
  for (let group = 0; group < types.length; group += 4) {
    const subset = types.slice(group, group + 4);
    const spots = await page.evaluate(({ setup, subset }) => {
      const { simulation: sim, globe } = window.__globalNations;
      sim.attacks.length = 0; sim.buildings.length = 0;
      const positions = subset.map((type, index) => {
        const c = setup.center + (index < 2 ? -2 : 2) * setup.w + (index % 2 === 0 ? -3 : 3);
        sim.buildings.push({ id: 8000 + index, type, owner: 1, cell: c, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 });
        return { type, cell: c };
      });
      sim.tick++; sim.mapRevision++; globe.focusCell(setup.center, 3.52);
      window.advanceTime(100);
      for (const type of subset) {
        if (globe.buildingBatches.get(`${type}:complete`)?.count !== 1) throw new Error(`Missing or stale ${type} model`);
      }
      return positions.map((spot) => ({ ...spot, point: globe.screenPositionForCell(spot.cell) }));
    }, { setup, subset });
    await page.waitForTimeout(400);
    // Test-only captions identify the production meshes for visual inspection.
    await page.evaluate((spots) => {
      document.querySelectorAll(".qa-model-caption").forEach((el) => el.remove());
      for (const spot of spots) {
        const el = document.createElement("div"); el.className = "qa-model-caption"; el.textContent = spot.type;
        Object.assign(el.style, { position: "fixed", left: `${spot.point.x}px`, top: `${spot.point.y + 48}px`, color: "white", background: "#091725dd", padding: "4px 12px", borderRadius: "5px", transform: "translateX(-50%)", zIndex: 99, font: "13px system-ui", pointerEvents: "none" });
        document.body.appendChild(el);
      }
    }, spots);
    await page.screenshot({ path: `${out}/buildings-${group / 4 + 1}.png` });
  }
  await page.evaluate((setup) => {
    document.querySelectorAll(".qa-model-caption").forEach((el) => el.remove());
    const { simulation: sim, globe } = window.__globalNations;
    sim.buildings.length = 0;
    const w = setup.w, c = setup.water;
    for (const cell of [c, c - 5, c + 5]) if (sim.world.terrain[cell] !== 0) throw new Error("Naval fixture is not in open water");
    const route = Array.from({ length: 21 }, (_, i) => c - 10 + i);
    sim.tradeShips.push({ id: 8100, owner: 1, partner: 2, sourcePort: 1, targetPort: 2, sourceCell: route[0], targetCell: route.at(-1), launchTick: sim.tick - 50, arrivalTick: sim.tick + 50, cargo: 500, active: true, routeCells: route.map((cell) => cell - w * 2) });
    sim.navalExpeditions.push({ id: 8101, owner: 1, sourceCell: route[0], targetCell: route.at(-1), commitment: 0.2, committedPopulation: 5000, launchTick: sim.tick - 50, arrivalTick: sim.tick + 50, active: true, resolved: false, retreating: false, retreatStartTick: 0, retreatArrivalTick: 0, retreatStartProgress: 0, routeCells: route.map((cell) => cell + w * 2) });
    sim.warships.push({ id: 8102, owner: 1, portId: 1, cell: c, health: 100, maxHealth: 100, state: "patrol", lastFireTick: 0, active: true });
    sim.tick++; globe.focusCell(c, 3.52); window.advanceTime(100);
    for (const kind of ["trade", "fleet", "warship"]) {
      if (globe.shipBatches.get(kind)?.count !== 1) throw new Error(`Missing ${kind} vessel mesh`);
    }
  }, setup);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/naval-models.png` });
  const naval = await page.evaluate(() => {
    const { globe, simulation: sim } = window.__globalNations;
    const p = globe.screenPositionForWarship(8102);
    const before = { x: p.x, y: p.y };
    sim.tick += 15;
    globe.render(performance.now() / 1000, sim.summary());
    const after = globe.screenPositionForWarship(8102);
    if (Math.hypot(before.x - after.x, before.y - after.y) > 0.001) throw new Error("Idle Warship drifts outside its water cell");
    return { profile: globe.performanceProfile(), before, after };
  });
  if (errors.length) throw new Error(`Browser errors: ${errors.join("\n")}`);
  const result = { saveResult, naval, errors };
  writeFileSync(`${out}/results.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally { await browser.close(); }
