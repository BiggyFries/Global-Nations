import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const baseURL = process.env.GAME_URL ?? "http://127.0.0.1:5173";
const out = "output/current-feature-smoke";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const first = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const second = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
for (const page of [first, second]) {
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
}

await first.goto(baseURL, { waitUntil: "networkidle" });
await first.evaluate(() => { document.querySelector("#dev-mode").checked = true; });
await first.locator('[data-action="open-friends"]').click();
await first.locator('[data-action="host-friends"]').click();
await first.waitForFunction(() => document.querySelector("#friend-status strong")?.textContent?.startsWith("Room "), undefined, { timeout: 12_000 }).catch(async () => {
  throw new Error(`Friend host connection failed: ${JSON.stringify({ status: await first.locator("#friend-status").textContent(), errors })}`);
});
const roomCode = (await first.locator("#friend-status strong").textContent()).replace("Room ", "").trim();

await second.goto(baseURL, { waitUntil: "networkidle" });
await second.locator("#nation-name").fill("Second Tester");
await second.locator('[data-action="open-friends"]').click();
await second.locator("#friend-code").fill(roomCode);
await second.locator('[data-action="join-friends"]').click();
await first.waitForFunction(() => document.querySelectorAll("#friend-players span").length === 2, undefined, { timeout: 8_000 }).catch(async () => {
  const states = await Promise.all([first, second].map((page) => page.evaluate(() => ({ status: document.querySelector("#friend-status")?.textContent, players: document.querySelector("#friend-players")?.textContent }))));
  throw new Error(`Friend presence did not synchronize: ${JSON.stringify(states)}`);
});
await first.screenshot({ path: `${out}/friend-room.png` });
await first.locator('[data-action="start-friends"]').click();
await first.waitForFunction(() => window.__globalNations.simulation.mode === "playing");
await second.waitForFunction(() => window.__globalNations.simulation.mode === "playing");
const ids = await Promise.all([first, second].map((page) => page.evaluate(() => window.__globalNations.simulation.playerId)));
if (ids[0] !== 1 || ids[1] !== 2) throw new Error(`Friend player assignment failed: ${ids}`);
const beforeRemoteMoney = await first.evaluate(() => window.__globalNations.simulation.nations[1].money);
await second.evaluate(() => window.__globalNations.simulation.command({ type: "dev_resources" }));
await first.waitForFunction((before) => window.__globalNations.simulation.nations[1].money >= before + 25_000, beforeRemoteMoney);

const setup = await first.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const player = simulation.nations[simulation.playerId - 1];
  player.money = 1_000_000;
  player.era = "Space";
  for (const id of ["modern-0", "modern-1", "space-5"]) {
    if (!player.techs.includes(id)) player.techs.push(id);
  }
  const owned = simulation.world.landCells.filter((cell) => simulation.owner[cell] === player.id);
  const occupied = new Set(simulation.buildings.map((building) => building.cell));
  const empty = owned.filter((cell) => !occupied.has(cell));
  const cityCell = empty[0];
  const gridDistance = (a, b) => {
    const ax = a % simulation.world.width;
    const ay = Math.floor(a / simulation.world.width);
    const bx = b % simulation.world.width;
    const by = Math.floor(b / simulation.world.width);
    return Math.hypot(Math.min(Math.abs(ax - bx), simulation.world.width - Math.abs(ax - bx)), ay - by);
  };
  const samCell = empty.find((cell) => gridDistance(cell, cityCell) >= 4) ?? empty[1];
  const siloCell = empty.find((cell) => gridDistance(cell, cityCell) >= 4 && gridDistance(cell, samCell) >= 3) ?? empty[2];
  const marsCell = empty.find((cell) => gridDistance(cell, cityCell) >= 3 && cell !== samCell && cell !== siloCell) ?? empty[3];
  simulation.buildings.push(
    { id: 9001, type: "city", owner: player.id, cell: cityCell, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 2, wonder: false, cooldownUntil: 0, queuedUpgrades: 0 },
    { id: 9002, type: "sam", owner: player.id, cell: samCell, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 3, wonder: false, cooldownUntil: 0, queuedUpgrades: 0 },
    { id: 9003, type: "silo", owner: player.id, cell: siloCell, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 2, wonder: false, cooldownUntil: 0, queuedUpgrades: 0 },
  );
  const coastal = owned.find((cell) => simulation.world.landCells.includes(cell) && [cell - 1, cell + 1, cell - simulation.world.width, cell + simulation.world.width].some((next) => next >= 0 && next < simulation.world.terrain.length && simulation.world.terrain[next] === 0));
  simulation.mapRevision += 1;
  globe.focusCell(cityCell, 4.6);
  simulation.setSelectedCell(cityCell);
  return { cityCell, samCell, siloCell, marsCell, coastal };
});
await first.waitForTimeout(400);

const cityPoint = await first.evaluate((cell) => window.__globalNations.globe.screenPositionForCell(cell), setup.cityCell);
await first.mouse.click(cityPoint.x + 10, cityPoint.y);
await first.waitForFunction((cell) => window.__globalNations.simulation.selectedCell === cell, setup.cityCell, { timeout: 5_000 }).catch(async () => {
  const hit = await first.evaluate(({ x, y }) => window.__globalNations.globe.buildingCellAtPointer?.(x, y), { x: cityPoint.x + 10, y: cityPoint.y });
  throw new Error(`Expanded building hit target failed: ${JSON.stringify({ cityCell: setup.cityCell, cityPoint, hit, selected: await first.evaluate(() => window.__globalNations.simulation.selectedCell) })}`);
});
const upgrade = first.locator('[data-action="upgrade-building"][data-building-id="9001"]');
const upgradeBox = await upgrade.boundingBox();
if (!upgradeBox) throw new Error("Upgrade button is not visible");
await first.mouse.move(upgradeBox.x + upgradeBox.width / 2, upgradeBox.y + upgradeBox.height / 2);
await first.mouse.down();
// Cross multiple live HUD refreshes while held: the same button must survive.
await first.waitForTimeout(650);
await first.mouse.up();
await first.locator('[data-action="upgrade-building"][data-building-id="9001"]').click();
await first.locator('[data-action="upgrade-building"][data-building-id="9001"]').click();
const queued = await first.evaluate(() => window.__globalNations.simulation.buildings.find((building) => building.id === 9001)?.queuedUpgrades);
if (queued !== 2) throw new Error(`Repeated single-click upgrades did not queue: ${queued}`);

await first.hover("#hud-research-resource");
if (!(await first.locator("#research-tooltip").isVisible())) throw new Error("Research breakdown tooltip did not open");
if (!(await first.locator("#research-tooltip").textContent()).includes("Universities")) throw new Error("Research tooltip lacks University income");

await first.keyboard.press("Space");
await first.waitForFunction(() => JSON.parse(window.render_game_to_text()).viewMode === "strategic-review");
await first.evaluate((cell) => window.__globalNations.globe.focusCell(cell, 5.1), setup.samCell);
await first.waitForTimeout(350);
await first.screenshot({ path: `${out}/strategic-review.png` });
const strategic = await first.evaluate(() => JSON.parse(window.render_game_to_text()));
if (strategic.graphics.castShadows !== false
  || strategic.graphics.atmosphereShell !== false
  || strategic.graphics.viewDependentSurfaceLighting !== false
  || strategic.performance.shadowMapsEnabled !== false
  || strategic.performance.atmosphereShell !== false
  || strategic.performance.viewDependentSurfaceLighting !== false
  || strategic.graphics.globeIllumination !== "constant unlit color; no sun, normal, view-angle, or rim brightness"
  || !strategic.graphics.oceanIllumination?.startsWith("normalized unshadowed blue")
  || strategic.viewMode !== "strategic-review") throw new Error("Strategic Review or shadow-free illumination profile failed");

if (setup.coastal !== undefined) {
  await first.evaluate((coastal) => {
    const { simulation } = window.__globalNations;
    simulation.warships.push({ id: 9100, owner: simulation.playerId, portId: 9999, cell: coastal, health: 100, maxHealth: 100, state: "patrol", lastFireTick: simulation.tick, active: true });
  }, setup.coastal);
  await first.keyboard.press("Space");
  await first.evaluate((cell) => window.__globalNations.globe.focusCell(cell, 4.4), setup.coastal);
  await first.waitForTimeout(300);
  const sourcePoint = await first.evaluate(() => window.__globalNations.globe.screenPositionForWarship(9100));
  if (!sourcePoint?.visible) throw new Error(`Warship was not persistently visible: ${JSON.stringify(sourcePoint)}`);
  await first.mouse.click(sourcePoint.x, sourcePoint.y);
  const destination = await first.evaluate((source) => {
    const { simulation } = window.__globalNations;
    const sx = source % simulation.world.width;
    const sy = Math.floor(source / simulation.world.width);
    for (let cell = 0; cell < simulation.world.terrain.length; cell += 1) {
      if (simulation.world.terrain[cell] !== 0) continue;
      const x = cell % simulation.world.width;
      const y = Math.floor(cell / simulation.world.width);
      const distance = Math.hypot(Math.min(Math.abs(x - sx), simulation.world.width - Math.abs(x - sx)), y - sy);
      if (distance >= 7 && distance <= 14) return cell;
    }
    return undefined;
  }, setup.coastal);
  if (destination !== undefined) {
    const destinationPoint = await first.evaluate((cell) => window.__globalNations.globe.screenPositionForCell(cell), destination);
    await first.mouse.click(destinationPoint.x, destinationPoint.y);
    await first.waitForFunction(() => window.__globalNations.simulation.warships.find((ship) => ship.id === 9100)?.state === "moving");
  }
}

await first.evaluate(() => {
  const { simulation } = window.__globalNations;
  simulation.mode = "victory";
  simulation.winner = simulation.playerId;
  simulation.setSelectedCell(simulation.selectedCell === simulation.nations[0].capital ? simulation.nations[0].capital + 1 : simulation.nations[0].capital);
});
await first.waitForFunction(() => !document.querySelector("#end-screen")?.classList.contains("hidden"));
if ((await first.locator("#end-stats").textContent()).includes("Top 10 nations") === false) throw new Error("Victory statistics were not rendered");
await first.screenshot({ path: `${out}/victory-stats.png` });

if (errors.length) throw new Error(`Browser console errors:\n${errors.join("\n")}`);
console.log(JSON.stringify({ roomCode, ids, queued, strategicView: strategic.viewMode, researchTooltip: await first.locator("#research-tooltip").textContent(), errors }, null, 2));
await browser.close();
