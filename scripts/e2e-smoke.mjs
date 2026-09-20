import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const output = new URL("../artifacts/e2e/", import.meta.url);
await mkdir(output, { recursive: true });
const shot = (name) => fileURLToPath(new URL(name, output));
const browser = await chromium.launch({
  headless: true,
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(error.message));

await page.goto(process.env.GAME_URL ?? "http://127.0.0.1:5173", { waitUntil: "networkidle" });
if (!(await page.locator(".guide-toggle").isVisible())) throw new Error("Pre-match guide option is missing.");
await page.evaluate(() => { document.querySelector("#dev-mode").checked = true; });
await page.click("#start-game");
if (await page.locator('[data-panel="help"]').count()) throw new Error("Guide button must not appear in the live match HUD.");
await page.click('[data-action="confirm-spawn"]');
await page.waitForTimeout(200);

const opening = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (opening.mode !== "playing" || !opening.player || opening.visibleNations.length < 2) throw new Error("Single-player match did not start correctly");

const constructionSite = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  for (const nation of simulation.nations) {
    if (nation.kind !== "human") nation.aiNextTick = Number.MAX_SAFE_INTEGER;
  }
  const player = simulation.nations[0];
  globe.focusCell(player.capital);
  const cell = simulation.world.landCells.find((candidate) => simulation.owner[candidate] === player.id && candidate !== player.capital);
  if (cell === undefined) throw new Error("No owned construction site");
  return { cell, point: globe.screenPositionForCell(cell) };
});

const threatCell = await page.evaluate(() => {
  const { simulation } = window.__globalNations;
  const cell = simulation.nations[0].capital;
  simulation.setPaused(true);
  simulation.attacks.push({
    id: 900001, attacker: 2, defender: 1, targetCell: cell, frontCell: cell,
    commitment: 0.25, initialTroops: 2400, troops: 2400, startedTick: simulation.tick,
    active: true, retreating: false, capturedCells: 0, sweep: false,
  });
  simulation.tick += 2;
  return cell;
});
await page.waitForTimeout(120);
const threatFocusControl = page.locator('[data-action="focus-threat"][data-attack-id="900001"]');
if (!(await threatFocusControl.isVisible())) throw new Error("Incoming attack did not expose a focus control.");
await threatFocusControl.click();
await page.waitForTimeout(350);
const threatFocus = await page.evaluate((cell) => {
  const { simulation, globe } = window.__globalNations;
  const point = globe.screenPositionForCell(cell);
  return { selectedCell: simulation.selectedCell, point };
}, threatCell);
if (threatFocus.selectedCell !== threatCell || Math.abs(threatFocus.point.x - 640) > 8 || Math.abs(threatFocus.point.y - 360) > 8) {
  throw new Error(`Threat focus failed: ${JSON.stringify(threatFocus)}`);
}
const incomingAttackLabel = page.locator('.attack-troop-label.incoming[data-attack-id="900001"]');
if (!(await incomingAttackLabel.isVisible())) throw new Error("Incoming attack label is not clickable.");
await incomingAttackLabel.click();
if (!(await page.locator('[data-action="defend-attack"][data-attack-id="900001"]').isVisible())) throw new Error("Selecting an incoming attack did not expose Defend.");
await page.locator("#attack-population").fill("25");
const populationBeforeDefense = await page.evaluate(() => window.__globalNations.simulation.nations[0].population);
await page.click('[data-action="defend-attack"][data-attack-id="900001"]');
const defenseState = await page.evaluate(() => {
  const { simulation } = window.__globalNations;
  const attack = simulation.attacks.find((front) => front.id === 900001);
  return { population: simulation.nations[0].population, defendingTroops: attack?.defendingTroops, countered: attack?.countered };
});
if (!defenseState.countered || !(defenseState.defendingTroops > 0) || defenseState.population !== populationBeforeDefense) {
  throw new Error(`Defend counter-force failed: ${JSON.stringify(defenseState)}`);
}
await page.screenshot({ path: shot("incoming-defense.png") });
constructionSite.point = await page.evaluate((cell) => {
  const { simulation, globe } = window.__globalNations;
  simulation.attacks.length = 0;
  simulation.setPaused(false);
  simulation.tick += 2;
  simulation.setSelectedCell(cell);
  globe.focusCell(simulation.nations[0].capital);
  return globe.screenPositionForCell(cell);
}, constructionSite.cell);

await page.click('[data-panel="build"]');
await page.click('[data-building="city"]');
await page.mouse.click(constructionSite.point.x, constructionSite.point.y);
const uiConstruction = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!uiConstruction.buildings.some((building) => building.type === "city" && building.cell === constructionSite.cell)) throw new Error("Construction UI did not place the City");

await page.click('[data-panel="tech"]');
await page.evaluate(() => {
  window.__globalNations.simulation.command({ type: "dev_resources" });
  window.advanceTime(100);
});
await page.waitForTimeout(150);
const firstTech = await page.locator("[data-tech]").first().getAttribute("data-tech");
await page.locator("[data-tech]").first().click();
const uiResearch = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!firstTech || uiResearch.player.technologies !== 1) throw new Error("Technology UI did not complete research");

await page.evaluate(() => {
  window.__globalNations.simulation.command({ type: "dev_resources" });
  window.advanceTime(22000);
});
await page.screenshot({ path: shot("construction.png") });
const construction = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!construction.buildings.some((building) => building.type === "city" && building.state === "constructing")) throw new Error("City construction did not start");

await page.evaluate(() => window.advanceTime(26000));
const completed = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!completed.buildings.some((building) => building.type === "city" && building.state === "completed")) throw new Error("City did not complete");

if (await page.locator("#panel").isVisible()) await page.click('[data-action="close-panel"]');
const completedCityPoint = await page.evaluate((cell) => {
  const { simulation, globe } = window.__globalNations;
  simulation.setSelectedCell(cell);
  globe.focusCell(cell, 5.8);
  return globe.screenPositionForCell(cell);
}, constructionSite.cell);
await page.mouse.click(completedCityPoint.x, completedCityPoint.y);
const upgradeButton = page.locator('[data-action="upgrade-building"]');
if (!(await upgradeButton.isVisible())) throw new Error("Clicking a completed building did not expose its Upgrade action.");
const upgradeBox = await upgradeButton.boundingBox();
if (!upgradeBox) throw new Error("Upgrade button has no clickable bounds.");
await page.mouse.move(upgradeBox.x + upgradeBox.width / 2, upgradeBox.y + upgradeBox.height / 2);
await page.mouse.down();
await page.waitForTimeout(450);
await page.mouse.up();
const upgradingCity = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
const cityUpgrade = upgradingCity.buildings.find((building) => building.type === "city" && building.cell === constructionSite.cell);
if (!cityUpgrade || cityUpgrade.state !== "upgrading" || cityUpgrade.level !== 1) throw new Error(`City upgrade did not start: ${JSON.stringify(cityUpgrade)}`);
await page.screenshot({ path: shot("building-upgrade.png") });
await page.evaluate((cell) => {
  const city = window.__globalNations.simulation.buildings.find((building) => building.cell === cell && building.type === "city");
  window.advanceTime((city.buildTicks + 1) * 100);
}, constructionSite.cell);
const upgradedCity = await page.evaluate((cell) => JSON.parse(window.render_game_to_text()).buildings.find((building) => building.type === "city" && building.cell === cell), constructionSite.cell);
if (!upgradedCity || upgradedCity.state !== "completed" || upgradedCity.level !== 2) throw new Error(`City did not reach level 2: ${JSON.stringify(upgradedCity)}`);

await page.evaluate((cell) => {
  const { simulation } = window.__globalNations;
  simulation.command({ type: "dev_resources" });
  const city = simulation.buildings.find((building) => building.cell === cell && building.type === "city");
  city.state = "damaged";
  city.integrity = 40;
  simulation.setSelectedCell(cell);
  simulation.tick += 2;
}, constructionSite.cell);
await page.waitForTimeout(120);
if (!(await page.locator('[data-action="repair"]').isVisible())) throw new Error("Damaged building did not expose its Repair action.");
await page.click('[data-action="repair"]');
const repairingCity = await page.evaluate((cell) => JSON.parse(window.render_game_to_text()).buildings.find((building) => building.type === "city" && building.cell === cell), constructionSite.cell);
if (!repairingCity || repairingCity.state !== "repairing") throw new Error(`Repair button did not start repairs: ${JSON.stringify(repairingCity)}`);
await page.evaluate((cell) => {
  const city = window.__globalNations.simulation.buildings.find((building) => building.cell === cell && building.type === "city");
  window.advanceTime((city.buildTicks + 1) * 100);
}, constructionSite.cell);
const repairedCity = await page.evaluate((cell) => JSON.parse(window.render_game_to_text()).buildings.find((building) => building.type === "city" && building.cell === cell), constructionSite.cell);
if (!repairedCity || repairedCity.state !== "completed" || repairedCity.level !== 2) throw new Error(`City repair did not complete: ${JSON.stringify(repairedCity)}`);

await page.evaluate(() => {
  const { simulation } = window.__globalNations;
  for (let i = 0; i < 4; i += 1) simulation.command({ type: "dev_era" });
  simulation.command({ type: "dev_resources" });
  simulation.command({ type: "research", techId: "modern-0" });
  simulation.command({ type: "research", techId: "modern-1" });
  const player = simulation.nations[0];
  const gridDistance = (a, b) => {
    const ax = a % simulation.world.width;
    const ay = Math.floor(a / simulation.world.width);
    const bx = b % simulation.world.width;
    const by = Math.floor(b / simulation.world.width);
    return Math.hypot(Math.min(Math.abs(ax - bx), simulation.world.width - Math.abs(ax - bx)), ay - by);
  };
  const owned = simulation.world.landCells.filter((cell) => simulation.owner[cell] === player.id
    && simulation.buildings.every((building) => building.integrity <= 0 || gridDistance(cell, building.cell) >= 2));
  const siloCell = owned[0];
  const samCell = owned.find((cell) => gridDistance(cell, siloCell) >= 2);
  if (siloCell === undefined || samCell === undefined) throw new Error("No separated strategic building sites");
  if (!simulation.command({ type: "build", cell: siloCell, building: "silo" })) throw new Error(simulation.commandFailure());
  if (!simulation.command({ type: "build", cell: samCell, building: "sam" })) throw new Error(simulation.commandFailure());
  window.advanceTime(123000);
});
const strategicBuildings = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!strategicBuildings.buildings.some((building) => building.type === "silo" && building.state === "completed")) throw new Error("Missile Silo did not complete");
if (!strategicBuildings.buildings.some((building) => building.type === "sam" && building.state === "completed")) throw new Error("SAM Battery did not complete");

const portCell = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const coastal = simulation.world.landCells.find((cell) => {
    if (simulation.buildings.some((building) => building.cell === cell)) return false;
    const x = cell % simulation.world.width;
    const y = Math.floor(cell / simulation.world.width);
    const adjacent = [y * simulation.world.width + ((x - 1 + simulation.world.width) % simulation.world.width), y * simulation.world.width + ((x + 1) % simulation.world.width)];
    if (y > 0) adjacent.push((y - 1) * simulation.world.width + x);
    if (y < simulation.world.height - 1) adjacent.push((y + 1) * simulation.world.width + x);
    return adjacent.some((next) => simulation.world.terrain[next] === 0);
  });
  if (coastal === undefined) throw new Error("No coastal Port site");
  simulation.owner[coastal] = 1;
  if (!simulation.command({ type: "build", cell: coastal, building: "port" })) throw new Error(simulation.commandFailure());
  window.advanceTime(61000);
  simulation.setSelectedCell(coastal);
  globe.focusCell(coastal, 5.8);
  return coastal;
});
await page.waitForTimeout(100);
await page.click('[data-action="build-warship"]');
const navalBuildings = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!navalBuildings.buildings.some((building) => building.type === "port" && building.cell === portCell && building.state === "completed")) throw new Error("Port did not complete");
if (!navalBuildings.warships.some((ship) => ship.owner === 1)) throw new Error("Port Warship control failed");
await page.evaluate((cell) => {
  const { globe } = window.__globalNations;
  globe.focusCell(cell, 4.15);
  globe.camera.position.setLength(4.15);
  globe.camera.lookAt(0, 0, 0);
  globe.controls.update();
}, portCell);
await page.waitForTimeout(180);
await page.screenshot({ path: shot("warship-port.png") });

await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const target = simulation.nations.find((nation) => nation.kind === "ai" && nation.alive && simulation.owner[nation.capital] === nation.id);
  if (!target) throw new Error("No AI target");
  simulation.command({ type: "launch", cell: target.capital, missile: "atomic" });
  globe.focusCell(target.capital);
  simulation.setSelectedCell(target.capital);
  window.advanceTime(6500);
});
await page.screenshot({ path: shot("missile-flight.png") });
const flight = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!flight.projectiles.some((projectile) => projectile.kind === "atomic")) throw new Error("Atomic missile did not enter flight");

await page.evaluate(() => window.advanceTime(23000));
await page.screenshot({ path: shot("fallout.png") });
const fallout = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (fallout.falloutCellCount < 1) throw new Error("Nuclear impact did not create fallout");

const samTargetCell = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const target = simulation.nations.find((nation) => nation.kind === "ai" && nation.alive && simulation.owner[nation.capital] === nation.id);
  const silo = simulation.buildings.find((building) => building.owner === 1 && building.type === "silo");
  if (!target || !silo) throw new Error("No nation available for SAM scenario");
  target.era = "Space";
  simulation.buildings.push({
    id: 9999, type: "sam", owner: target.id, cell: target.capital, state: "completed",
    progress: 900, buildTicks: 900, integrity: 100, level: 2, wonder: false, cooldownUntil: 0,
  });
  silo.cooldownUntil = simulation.tick;
  if (!simulation.command({ type: "launch", cell: target.capital, missile: "atomic" })) throw new Error("Protected missile launch was rejected");
  globe.focusCell(target.capital);
  simulation.setSelectedCell(target.capital);
  window.advanceTime(6500);
  return target.capital;
});
await page.screenshot({ path: shot("sam-interception.png") });
const interceptionFlight = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!interceptionFlight.projectiles.some((projectile) => projectile.kind === "interceptor")) throw new Error("SAM interceptor did not launch");

await page.evaluate(() => window.advanceTime(10000));
const interception = await page.evaluate((targetCell) => {
  const { simulation } = window.__globalNations;
  return {
    targetFallout: simulation.falloutUntil[targetCell] > simulation.tick,
    intercepted: simulation.events.some((event) => event.message.includes("SAM interceptor destroyed")),
  };
}, samTargetCell);
if (!interception.intercepted || interception.targetFallout) throw new Error("SAM failed to prevent the protected impact");

const saveLoad = await page.evaluate(() => {
  const { simulation } = window.__globalNations;
  simulation.save();
  const savedTick = simulation.tick;
  const savedOwner = simulation.owner[simulation.nations[0].capital];
  window.advanceTime(1000);
  const loaded = simulation.load();
  return { loaded, savedTick, restoredTick: simulation.tick, savedOwner, restoredOwner: simulation.owner[simulation.nations[0].capital] };
});
if (!saveLoad.loaded || saveLoad.savedTick !== saveLoad.restoredTick || saveLoad.savedOwner !== saveLoad.restoredOwner) throw new Error("Save/load did not restore the authoritative snapshot");

await page.click('[data-panel="build"]');
if (!(await page.locator("#panel").isVisible())) throw new Error("Construction panel did not open");
await page.screenshot({ path: shot("build-panel.png") });

if (errors.length) throw new Error(`Browser console errors:\n${errors.join("\n")}`);
await browser.close();
console.log(JSON.stringify({ opening, uiConstruction, uiResearch, construction, completed, strategicBuildings, navalBuildings, flight, fallout, interceptionFlight, interception, saveLoad, errors }, null, 2));
