import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const output = new URL("../artifacts/interaction-upgrade/", import.meta.url);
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
if (await page.locator("#dev-mode").isChecked()) throw new Error("Testing controls must be disabled by default.");
await page.evaluate(() => { document.querySelector("#dev-mode").checked = true; });
await page.click("#start-game");
await page.click('[data-action="confirm-spawn"]');
await page.locator("#attack-population").fill("99");

await page.click('[data-panel="tech"]');
const visibleTechEras = await page.locator(".tech-card em").allTextContents();
if (!visibleTechEras.length || visibleTechEras.some((era) => era !== "Ancient")) {
  throw new Error(`Future Era technology leaked into the Ancient panel: ${JSON.stringify(visibleTechEras)}`);
}
if (await page.locator('[data-action="dev-era"]').count()) throw new Error("Era-bypass control is still visible.");
await page.click('[data-action="close-panel"]');
if (await page.locator("#event-feed").isVisible()) throw new Error("System notifications should not appear in the lower-right communication feed.");

if (await page.locator("#leaderboard").getAttribute("class").then((value) => value?.includes("expanded"))) throw new Error("Leaderboard must begin contracted.");
await page.click('[data-action="toggle-leaderboard"]');
const fullNationCount = await page.evaluate(() => window.__globalNations.simulation.nations.filter((nation) => nation.kind !== "tribe").length);
if (await page.locator(".leader-row").count() !== fullNationCount) throw new Error("Expanded leaderboard does not list every full nation.");
const rankingTargets = await page.evaluate(() => {
  const { simulation } = window.__globalNations;
  const treasuryLeader = simulation.nations.find((nation) => nation.kind === "ai");
  const researchLeader = simulation.nations.find((nation) => nation.kind === "ai" && nation.id !== treasuryLeader?.id);
  if (!treasuryLeader || !researchLeader) throw new Error("Missing leaderboard test nations");
  treasuryLeader.money = 999999;
  researchLeader.totalResearch = 888888;
  window.advanceTime(1000);
  return { treasury: treasuryLeader.name, treasuryId: treasuryLeader.id, research: researchLeader.name };
});
await page.click('[data-leader-sort="money"]');
const treasuryFirst = await page.locator(".leader-row b").first().textContent();
if (treasuryFirst !== rankingTargets.treasury) throw new Error(`Treasury leaderboard sort failed: ${treasuryFirst}`);
await page.locator(`.leader-row[data-nation-id="${rankingTargets.treasuryId}"]`).click();
const leaderboardFocus = await page.evaluate((nationId) => {
  const { simulation, globe } = window.__globalNations;
  return globe.screenPositionForCell(simulation.nations[nationId - 1].capital);
}, rankingTargets.treasuryId);
if (Math.abs(leaderboardFocus.x - 640) > 8 || Math.abs(leaderboardFocus.y - 360) > 8) throw new Error(`Leaderboard Capital focus failed: ${JSON.stringify(leaderboardFocus)}`);
await page.click('[data-leader-sort="research"]');
const researchFirst = await page.locator(".leader-row b").first().textContent();
if (researchFirst !== rankingTargets.research) throw new Error(`Research leaderboard sort failed: ${researchFirst}`);
await page.screenshot({ path: shot("leaderboard-expanded.png") });
await page.click('[data-action="toggle-leaderboard"]');

const visualProfile = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const activeKinds = [...new Set(simulation.world.visualTerrain)].sort((a, b) => a - b);
  return {
    simulationResolution: `${simulation.world.width}x${simulation.world.height}`,
    visualResolution: `${simulation.world.visualWidth}x${simulation.world.visualHeight}`,
    forestCells: [...simulation.world.terrain].filter((terrain) => terrain === 3).length,
    visualForestCells: [...simulation.world.visualTerrain].filter((terrain) => terrain === 3).length,
    tundraCells: [...simulation.world.terrain].filter((terrain) => terrain === 4).length,
    visualTundraCells: [...simulation.world.visualTerrain].filter((terrain) => terrain === 4).length,
    mountainCells: [...simulation.world.terrain].filter((terrain) => terrain === 5).length,
    visualMountainCells: [...simulation.world.visualTerrain].filter((terrain) => terrain === 5).length,
    activeKinds,
    minZoom: globe.controls.minDistance,
    maxZoom: globe.controls.maxDistance,
    pixelRatio: globe.renderer.getPixelRatio(),
    globeSegments: globe.performanceProfile().globeSegments,
    ownershipTexture: globe.performanceProfile().ownershipTexture,
    packedElevation: globe.performanceProfile().packedElevation,
  };
});
if (visualProfile.simulationResolution !== "960x480" || visualProfile.visualResolution !== "2048x1024") throw new Error(`World resolution regression: ${JSON.stringify(visualProfile)}`);
if (visualProfile.forestCells !== 0 || visualProfile.visualForestCells !== 0) throw new Error(`Forest must be fully replaced by Grassland: ${JSON.stringify(visualProfile)}`);
if (visualProfile.tundraCells !== 0 || visualProfile.visualTundraCells !== 0) throw new Error(`Tundra must be fully replaced by Snow: ${JSON.stringify(visualProfile)}`);
if (visualProfile.mountainCells < 1000 || visualProfile.visualMountainCells < 10000) throw new Error(`Mountain coverage is too sparse: ${JSON.stringify(visualProfile)}`);
if (JSON.stringify(visualProfile.activeKinds) !== JSON.stringify([0, 1, 2, 5, 6])) throw new Error(`Unexpected active terrain categories: ${JSON.stringify(visualProfile)}`);
if (visualProfile.minZoom > 3.4 || visualProfile.maxZoom < 15.5 || visualProfile.pixelRatio < 1.5 || visualProfile.pixelRatio > 2 || !["768x384", "1024x512"].includes(visualProfile.globeSegments) || visualProfile.ownershipTexture !== "1920x960" || !visualProfile.packedElevation) throw new Error(`Zoom or performance profile regression: ${JSON.stringify(visualProfile)}`);

const geographyAndHud = await page.evaluate(() => {
  const state = JSON.parse(window.render_game_to_text());
  return {
    rivers: state.majorRivers,
    lakes: state.majorLakes,
    terrain: state.terrainTypes,
    graphics: state.graphics,
  };
});
if (geographyAndHud.rivers.connectedToWaterCount !== geographyAndHud.rivers.count || geographyAndHud.lakes.count < 10) {
  throw new Error(`Water geography is incomplete: ${JSON.stringify(geographyAndHud)}`);
}
if (geographyAndHud.terrain.forest !== 0
  || geographyAndHud.terrain.tundra !== 0
  || geographyAndHud.graphics.simulatedSun !== false
  || geographyAndHud.graphics.castShadows !== false
  || geographyAndHud.graphics.atmosphereShell !== false
  || geographyAndHud.graphics.viewDependentSurfaceLighting !== false
  || geographyAndHud.graphics.globeIllumination !== "constant unlit color; no sun, normal, view-angle, or rim brightness") {
  throw new Error(`Terrain removal or equal illumination failed: ${JSON.stringify(geographyAndHud)}`);
}
await page.hover("#hud-population-resource");
if (!(await page.locator("#population-tooltip").textContent())?.includes("From land") || !(await page.locator("#population-tooltip").textContent())?.includes("From cities")) {
  throw new Error("Population hover breakdown is incomplete.");
}
await page.hover("#hud-treasury-resource");
const treasuryHover = await page.locator("#treasury-tooltip").textContent();
if (!treasuryHover?.includes("Population taxes") || !treasuryHover.includes("Trade") || !treasuryHover.includes("Warship piracy")) {
  throw new Error(`Treasury hover breakdown is incomplete: ${treasuryHover}`);
}

const alliedTarget = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const ally = simulation.nations.find((nation) => nation.kind === "ai" && nation.alive);
  if (!ally) throw new Error("No AI nation for alliance test");
  simulation.command({ type: "diplomacy", nationId: ally.id, action: "alliance" });
  simulation.setSelectedCell(ally.capital);
  globe.focusCell(ally.capital, 5.8);
  window.advanceTime(100);
  return { id: ally.id, cell: ally.capital, point: globe.screenPositionForCell(ally.capital) };
});
await page.waitForTimeout(150);
const foreignInspector = await page.locator("#inspector").textContent();
if (!foreignInspector?.includes("Population") || !foreignInspector.includes("Treasury") || !foreignInspector.includes("Allied nation")) {
  throw new Error(`Foreign nation inspector is incomplete: ${foreignInspector}`);
}
if (!(await page.locator(".alliance-heart").isVisible())) throw new Error("Allied territory label is missing its heart icon.");
await page.mouse.click(alliedTarget.point.x, alliedTarget.point.y, { button: "right" });
await page.waitForTimeout(100);
if (await page.locator('[data-radial-action="attack"]').count()) throw new Error("Allied territory still exposes Attack.");
if (!(await page.locator('[data-radial-action="betray"]').isVisible())) throw new Error("Allied territory does not expose the required break-alliance action.");
await page.click('[data-radial-action="betray"]');

const neutralCampaignTarget = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const world = simulation.world;
  const around = (cell) => {
    const x = cell % world.width;
    const y = Math.floor(cell / world.width);
    const cells = [y * world.width + ((x - 1 + world.width) % world.width), y * world.width + ((x + 1) % world.width)];
    if (y > 0) cells.push((y - 1) * world.width + x);
    if (y < world.height - 1) cells.push((y + 1) * world.width + x);
    return cells;
  };
  globe.focusCell(simulation.nations[0].capital);
  for (const owned of world.landCells) {
    if (simulation.owner[owned] !== 1) continue;
    for (const cell of around(owned)) {
      if (world.terrain[cell] === 0 || world.riverMask?.[cell] || simulation.owner[cell] !== 0) continue;
      const point = globe.screenPositionForCell(cell);
      if (point.visible && point.x > 100 && point.x < 960 && point.y > 100 && point.y < 610) return { cell, point };
    }
  }
  throw new Error("No visible neutral land border for continuous campaign");
});
await page.mouse.click(neutralCampaignTarget.point.x, neutralCampaignTarget.point.y, { button: "right" });
await page.waitForTimeout(100);
if (!(await page.locator('[data-radial-action="attack-all"]').isVisible())) throw new Error("Neutral land does not expose All fronts.");
await page.click('[data-radial-action="attack-all"]');
const neutralCampaign = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
const playerNeutralCampaigns = neutralCampaign.attackFronts.filter((front) => front.attacker === 1);
if (playerNeutralCampaigns.length < 1 || playerNeutralCampaigns.some((front) => !front.continuousCampaign || front.defender !== 0)) {
  throw new Error(`Neutral continuous campaign failed: ${JSON.stringify(neutralCampaign.attackFronts)}`);
}
await page.evaluate(() => window.__globalNations.simulation.command({ type: "stop_attacks" }));

const attackTarget = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  for (const nation of simulation.nations) if (nation.kind !== "human") nation.aiNextTick = Number.MAX_SAFE_INTEGER;
  const world = simulation.world;
  const neighbors = (cell) => {
    const x = cell % world.width;
    const y = Math.floor(cell / world.width);
    const result = [y * world.width + ((x - 1 + world.width) % world.width), y * world.width + ((x + 1) % world.width)];
    if (y > 0) result.push((y - 1) * world.width + x);
    if (y < world.height - 1) result.push((y + 1) * world.width + x);
    return result;
  };
  globe.focusCell(simulation.nations[0].capital);
  let fallback;
  for (const owned of world.landCells) {
    if (simulation.owner[owned] !== 1) continue;
    for (const cell of neighbors(owned)) {
      if (world.terrain[cell] === 0 || world.riverMask?.[cell] || simulation.owner[cell] === 1) continue;
      const point = globe.screenPositionForCell(cell);
      if (!point.visible || point.x <= 100 || point.x >= 960 || point.y <= 100 || point.y >= 610) continue;
      fallback ??= { cell, point, deep: false };
      const ox = owned % world.width;
      const oy = Math.floor(owned / world.width);
      const cx = cell % world.width;
      const cy = Math.floor(cell / world.width);
      const dx = cx === ox ? 0 : ((cx - ox + world.width) % world.width) === 1 ? 1 : -1;
      const dy = cy - oy;
      let target = cell;
      const routeCells = [cell];
      let valid = true;
      for (let depth = 0; depth < 7; depth += 1) {
        const tx = (target % world.width + dx + world.width) % world.width;
        const ty = Math.floor(target / world.width) + dy;
        if (ty < 0 || ty >= world.height) { valid = false; break; }
        const next = ty * world.width + tx;
        if (world.terrain[next] === 0 || world.riverMask?.[next] || simulation.owner[next] !== simulation.owner[cell]) { valid = false; break; }
        target = next;
        routeCells.push(next);
      }
      if (!valid) continue;
      const deepPoint = globe.screenPositionForCell(target);
      if (deepPoint.visible && deepPoint.x > 100 && deepPoint.x < 960 && deepPoint.y > 100 && deepPoint.y < 610) {
        if (simulation.owner[cell] === 0) {
          const foreign = simulation.nations.find((nation) => nation.kind === "ai");
          if (!foreign) throw new Error("No foreign nation for attack command test");
          for (const routeCell of routeCells) simulation.owner[routeCell] = foreign.id;
          foreign.land += routeCells.length;
          simulation.ownershipRevision += 1;
          simulation.frontierRevision = -1;
        }
        globe.focusCell(target, 5.8);
        return { cell: target, point: globe.screenPositionForCell(target), deep: true, owner: simulation.owner[target] };
      }
    }
  }
  if (fallback) return fallback;
  throw new Error("No visible adjacent attack target");
});
if (!attackTarget.deep) throw new Error(`Could not exercise a deep connected-region click: ${JSON.stringify(attackTarget)}`);
await page.mouse.click(attackTarget.point.x, attackTarget.point.y);
const selectedOnly = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (selectedOnly.player.activeFronts !== 0) throw new Error("Left-click issued an attack instead of only selecting.");
if (!(await page.locator("#shortcut-bar").isVisible())) throw new Error("Bottom keyboard shortcut legend is missing.");
await page.keyboard.press("1");
const shortcutArmed = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (shortcutArmed.activeShortcut !== "1-attack") throw new Error(`Attack shortcut did not arm: ${JSON.stringify(shortcutArmed.activeShortcut)}`);
await page.mouse.click(attackTarget.point.x, attackTarget.point.y);
const shortcutAttack = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (shortcutAttack.player.activeFronts !== 1 || shortcutAttack.activeShortcut !== null) throw new Error(`1 + left-click attack failed: ${JSON.stringify(shortcutAttack)}`);
await page.evaluate(() => window.__globalNations.simulation.command({ type: "stop_attacks" }));
await page.mouse.click(attackTarget.point.x, attackTarget.point.y, { button: "right" });
await page.waitForTimeout(150);
if (!(await page.locator("#radial-menu").isVisible())) throw new Error("Right-click radial menu did not open.");
if (!(await page.locator('[data-radial-action="attack-all"]').isVisible())) throw new Error("All-front attack command is missing for another nation.");
await page.screenshot({ path: shot("radial-menu.png") });
await page.click('[data-radial-action="attack"]');
const attackState = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (attackState.attackCommitment !== 0.99 || attackState.player.activeFronts !== 1 || attackState.selected.cell !== attackTarget.cell) {
  throw new Error(`Right-click attack failed: ${JSON.stringify({ attackTarget, attackState })}`);
}
if (attackState.attackFronts[0].frontCell === attackTarget.cell) throw new Error("Deep click was not resolved back to a reachable border front.");
const attackLabel = await page.locator(".attack-troop-label:visible").textContent();
if (!attackLabel || !attackLabel.match(/\d/)) throw new Error("Committed population label did not appear at the attack front.");
if (attackState.player.population >= 7600) throw new Error(`Attack population was not reserved from the home population: ${JSON.stringify(attackState.player)}`);
// Allow the deliberately slower 1–5 second population-scaled advance.
await page.evaluate(() => window.advanceTime(5100));
const capturedState = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (capturedState.player.landCells <= attackState.player.landCells) throw new Error(`Captured territory did not become player land: ${JSON.stringify({ attackState, capturedState })}`);
await page.screenshot({ path: shot("click-attack.png") });
await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  globe.focusCell(simulation.nations[0].capital);
  globe.camera.position.setLength(4.3);
  globe.camera.lookAt(0, 0, 0);
  globe.controls.update();
});
await page.screenshot({ path: shot("captured-territory-closeup.png") });

await page.keyboard.press("Space");
const overlaysHidden = await page.evaluate(() => JSON.parse(window.render_game_to_text()).ownershipShadersVisible);
if (overlaysHidden !== false) throw new Error("Space did not hide ownership shaders.");
await page.keyboard.press("Space");
const overlaysVisible = await page.evaluate(() => JSON.parse(window.render_game_to_text()).ownershipShadersVisible);
if (overlaysVisible !== true) throw new Error("Space did not restore ownership shaders.");

await page.click('[data-action="focus-self"]');
const ownCapitalFocus = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  return { distance: globe.camera.position.length(), point: globe.screenPositionForCell(simulation.nations[0].capital) };
});
if (Math.abs(ownCapitalFocus.point.x - 640) > 8 || Math.abs(ownCapitalFocus.point.y - 360) > 8 || ownCapitalFocus.distance > 5.9) {
  throw new Error(`HUD Capital focus failed: ${JSON.stringify(ownCapitalFocus)}`);
}

const waterTarget = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  simulation.command({ type: "stop_attacks" });
  for (let cell = 0; cell < simulation.world.terrain.length; cell += 1) {
    if (simulation.world.terrain[cell] !== 0) continue;
    const y = Math.floor(cell / simulation.world.width);
    const lat = 90 - ((y + 0.5) / simulation.world.height) * 180;
    if (Math.abs(lat) > 65) continue;
    globe.focusCell(cell);
    const point = globe.screenPositionForCell(cell);
    if (point.visible && point.x > 110 && point.x < 940 && point.y > 105 && point.y < 600) return { cell, point };
  }
  throw new Error("No visible ocean cell");
});
await page.mouse.click(waterTarget.point.x, waterTarget.point.y);
await page.waitForTimeout(100);
const waterState = await page.evaluate((cell) => ({ state: JSON.parse(window.render_game_to_text()), owner: window.__globalNations.simulation.owner[cell] }), waterTarget.cell);
if (waterState.owner !== 0 || waterState.state.selected.terrain !== "Ocean") throw new Error(`Water ownership guard failed: ${JSON.stringify({ waterTarget, waterState })}`);
const waterTimeBefore = await page.evaluate(() => window.__globalNations.globe.globe.material.uniforms.time.value);
await page.screenshot({ path: shot("water-waves-a.png") });
await page.waitForTimeout(500);
const waterTimeAfter = await page.evaluate(() => window.__globalNations.globe.globe.material.uniforms.time.value);
await page.screenshot({ path: shot("water-waves-b.png") });
if (waterTimeAfter - waterTimeBefore < 0.25) throw new Error(`Water animation did not advance: ${waterTimeBefore} -> ${waterTimeAfter}`);

const focusCapital = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const nation = simulation.nations.find((candidate) => candidate.kind === "ai" && candidate.alive && candidate.land > 1);
  if (!nation) throw new Error("No AI nation for capital focus test");
  const territory = simulation.world.landCells.find((cell) => simulation.owner[cell] === nation.id && cell !== nation.capital);
  if (territory === undefined) throw new Error("No non-capital territory for focus test");
  simulation.setSelectedCell(territory);
  globe.focusCell(simulation.nations[0].capital);
  return nation.capital;
});
await page.waitForTimeout(150);
await page.click('[data-action="focus"]');
const focusState = await page.evaluate((capital) => {
  const { simulation, globe } = window.__globalNations;
  return { selected: simulation.selectedCell, point: globe.screenPositionForCell(capital) };
}, focusCapital);
if (focusState.selected !== focusCapital || Math.abs(focusState.point.x - 640) > 8 || Math.abs(focusState.point.y - 360) > 8) {
  throw new Error(`Focus Capital Building failed: ${JSON.stringify(focusState)}`);
}

const fleetTarget = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  globe.camera.position.setLength(7.35);
  globe.camera.lookAt(0, 0, 0);
  globe.controls.update();
  const world = simulation.world;
  const toLonLat = (cell) => {
    const x = cell % world.width;
    const y = Math.floor(cell / world.width);
    return { lon: ((x + 0.5) / world.width) * 360 - 180, lat: 90 - ((y + 0.5) / world.height) * 180 };
  };
  const distance = (a, b) => {
    const p1 = toLonLat(a);
    const p2 = toLonLat(b);
    const rad = Math.PI / 180;
    const dLat = (p2.lat - p1.lat) * rad;
    const dLon = (p2.lon - p1.lon) * rad;
    const value = Math.sin(dLat / 2) ** 2 + Math.cos(p1.lat * rad) * Math.cos(p2.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
  };
  const adjacentOcean = (cell) => {
    const x = cell % world.width;
    const y = Math.floor(cell / world.width);
    const candidates = [y * world.width + ((x - 1 + world.width) % world.width), y * world.width + ((x + 1) % world.width)];
    if (y > 0) candidates.push((y - 1) * world.width + x);
    if (y < world.height - 1) candidates.push((y + 1) * world.width + x);
    return candidates.some((next) => world.terrain[next] === 0);
  };
  const coasts = world.landCells.filter((cell) => adjacentOcean(cell) && Math.abs(toLonLat(cell).lat) < 60 && world.terrain[cell] !== 6);
  let selected;
  for (let sourceIndex = 0; sourceIndex < coasts.length && !selected; sourceIndex += 9) {
    const source = coasts[sourceIndex];
    for (let targetIndex = sourceIndex + 5; targetIndex < coasts.length; targetIndex += 11) {
      const target = coasts[targetIndex];
      const km = distance(source, target);
      if (km < 900 || km > 3000) continue;
      globe.focusCell(source);
      const point = globe.screenPositionForCell(target);
      if (point.visible && point.x > 100 && point.x < 960 && point.y > 105 && point.y < 600) {
        selected = { source, target, point, km };
        break;
      }
    }
  }
  if (!selected) throw new Error("No suitable visible naval route");
  simulation.owner[selected.source] = 1;
  simulation.owner[selected.target] = 0;
  simulation.command({ type: "dev_resources" });
  simulation.nations[0].era = "Space";
  simulation.setSelectedCell(selected.source);
  globe.focusCell(selected.target);
  selected.point = globe.screenPositionForCell(selected.target);
  return selected;
});
await page.waitForTimeout(220);
fleetTarget.point = await page.evaluate((cell) => window.__globalNations.globe.screenPositionForCell(cell), fleetTarget.target);
await page.locator("#attack-population").fill("1");
await page.click('[data-action="fleet"]');
await page.mouse.click(fleetTarget.point.x, fleetTarget.point.y, { button: "right" });
await page.waitForTimeout(100);
const fleetLaunch = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (fleetLaunch.attackCommitment !== 0.01 || fleetLaunch.navalExpeditions.length !== 1 || fleetLaunch.navalExpeditions[0].committedPopulation !== 500) {
  throw new Error(`Fleet launch failed: ${JSON.stringify(fleetLaunch)}`);
}
await page.evaluate(() => {
  const fleet = window.__globalNations.simulation.navalExpeditions.find((expedition) => expedition.active);
  window.advanceTime(Math.max(100, (fleet.arrivalTick - window.__globalNations.simulation.tick) * 50));
});
await page.screenshot({ path: shot("fleet-crossing.png") });
const fleetMidpoint = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (fleetMidpoint.navalExpeditions.length !== 1) throw new Error("Fleet was not visible in transit");
await page.click('[data-action="retreat-fleet"]');
const fleetReturn = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (!fleetReturn.navalExpeditions[0]?.retreating) throw new Error(`Fleet return order failed: ${JSON.stringify(fleetReturn.navalExpeditions)}`);
await page.evaluate(() => {
  const fleet = window.__globalNations.simulation.navalExpeditions.find((expedition) => expedition.active);
  window.advanceTime((fleet.retreatArrivalTick - window.__globalNations.simulation.tick + 2) * 100);
});
const launchedTargetCell = fleetLaunch.navalExpeditions[0].targetCell;
const fleetLanding = await page.evaluate((target) => ({ owner: window.__globalNations.simulation.owner[target], state: JSON.parse(window.render_game_to_text()) }), launchedTargetCell);
if (fleetLanding.owner === 1 || fleetLanding.state.navalExpeditions.length !== 0) throw new Error(`Fleet return failed: ${JSON.stringify(fleetLanding)}`);

await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const mountain = simulation.world.landCells.find((cell) => {
    const y = Math.floor(cell / simulation.world.width);
    const lat = 90 - ((y + 0.5) / simulation.world.height) * 180;
    return simulation.world.terrain[cell] === 5 && Math.abs(lat) < 58;
  });
  if (mountain === undefined) throw new Error("No mountain cell for terrain close-up");
  simulation.setSelectedCell(mountain);
  globe.focusCell(mountain);
  globe.camera.position.setLength(5.1);
  globe.camera.lookAt(0, 0, 0);
  globe.controls.update();
});
await page.screenshot({ path: shot("terrain-closeup.png") });

const islandState = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const world = simulation.world;
  const visited = new Uint8Array(world.terrain.length);
  const around = (cell) => {
    const x = cell % world.width;
    const y = Math.floor(cell / world.width);
    const cells = [y * world.width + ((x - 1 + world.width) % world.width), y * world.width + ((x + 1) % world.width)];
    if (y > 0) cells.push((y - 1) * world.width + x);
    if (y < world.height - 1) cells.push((y + 1) * world.width + x);
    return cells;
  };
  let island;
  for (const start of world.landCells) {
    if (visited[start]) continue;
    const component = [start];
    visited[start] = 1;
    for (let head = 0; head < component.length; head += 1) {
      for (const next of around(component[head])) {
        if (visited[next] || world.terrain[next] === 0 || world.riverMask?.[next]) continue;
        visited[next] = 1;
        component.push(next);
      }
    }
    if (component.length >= 2 && component.length <= 40) {
      const y = Math.floor(component[0] / world.width);
      const latitude = 90 - ((y + 0.5) / world.height) * 180;
      if (Math.abs(latitude) < 62) {
        island = component;
        break;
      }
    }
  }
  if (!island) throw new Error("No preserved small-island component found");
  for (const cell of island) simulation.owner[cell] = simulation.playerId;
  simulation.nations[0].land += island.length;
  simulation.ownershipRevision += 1;
  simulation.mapRevision += 1;
  const focus = island[Math.floor(island.length / 2)];
  simulation.setSelectedCell(focus);
  globe.focusCell(focus, 4.6);
  return { focus, cells: island, size: island.length };
});
await page.waitForTimeout(450);
await page.screenshot({ path: shot("small-island-shader.png") });
const islandCoverage = await page.evaluate((island) => ({
  ownedCells: island.cells.filter((cell) => window.__globalNations.simulation.owner[cell] === 1).length,
  point: window.__globalNations.globe.screenPositionForCell(island.focus),
}), islandState);
if (islandCoverage.ownedCells !== islandState.size || Math.abs(islandCoverage.point.x - 640) > 8 || Math.abs(islandCoverage.point.y - 360) > 8) {
  throw new Error(`Small-island ownership coverage failed: ${JSON.stringify({ islandState, islandCoverage })}`);
}

const riverScenario = await page.evaluate(() => {
  const { simulation, globe } = window.__globalNations;
  const world = simulation.world;
  const playable = new Set(world.landCells);
  const around = (cell) => {
    const x = cell % world.width;
    const y = Math.floor(cell / world.width);
    const cells = [y * world.width + ((x - 1 + world.width) % world.width), y * world.width + ((x + 1) % world.width)];
    if (y > 0) cells.push((y - 1) * world.width + x);
    if (y < world.height - 1) cells.push((y + 1) * world.width + x);
    return cells;
  };
  let route;
  for (const river of world.rivers ?? []) {
    for (let sourceIndex = 0; sourceIndex < river.cells.length && !route; sourceIndex += 1) {
      const source = around(river.cells[sourceIndex]).find((cell) => playable.has(cell) && !world.riverMask[cell]);
      if (source === undefined) continue;
      for (let targetIndex = sourceIndex + 4; targetIndex < Math.min(river.cells.length, sourceIndex + 32); targetIndex += 1) {
        const target = around(river.cells[targetIndex]).find((cell) => playable.has(cell) && !world.riverMask[cell] && cell !== source);
        if (target !== undefined) {
          route = { riverId: river.id, riverName: river.name, source, target, channel: river.cells[Math.floor((sourceIndex + targetIndex) / 2)] };
          break;
        }
      }
    }
    if (route) break;
  }
  if (!route) throw new Error("No navigable major-river banks were generated");
  simulation.owner[route.source] = simulation.playerId;
  simulation.owner[route.target] = 0;
  simulation.nations[0].land += 1;
  simulation.nations[0].population = Math.max(simulation.nations[0].population, 20000);
  simulation.ownershipRevision += 1;
  simulation.mapRevision += 1;
  simulation.setSelectedCell(route.target);
  globe.focusCell(route.target, 3.8);
  return { ...route, point: globe.screenPositionForCell(route.target) };
});
await page.locator("#attack-population").fill("12");
await page.mouse.click(riverScenario.point.x, riverScenario.point.y, { button: "right" });
await page.locator('[data-radial-action="fleet"]').click();
await page.waitForTimeout(250);
const riverFleet = await page.evaluate((channel) => {
  const { simulation } = window.__globalNations;
  simulation.setSelectedCell(channel);
  return { channelOwner: simulation.owner[channel], state: JSON.parse(window.render_game_to_text()) };
}, riverScenario.channel);
if (riverFleet.channelOwner !== 0 || riverFleet.state.selected.river !== riverScenario.riverName || riverFleet.state.selected.claimable !== false) {
  throw new Error(`River ownership/inspection failed: ${JSON.stringify(riverFleet)}`);
}
const activeRiverFleet = riverFleet.state.navalExpeditions.find((fleet) => fleet.routeKind === "river");
if (!activeRiverFleet || activeRiverFleet.riverName !== riverScenario.riverName || activeRiverFleet.routeCellCount < 3) {
  throw new Error(`River fleet routing failed: ${JSON.stringify(riverFleet.state.navalExpeditions)}`);
}
await page.screenshot({ path: shot("river-fleet-satellite.png") });
await page.keyboard.press("Space");
await page.waitForTimeout(250);
const terrainModeState = await page.evaluate(() => JSON.parse(window.render_game_to_text()));
if (terrainModeState.viewMode !== "strategic-review" || terrainModeState.ownershipShadersVisible) {
  throw new Error(`Strategic Review toggle failed: ${JSON.stringify(terrainModeState.viewMode)}`);
}
await page.screenshot({ path: shot("river-terrain-types.png") });
await page.keyboard.press("Space");

if (errors.length) throw new Error(`Browser console errors:\n${errors.join("\n")}`);
await browser.close();
console.log(JSON.stringify({ visualProfile, neutralCampaignTarget, neutralCampaign, attackTarget, attackLabel, attackState, capturedState, overlaysHidden, overlaysVisible, ownCapitalFocus, waterTarget, waterState, focusCapital, focusState, fleetTarget, fleetLaunch, fleetMidpoint, fleetReturn, fleetLanding, islandState, islandCoverage, riverScenario, riverFleet, terrainModeState, errors }, null, 2));
