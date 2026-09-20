import "./style.css";
import { TERRAIN_INFO } from "./game/data";
import { GlobeRenderer } from "./game/renderer";
import { RoomSimulation } from "./game/simulation";
import { mutualBattleZones } from "./game/combat-visuals";
import { EXPANSION_REFERENCE } from "./game/expansion";
import { GameUI } from "./game/ui";
import { FriendRoomClient } from "./game/friends";
import { MAJOR_LAKES, createWorld, cellToLonLat, isPlayableLand, neighbors, riverNameAt } from "./game/world";
import { NETWORK_BROADCAST_TICKS, TICKS_PER_SECOND, type GameConfig, type GameSummary, TerrainKind } from "./game/types";

declare global {
  interface Window {
    render_game_to_text: () => string;
    advanceTime: (ms: number) => void;
    __globalNations: {
      simulation: RoomSimulation;
      globe: GlobeRenderer;
      start: (config?: Partial<GameConfig>) => void;
    };
  }
}

const app = document.querySelector<HTMLElement>("#app");
if (!app) throw new Error("Missing #app root");

const world = createWorld(42);
const terrainTypeCounts = new Uint32Array(TerrainKind.Snow + 1);
for (const kind of world.visualTerrain ?? world.terrain) terrainTypeCounts[kind] += 1;
const simulation = new RoomSimulation(world);
const ui = new GameUI(app, simulation, world);
const canvasHost = app.querySelector<HTMLElement>("#canvas-host");
if (!canvasHost) throw new Error("Missing globe canvas host");
const globe = new GlobeRenderer(canvasHost, world, simulation);
const friends = new FriendRoomClient();

let textureRevision = -1;
let lastTextureUploadMs = -Infinity;
let cachedSummary: GameSummary | null = null;
let lastFrame = performance.now();
let lastRenderMs = -Infinity;
let accumulator = 0;
let manualTimeRemainder = 0;
let lastCommandRevision = -1;
const RENDER_INTERVAL_MS = 1000 / globe.targetFramesPerSecond();
const OWNERSHIP_UPLOAD_INTERVAL_MS = globe.performanceProfile().performanceMode ? 320 : 220;
const STATE_REFRESH_TICKS = 2;

function refresh(force = false): void {
  const summaryChanged = force
    || !cachedSummary
    || lastCommandRevision !== simulation.commandRevision
    || cachedSummary.paused !== simulation.paused
    || simulation.tick - cachedSummary.tick >= STATE_REFRESH_TICKS
    || cachedSummary.selectedCell !== simulation.selectedCell
    || cachedSummary.mode !== simulation.mode;
  if (summaryChanged) {
    cachedSummary = simulation.summary();
    lastCommandRevision = simulation.commandRevision;
  }
  const summary = cachedSummary!;
  const now = performance.now();
  if (textureRevision !== simulation.mapRevision && (textureRevision < 0 || now - lastTextureUploadMs >= OWNERSHIP_UPLOAD_INTERVAL_MS)) {
    globe.updateTextures(summary.nations, summary.encirclements);
    textureRevision = simulation.mapRevision;
    lastTextureUploadMs = now;
  }
  if (summaryChanged) ui.update(summary);
  if (force || now - lastRenderMs >= RENDER_INTERVAL_MS) {
    globe.render(now / 1000, summary);
    lastRenderMs = now;
  }
}

function startGame(config?: Partial<GameConfig>): void {
  manualTimeRemainder = 0;
  accumulator = 0;
  const complete: GameConfig = {
    seed: config?.seed ?? 42,
    aiCount: config?.aiCount ?? 7,
    tribeCount: config?.tribeCount ?? 50,
    difficulty: config?.difficulty ?? "beginner",
    tutorial: config?.tutorial ?? true,
    playerName: config?.playerName ?? "Aurora Republic",
    playerColor: config?.playerColor ?? "#48a8ff",
    playerFlag: config?.playerFlag ?? "🇺🇸",
    devMode: config?.devMode ?? false,
  };
  simulation.start(complete);
  globe.focusCell(simulation.reservedCell);
}

ui.onStart((config) => startGame(config));
ui.onResume(() => {
  if (simulation.load()) {
    ui.showGame();
    const player = simulation.nations[simulation.playerId - 1];
    if (player?.capital >= 0) globe.focusCell(player.capital);
    refresh(true);
  }
});
ui.onFocus((cell) => {
  simulation.setSelectedCell(cell);
  globe.focusCell(cell, 5.8);
  refresh(true);
});
ui.onToggleOwnership(() => globe.toggleOwnership());
ui.onHostFriends((name, color, flag) => friends.hostRoom(name, color, flag));
ui.onJoinFriends((code, name, color, flag) => friends.joinRoom(code, name, color, flag));
ui.onStartFriends((config) => friends.startMatch(config));
friends.onState((state) => ui.updateFriendLobby(state));
friends.onStart((config, players, localPlayerId) => {
  simulation.startFriendMatch(config, players, localPlayerId);
  ui.showGame();
  const player = simulation.nations[simulation.playerId - 1];
  if (player?.capital >= 0) globe.focusCell(player.capital, 5.8);
  refresh(true);
});
friends.onCommand((playerId, command) => {
  simulation.executeRemoteCommand(playerId, command);
  refresh(true);
});
simulation.onLocalCommand((playerId, command, tick) => friends.sendCommand(playerId, command, tick));
globe.onSelect((cell, rawCell) => {
  if (!ui.handleCell(cell, rawCell)) simulation.setSelectedCell(cell);
  refresh(true);
});
globe.onCommand((cell, clientX, clientY) => {
  ui.handleCommandCell(cell, clientX, clientY);
  refresh(true);
});
globe.onEntitySelect((kind, id) => {
  const selected = ui.handleEntity(kind, id);
  refresh(true);
  return selected;
});

function gameLoop(now: number): void {
  const delta = Math.min(250, now - lastFrame);
  lastFrame = now;
  if (!simulation.paused && simulation.mode !== "menu") {
    accumulator += delta * simulation.speed;
    while (accumulator >= 100) {
      simulation.step(1);
      if (simulation.networkFrameDue()) friends.sendHeartbeat(simulation.tick, simulation.stateHash());
      accumulator -= 100;
    }
  }
  refresh();
  requestAnimationFrame(gameLoop);
}
requestAnimationFrame(gameLoop);

window.advanceTime = (ms: number): void => {
  if (!Number.isFinite(ms) || ms < 0) return;
  manualTimeRemainder += ms;
  const ticks = Math.floor((manualTimeRemainder + 1e-8) / 100);
  manualTimeRemainder = Math.max(0, manualTimeRemainder - ticks * 100);
  const wasPaused = simulation.paused;
  simulation.paused = false;
  simulation.step(ticks);
  simulation.paused = wasPaused;
  refresh(true);
};

window.render_game_to_text = (): string => {
  const summary = simulation.summary();
  const selectedRiver = summary.selectedCell >= 0 ? riverNameAt(summary.selectedCell, world) : undefined;
  const selected = summary.selectedCell >= 0 ? {
    cell: summary.selectedCell,
    coordinate: cellToLonLat(summary.selectedCell, world),
    terrain: selectedRiver ? "Major River" : TERRAIN_INFO[world.terrain[summary.selectedCell] as TerrainKind].name,
    river: selectedRiver ?? null,
    claimable: isPlayableLand(summary.selectedCell, world),
    ownerId: simulation.owner[summary.selectedCell],
    falloutSeconds: Math.max(0, (simulation.falloutUntil[summary.selectedCell] - summary.tick) / 10),
  } : null;
  return JSON.stringify({
    coordinateSystem: "Earth longitude -180..180 eastward; latitude -90..90 northward; simulation cells are edge-adjacent with longitude wrapping. Major river channels are unclaimable waterways and interrupt land adjacency.",
    worldResolution: `${world.width}x${world.height}`,
    majorRivers: {
      count: world.rivers?.length ?? 0,
      navigable: true,
      interconnectedThroughWater: true,
      connectedToWaterCount: world.rivers?.filter((river) => {
        const endpoint = river.cells.at(-1);
        return endpoint !== undefined && neighbors(endpoint, world).some((cell) => world.terrain[cell] === TerrainKind.Ocean);
      }).length ?? 0,
      unclaimableCells: world.riverMask?.reduce((count, value) => count + (value > 0 ? 1 : 0), 0) ?? 0,
    },
    majorLakes: { count: MAJOR_LAKES.length, names: MAJOR_LAKES.map((lake) => lake.name) },
    terrainTypes: {
      grassland: terrainTypeCounts[TerrainKind.Open],
      desert: terrainTypeCounts[TerrainKind.Desert],
      mountain: terrainTypeCounts[TerrainKind.Mountain],
      snow: terrainTypeCounts[TerrainKind.Snow],
      forest: terrainTypeCounts[TerrainKind.Forest],
      tundra: terrainTypeCounts[TerrainKind.Tundra],
    },
    combatRules: {
      conventionalDefenderPopulationLoss: false,
      expansionReference: EXPANSION_REFERENCE,
      expansionTickMilliseconds: 100,
      expansionBudgetPerTick: 1,
      populationScaledCapturePace: "OpenFront tick-fraction formula: committed force, defender reserve, local front width, terrain, territory size, Fortress and fallout",
      desertAttackerLoss: "1.5x",
      mountainAttackerLoss: "2.5x",
      alliedTargetsRequireAllianceBreak: true,
      warshipsDestroyTransportFleetsBeforeLanding: true,
      attackerLossFactors: ["terrain", "defender population density", "technology", "general", "Fortress", "Capital", "encirclement", "fallout"],
      defenderPopulationReachesZeroOnlyOnTerritorialElimination: true,
    },
    mode: summary.mode,
    tick: summary.tick,
    paused: summary.paused,
    speed: summary.speed,
    replayHash: simulation.stateHash(),
    attackCommitment: ui.attackFraction(),
    spawnSeconds: summary.spawnSeconds,
    selected,
    player: summary.player ? {
      id: summary.player.id, name: summary.player.name, era: summary.player.era,
      flag: summary.player.emblem,
      population: Math.round(summary.player.population), maxPopulation: Math.round(summary.player.maxPopulation),
      populationGrowthPerSecond: simulation.populationGrowthPerSecond(summary.player.id),
      money: Math.round(summary.player.money), research: Math.round(summary.player.research),
      totalResearch: Math.round(summary.player.totalResearch), landCells: summary.player.land,
      activeFronts: summary.attacks.filter((attack) => attack.attacker === summary.playerId).length,
      technologies: summary.player.techs.length,
      populationCapacityBreakdown: simulation.populationBreakdown(summary.player.id),
      treasuryIncomePerSecond: simulation.treasuryBreakdown(summary.player.id),
      researchIncomePerSecond: simulation.researchBreakdown(summary.player.id),
      matchStats: summary.player.stats,
      eraUpgrade: summary.player.eraUpgradeTarget ? {
        target: summary.player.eraUpgradeTarget,
        secondsRemaining: Math.max(0, ((summary.player.eraUpgradeCompleteTick ?? summary.tick) - summary.tick) / TICKS_PER_SECOND),
      } : null,
    } : null,
    visibleNations: summary.nations.filter((nation) => nation.alive && nation.kind !== "tribe").slice(0, 20).map((nation) => ({
      id: nation.id, name: nation.name, kind: nation.kind, era: nation.era, land: nation.land,
      population: Math.round(nation.population), treasury: Math.round(nation.money),
      flag: nation.emblem, alliedWithPlayer: nation.allies.includes(summary.playerId),
      tradingWithPlayer: nation.tradePartners.includes(summary.playerId),
    })),
    leaderboard: {
      ...ui.leaderboardState(),
      rows: summary.nations
        .filter((nation) => nation.kind !== "tribe")
        .slice()
        .sort((a, b) => {
          const sort = ui.leaderboardState().sort;
          return sort === "land" ? b.land - a.land : sort === "money" ? b.money - a.money : b.totalResearch - a.totalResearch;
        })
        .slice(0, 10)
        .map((nation) => ({ id: nation.id, name: nation.name, land: nation.land, treasury: Math.round(nation.money), totalResearch: Math.round(nation.totalResearch) })),
    },
    activeShortcut: ui.activeShortcut(),
    selectedNation: summary.nations.find((nation) => nation.id === summary.selectedNation)?.name ?? null,
    buildings: summary.buildings.filter((building) => building.owner === summary.playerId || building.cell === summary.selectedCell).map((building) => ({ id: building.id, type: building.type, state: building.state, level: building.level, queuedUpgrades: building.queuedUpgrades ?? 0, cell: building.cell, progress: Math.round((building.progress / Math.max(1, building.buildTicks)) * 100) })),
    attackFronts: summary.attacks.map((attack) => ({ id: attack.id, attacker: attack.attacker, defender: attack.defender, targetCell: attack.targetCell, frontCell: attack.frontCell, commitment: attack.commitment, initialPopulation: attack.initialTroops, committedPopulation: Math.round(attack.troops), defendingPopulation: Math.round(attack.defendingTroops ?? 0), tickFraction: attack.lastTickFraction ?? null, queuedBorderCells: (attack.frontierCells?.length ?? 1) - (attack.frontierHead ?? 0), terrainDefenseNeutralized: Boolean(attack.countered), capturedCells: attack.capturedCells, retreating: attack.retreating, continuousCampaign: Boolean(attack.sweep) })),
    mutualBattles: mutualBattleZones(summary.attacks, simulation.owner, world).map((zone) => ({ ...zone, names: zone.nations.map((id) => summary.nations.find((nation) => nation.id === id)?.name), shaderVisible: globe.isOwnershipVisible() })),
    encirclements: summary.encirclements.map((status) => ({ owner: status.owner, surrounder: status.surrounder, state: status.state, secondsToActive: Math.max(0, (status.activationTick - summary.tick) / TICKS_PER_SECOND), defenseMultiplier: status.defenseMultiplier, suppliedByPort: status.suppliedByPort })),
    projectiles: summary.missiles.map((missile) => ({ id: missile.id, kind: missile.kind, owner: missile.owner, targetCell: missile.targetCell, trajectoryCell: simulation.missileTrajectoryCell(missile, Math.min(summary.tick, missile.impactTick)), secondsToImpact: Math.max(0, (missile.impactTick - summary.tick) / TICKS_PER_SECOND) })),
    navalExpeditions: summary.navalExpeditions.map((expedition) => ({ id: expedition.id, owner: expedition.owner, sourceCell: expedition.sourceCell, targetCell: expedition.targetCell, committedPopulation: expedition.committedPopulation, routeKind: expedition.routeKind ?? "ocean", riverName: expedition.riverName ?? null, routeCellCount: expedition.routeCells?.length ?? 0, retreating: expedition.retreating, secondsToContact: Math.max(0, ((expedition.retreating ? expedition.retreatArrivalTick : expedition.arrivalTick) - summary.tick) / TICKS_PER_SECOND) })),
    tradeShips: summary.tradeShips.map((ship) => ({ id: ship.id, owner: ship.owner, partner: ship.partner, cargo: ship.cargo, waterRouteCellCount: ship.routeCells?.length ?? 0, secondsToPort: Math.max(0, (ship.arrivalTick - summary.tick) / TICKS_PER_SECOND) })),
    warships: summary.warships.map((ship) => ({ id: ship.id, owner: ship.owner, health: Math.round(ship.health), state: ship.state, waterCell: ship.cell, onNavigableWater: world.terrain[ship.cell] === TerrainKind.Ocean || (world.riverMask?.[ship.cell] ?? 0) > 0, targetType: ship.targetType, targetId: ship.targetId, sourceCell: ship.sourceCell ?? ship.cell, destinationCell: ship.targetCell ?? null, waterRouteCellCount: ship.routeCells?.length ?? 0, secondsToDestination: ship.moveArrivalTick ? Math.max(0, (ship.moveArrivalTick - summary.tick) / TICKS_PER_SECOND) : 0 })),
    diplomacy: summary.player ? {
      allies: summary.player.allies,
      touchingNations: simulation.touchingNations(summary.player.id),
      tradingWith: summary.player.tradePartners,
      notTradingWith: summary.nations.filter((nation) => nation.alive && nation.kind !== "tribe" && nation.id !== summary.playerId && !summary.player!.tradePartners.includes(nation.id)).map((nation) => nation.id),
    } : null,
    ownershipShadersVisible: globe.isOwnershipVisible(),
    viewMode: globe.isOwnershipVisible() ? "satellite-with-transparent-ownership" : "strategic-review",
    graphics: {
      simulatedSun: false,
      castShadows: false,
      atmosphereShell: false,
      viewDependentSurfaceLighting: false,
      globeIllumination: "constant unlit color; no sun, normal, view-angle, or rim brightness",
      oceanIllumination: "normalized unshadowed blue with non-directional animated surface variation",
      nationOverlay: "color-and-unique-pattern",
      distinctThreeJsModels: ["all buildings", "atomic missile", "hydrogen missile", "MIRV", "warhead", "SAM interceptor", "transport vessel", "trade vessel", "warship"],
      buildingUpgradeScale: "subtle, capped at 1.65x",
      strategicReview: "terrain types, SAM and Missile Silo highlights, geodesic SAM interception rings, and amber Fortress loss zones",
    },
    falloutCellCount: summary.falloutCells.length,
    performance: {
      simulationHz: TICKS_PER_SECOND,
      renderFpsTarget: globe.targetFramesPerSecond(),
      networkHeartbeatHz: TICKS_PER_SECOND / NETWORK_BROADCAST_TICKS,
      mapRevision: simulation.mapRevision,
      networkFrameDue: simulation.networkFrameDue(),
      autosaveBytes: simulation.lastSaveBytes,
      autosaveDurationMs: Math.round(simulation.lastSaveDurationMs * 10) / 10,
      ...globe.performanceProfile(),
    },
    recentEvents: summary.events.slice(-6).map((event) => event.message),
    winner: summary.winner,
  });
};

window.__globalNations = { simulation, globe, start: startGame };

window.addEventListener("keydown", (event) => {
  const tag = (event.target as HTMLElement | null)?.tagName;
  if (event.key === "Escape") {
    ui.cancelOrder();
    refresh(true);
    return;
  }
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (event.target as HTMLElement | null)?.isContentEditable) return;
  if (event.repeat) return;
  if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && /^[1-6]$/.test(event.key)) {
    if (ui.handleShortcut(event.key)) {
      event.preventDefault();
      refresh(true);
      return;
    }
  }
  if (event.code === "Space" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
    event.preventDefault();
    ui.toggleOwnership();
    refresh(true);
    return;
  }
  if (event.key.toLowerCase() === "f") {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen();
  }
});

refresh(true);
