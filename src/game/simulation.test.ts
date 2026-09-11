import { describe, expect, it } from "vitest";
import { BUILDINGS, ERA_ORDER, MAX_BUILDING_LEVEL, TECHS, TERRAIN_INFO, buildingUpgradeCost } from "./data";
import { RoomSimulation } from "./simulation";
import { TICKS_PER_SECOND, TerrainKind, type Nation, type WorldData } from "./types";
import { haversineKm } from "./world";

function nation(id: number, kind: Nation["kind"], name: string): Nation {
  return {
    id, name, kind, color: kind === "tribe" ? "#777168" : id === 1 ? "#48a8ff" : "#ff596d", emblem: "◆",
    capital: -1, population: 10000, maxPopulation: 12000, money: 5000, research: 100, totalResearch: 100,
    era: "Ancient", techs: [], generalXp: 0, generalLevel: 1, personality: "defensive", difficulty: "standard",
    land: 1, alive: true, disconnected: false, aiNextTick: 0, attackCooldown: 0, allies: [], tradePartners: [], marsProgress: 0,
    stats: { landCaptured: 0, peakLand: 1, moneyEarned: 0, piracyStolen: 0, researchGenerated: 0, warshipsBuilt: 0, tradeVoyages: 0, nukesLaunched: 0, missilesIntercepted: 0, capitalsCaptured: 0, buildingsCompleted: 0 },
  };
}

function landWorld(width = 7, height = 7): WorldData {
  const terrain = new Uint8Array(width * height);
  terrain.fill(TerrainKind.Open);
  const elevation = new Uint8Array(width * height);
  elevation.fill(40);
  return { width, height, terrain, elevation, landCells: Array.from({ length: width * height }, (_, index) => index) };
}

function surroundedSimulation(): { simulation: RoomSimulation; center: number; ring: number[] } {
  const world = landWorld();
  const simulation = new RoomSimulation(world);
  simulation.nations.push(nation(1, "human", "Pocket"), nation(2, "ai", "Ring"));
  const center = 3 * world.width + 3;
  const ring = [center - 1, center + 1, center - world.width, center + world.width];
  simulation.owner[center] = 1;
  for (const cell of ring) simulation.owner[cell] = 2;
  return { simulation, center, ring };
}

describe("encirclement", () => {
  it("activates after exactly 100 ticks and applies defense x0.10", () => {
    const { simulation, center } = surroundedSimulation();
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.state).toBe("candidate");
    expect(simulation.cellDefenseMultiplier[center]).toBe(1);

    simulation.tick = 99;
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.state).toBe("candidate");

    simulation.tick = 100;
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.state).toBe("active");
    expect(simulation.cellDefenseMultiplier[center]).toBeCloseTo(0.1);
  });

  it("clears immediately when a neutral corridor opens", () => {
    const { simulation, center, ring } = surroundedSimulation();
    simulation.recalculateEncirclements();
    simulation.tick = 100;
    simulation.recalculateEncirclements();
    simulation.owner[ring[0]] = 0;
    simulation.recalculateEncirclements();
    expect(simulation.encirclements.size).toBe(0);
    expect(simulation.cellDefenseMultiplier[center]).toBe(1);
  });

  it("restarts the full countdown after a corridor is opened and closed", () => {
    const { simulation, center, ring } = surroundedSimulation();
    simulation.recalculateEncirclements();
    simulation.tick = 60;
    simulation.owner[ring[0]] = 0;
    simulation.recalculateEncirclements();
    expect(simulation.encirclements.size).toBe(0);

    simulation.tick = 70;
    simulation.owner[ring[0]] = 2;
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.candidateSinceTick).toBe(70);
    simulation.tick = 169;
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.state).toBe("candidate");
    expect(simulation.cellDefenseMultiplier[center]).toBe(1);
    simulation.tick = 170;
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.state).toBe("active");
  });

  it("does not allow multiple enemies or tribes to form the ring", () => {
    const { simulation, ring } = surroundedSimulation();
    simulation.nations.push(nation(3, "ai", "Second Ring"));
    simulation.owner[ring[0]] = 3;
    simulation.recalculateEncirclements();
    expect(simulation.encirclements.size).toBe(0);

    simulation.owner[ring[0]] = 2;
    simulation.nations[1].kind = "tribe";
    simulation.recalculateEncirclements();
    expect(simulation.encirclements.size).toBe(0);
  });

  it("rejects allied and fallout boundary cells", () => {
    const { simulation, ring } = surroundedSimulation();
    simulation.nations[0].allies.push(2);
    simulation.recalculateEncirclements();
    expect(simulation.encirclements.size).toBe(0);

    simulation.nations[0].allies.length = 0;
    simulation.falloutUntil[ring[0]] = 200;
    simulation.recalculateEncirclements();
    expect(simulation.encirclements.size).toBe(0);
  });

  it.each(["human", "ai", "tribe"] as const)("applies equally to a %s victim", (kind) => {
    const { simulation, center } = surroundedSimulation();
    simulation.nations[0].kind = kind;
    simulation.tick = 0;
    simulation.recalculateEncirclements();
    simulation.tick = 100;
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.owner).toBe(1);
    expect(simulation.cellDefenseMultiplier[center]).toBeCloseTo(0.1);
  });

  it("treats a completed Port as coastal supply and a damaged Port as unavailable", () => {
    const { simulation, center } = surroundedSimulation();
    const north = center - simulation.world.width;
    simulation.world.terrain[north] = TerrainKind.Ocean;
    simulation.world.landCells = simulation.world.landCells.filter((cell) => cell !== north);
    simulation.buildings.push({
      id: 1, type: "port", owner: 1, cell: center, state: "completed", progress: 600, buildTicks: 600,
      integrity: 100, level: 1, wonder: false, cooldownUntil: 0,
    });
    simulation.recalculateEncirclements();
    expect(simulation.encirclements.size).toBe(0);

    simulation.buildings[0].state = "damaged";
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.state).toBe("candidate");

    simulation.buildings[0].state = "repairing";
    simulation.recalculateEncirclements();
    expect([...simulation.encirclements.values()][0]?.state).toBe("candidate");

    simulation.buildings[0].state = "completed";
    simulation.recalculateEncirclements();
    expect(simulation.encirclements.size).toBe(0);
  });
});

describe("deterministic simulation", () => {
  it("produces the same replay hash for the same seed and commands", () => {
    const config = {
      seed: 90210, aiCount: 3, tribeCount: 5, difficulty: "standard" as const, tutorial: false,
      playerName: "Hash Republic", playerColor: "#48a8ff", devMode: true,
    };
    const a = new RoomSimulation(landWorld(30, 18));
    const b = new RoomSimulation(landWorld(30, 18));
    a.start(config); b.start(config);
    expect(a.command({ type: "confirm_spawn" })).toBe(true);
    expect(b.command({ type: "confirm_spawn" })).toBe(true);
    a.step(180); b.step(180);
    expect(a.stateHash()).toBe(b.stateHash());
  });
});

describe("land and naval expansion", () => {
  function coastalSimulation(): { simulation: RoomSimulation; source: number; water: number; target: number } {
    const width = 20;
    const height = 5;
    const terrain = new Uint8Array(width * height);
    const elevation = new Uint8Array(width * height);
    const source = 2 * width + 2;
    const water = 2 * width + 3;
    const target = 2 * width + 4;
    terrain[source] = TerrainKind.Open;
    terrain[target] = TerrainKind.Open;
    elevation[source] = 40;
    elevation[target] = 40;
    const world: WorldData = { width, height, terrain, elevation, landCells: [source, target] };
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Mariner");
    player.capital = source;
    player.land = 1;
    simulation.nations.push(player);
    simulation.owner[source] = player.id;
    simulation.mode = "playing";
    return { simulation, source, water, target };
  }

  it("never permits attacks or ownership on water", () => {
    const { simulation, water } = coastalSimulation();
    expect(simulation.command({ type: "attack", cell: water, commitment: 0.35 })).toBe(false);
    expect(simulation.command({ type: "naval_attack", cell: water, commitment: 0.35 })).toBe(false);
    simulation.step(200);
    expect(simulation.owner[water]).toBe(0);
  });

  it("accepts the full 1–99% attack commitment range", () => {
    const world = landWorld(5, 3);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Range Tester");
    const source = 7;
    const target = 8;
    player.capital = source;
    simulation.nations.push(player);
    simulation.owner[source] = player.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack", cell: target, commitment: 0 })).toBe(true);
    expect(simulation.attacks[0].commitment).toBe(0.01);
    expect(simulation.attacks[0].troops).toBe(100);
    expect(simulation.attacks[0].frontCell).toBe(target);
    expect(player.population).toBe(9900);
    expect(simulation.command({ type: "attack", cell: target, commitment: 1 })).toBe(true);
    expect(simulation.attacks).toHaveLength(2);
    expect(simulation.attacks[1].commitment).toBe(0.99);
    expect(simulation.attacks[1].troops).toBe(9801);
    expect(player.population).toBe(99);
  });

  it("routes a click inside a connected territory component to the nearest reachable border", () => {
    const world = landWorld(14, 3);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Route Tester");
    const row = world.width;
    player.capital = row + 1;
    simulation.nations.push(player);
    simulation.owner[row + 1] = player.id;
    simulation.owner[row + 2] = player.id;
    simulation.mode = "playing";

    const deepTarget = row + 8;
    expect(simulation.command({ type: "attack", cell: deepTarget, commitment: 0.2 })).toBe(true);
    expect(simulation.attacks[0].targetCell).toBe(deepTarget);
    expect(simulation.attacks[0].frontCell).toBe(row + 3);
    simulation.step(20);
    expect(simulation.owner[row + 3]).toBe(player.id);
  });

  it("opens coordinated fronts across every well-separated shared border angle", () => {
    const world = landWorld(20, 20);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Many Fronts");
    const defender = nation(2, "ai", "Wide Border");
    simulation.nations.push(player, defender);
    for (let y = 0; y < world.height; y += 1) {
      simulation.owner[y * world.width + 5] = player.id;
      for (let x = 6; x <= 15; x += 1) simulation.owner[y * world.width + x] = defender.id;
    }
    player.land = world.height;
    defender.land = world.height * 10;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack_all", cell: 10 * world.width + 10, commitment: 0.4 })).toBe(true);
    expect(simulation.summary().attacks.length).toBeGreaterThan(1);
    expect(simulation.attacks.every((front) => front.defender === defender.id)).toBe(true);
    expect(simulation.attacks.reduce((total, front) => total + front.troops, 0)).toBe(4000);
    expect(player.population).toBe(6000);
  });

  it("opens continuous all-front campaigns across connected neutral land", () => {
    const world = landWorld(16, 9);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Open Frontier");
    player.kind = "tribe";
    player.population = 100000;
    simulation.nations.push(player);
    for (let y = 0; y < world.height; y += 1) simulation.owner[y * world.width] = player.id;
    player.land = world.height;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack_all", cell: 4 * world.width + 10, commitment: 0.6 })).toBe(true);
    expect(simulation.attacks.length).toBeGreaterThan(1);
    expect(simulation.attacks.every((front) => front.defender === 0 && front.sweep)).toBe(true);

    simulation.step(3000);
    expect(simulation.owner.every((owner) => owner === player.id)).toBe(true);
    expect(simulation.attacks.every((front) => !front.active)).toBe(true);
  });

  it("keeps ten people at home even when committing 99 percent", () => {
    const world = landWorld(4, 2);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Population Floor");
    player.population = 100;
    simulation.nations.push(player);
    simulation.owner[0] = player.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack", cell: 1, commitment: 0.99 })).toBe(true);
    expect(player.population).toBe(10);
    expect(simulation.attacks[0].troops).toBe(90);
  });

  it("charges substantial population attrition while taking open land", () => {
    const world = landWorld(16, 2);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Costly Expansion");
    simulation.nations.push(player);
    simulation.owner[0] = player.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack", cell: 15, commitment: 0.5 })).toBe(true);
    const initialTroops = simulation.attacks[0].troops;
    simulation.step(100);
    expect(simulation.attacks[0].capturedCells).toBeGreaterThanOrEqual(5);
    expect(simulation.attacks[0].troops).toBeLessThan(initialTroops * 0.97);
  });

  it("lets a defender assign non-casualty strength that cancels attackers one for one", () => {
    const world = landWorld(8, 2);
    const simulation = new RoomSimulation(world);
    const defender = nation(1, "human", "Counter Force");
    const attacker = nation(2, "human", "Invader");
    defender.capital = 5;
    defender.land = 1;
    attacker.capital = 4;
    attacker.land = 1;
    simulation.nations.push(defender, attacker);
    simulation.owner[5] = defender.id;
    simulation.owner[4] = attacker.id;
    world.terrain[5] = TerrainKind.Mountain;
    simulation.attacks.push({
      id: 1, attacker: attacker.id, defender: defender.id, targetCell: 5, frontCell: 5,
      commitment: 0.25, initialTroops: 2500, troops: 2500, startedTick: 0,
      active: true, retreating: false, capturedCells: 0, sweep: false,
    });
    simulation.mode = "playing";

    expect(simulation.command({ type: "defend_attack", attackId: 1, commitment: 0.25 })).toBe(true);
    expect(defender.population).toBe(10000);
    expect(simulation.attacks[0].defendingTroops).toBe(2500);
    expect(simulation.attacks[0].countered).toBe(true);
    simulation.step(20);
    expect(simulation.attacks[0].active).toBe(false);
    expect(simulation.attacks[0].troops).toBe(0);
    expect(simulation.attacks[0].defendingTroops).toBe(0);
    expect(defender.population).toBe(10000);
  });

  it("never reduces defender population during a conventional land attack", () => {
    const world = landWorld(12, 3);
    const simulation = new RoomSimulation(world);
    const attacker = nation(1, "human", "Attacker");
    const defender = nation(2, "ai", "Defender");
    attacker.population = 100_000;
    attacker.maxPopulation = 120_000;
    attacker.capital = 13;
    attacker.land = 1;
    defender.population = 20_000;
    defender.maxPopulation = 25_000;
    defender.capital = 14;
    defender.land = 4;
    defender.aiNextTick = 1_000_000;
    simulation.nations.push(attacker, defender);
    simulation.owner[13] = attacker.id;
    for (const cell of [14, 15, 16, 17]) simulation.owner[cell] = defender.id;
    simulation.mode = "playing";

    const initialDefenderPopulation = defender.population;
    expect(simulation.command({ type: "attack", cell: 17, commitment: 0.45 })).toBe(true);
    simulation.step(10);
    expect(simulation.attacks[0].troops).toBeLessThan(simulation.attacks[0].initialTroops);
    expect(defender.population).toBe(initialDefenderPopulation);
    expect(defender.alive).toBe(true);
  });

  it("sets population to zero only when an attacking nation captures the final territory", () => {
    const world = landWorld(8, 2);
    const simulation = new RoomSimulation(world);
    const attacker = nation(1, "human", "Conqueror");
    const defender = nation(2, "human", "Last Stand");
    attacker.population = 100_000;
    attacker.maxPopulation = 120_000;
    attacker.capital = 4;
    defender.capital = 5;
    defender.land = 1;
    simulation.nations.push(attacker, defender);
    simulation.owner[4] = attacker.id;
    simulation.owner[5] = defender.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack", cell: 5, commitment: 0.5 })).toBe(true);
    simulation.step(20);
    expect(defender.alive).toBe(false);
    expect(defender.population).toBe(0);
  });

  it("does not route a land attack across a disconnected water gap", () => {
    const world = landWorld(14, 3);
    const row = world.width;
    for (let y = 0; y < world.height; y += 1) {
      world.terrain[y * world.width] = TerrainKind.Ocean;
      world.terrain[y * world.width + 4] = TerrainKind.Ocean;
    }
    world.landCells = world.landCells.filter((cell) => world.terrain[cell] !== TerrainKind.Ocean);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Island Tester");
    player.capital = row + 1;
    simulation.nations.push(player);
    simulation.owner[row + 1] = player.id;
    simulation.owner[row + 2] = player.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack", cell: row + 8, commitment: 0.2 })).toBe(false);
    expect(simulation.commandFailure()).toContain("Fleet");
  });

  it("treats a major river as unclaimable water and requires a fleet to cross it", () => {
    const width = 100;
    const height = 3;
    const terrain = new Uint8Array(width * height);
    const elevation = new Uint8Array(width * height);
    const source = width + 2;
    const channel = width + 3;
    const target = width + 4;
    terrain[source] = TerrainKind.Open;
    terrain[channel] = TerrainKind.Open;
    terrain[target] = TerrainKind.Open;
    elevation[source] = 40;
    elevation[target] = 40;
    const riverMask = new Uint8Array(width * height);
    riverMask[channel] = 1;
    const world: WorldData = {
      width, height, terrain, elevation, landCells: [source, target], riverMask,
      rivers: [{ id: 1, name: "Test River", rank: 1, cells: [channel] }],
    };
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Riverbank Nation");
    player.capital = source;
    simulation.nations.push(player);
    simulation.owner[source] = player.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack", cell: target, commitment: 0.25 })).toBe(false);
    expect(simulation.commandFailure()).toContain("Fleet");
    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.25 })).toBe(true);
    const fleet = simulation.navalExpeditions[0];
    expect(fleet.routeKind).toBe("river");
    expect(fleet.riverName).toBe("Test River");
    expect(fleet.routeCells).toEqual([source, channel, target]);
    simulation.step(fleet.arrivalTick - simulation.tick);
    expect(simulation.owner[target]).toBe(player.id);
    expect(simulation.owner[channel]).toBe(0);
  });

  it("keeps a river crossing navigable where two river masks intersect", () => {
    const width = 100;
    const height = 3;
    const terrain = new Uint8Array(width * height);
    const elevation = new Uint8Array(width * height);
    const source = width + 2;
    const sourceChannel = width + 3;
    const targetChannel = width + 4;
    const target = width + 5;
    for (const cell of [source, sourceChannel, targetChannel, target]) {
      terrain[cell] = TerrainKind.Open;
      elevation[cell] = 40;
    }
    const riverMask = new Uint8Array(width * height);
    riverMask[sourceChannel] = 2;
    riverMask[targetChannel] = 1;
    const world: WorldData = {
      width, height, terrain, elevation, landCells: [source, target], riverMask,
      rivers: [
        { id: 1, name: "Main River", rank: 1, cells: [sourceChannel, targetChannel] },
        { id: 2, name: "Tributary", rank: 2, cells: [sourceChannel] },
      ],
    };
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Delta Nation");
    player.capital = source;
    simulation.nations.push(player);
    simulation.owner[source] = player.id;
    simulation.mode = "playing";

    expect(simulation.canLaunchRiverFleet(player.id, target)).toBe(true);
    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.2 })).toBe(true);
    expect(simulation.navalExpeditions[0].routeCells).toEqual([source, sourceChannel, targetChannel, target]);
  });

  it("connects different river systems through their water endpoints", () => {
    const width = 30;
    const height = 4;
    const world = landWorld(width, height);
    const source = width + 2;
    const sourceRiverCells = [width + 3, width + 4, width + 5];
    const targetRiverCells = [width + 24, width + 23, width + 22];
    const target = width + 21;
    const riverMask = new Uint8Array(width * height);
    for (const cell of sourceRiverCells) riverMask[cell] = 1;
    for (const cell of targetRiverCells) riverMask[cell] = 2;
    world.riverMask = riverMask;
    world.rivers = [
      { id: 1, name: "West River", rank: 1, cells: sourceRiverCells },
      { id: 2, name: "East River", rank: 1, cells: targetRiverCells },
    ];
    world.landCells = world.landCells.filter((cell) => riverMask[cell] === 0);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "River Network");
    player.capital = source;
    simulation.nations.push(player);
    simulation.owner[source] = player.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.2 })).toBe(true);
    expect(simulation.navalExpeditions[0].riverName).toContain("West River–East River");
    expect(simulation.navalExpeditions[0].routeCells).toContain(sourceRiverCells.at(-1));
    expect(simulation.navalExpeditions[0].routeCells).toContain(targetRiverCells.at(-1));
  });

  it("requires an alliance to be broken before land or fleet attacks", () => {
    const { simulation, source, target } = coastalSimulation();
    const ally = nation(2, "ai", "Coastal Ally");
    ally.capital = target;
    simulation.nations.push(ally);
    simulation.owner[target] = ally.id;
    simulation.nations[0].allies = [ally.id];
    ally.allies = [simulation.nations[0].id];

    expect(simulation.command({ type: "attack", cell: target, commitment: 0.2 })).toBe(false);
    expect(simulation.commandFailure()).toContain("Break the alliance");
    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.2 })).toBe(false);
    expect(simulation.commandFailure()).toContain("Break the alliance");
    expect(simulation.command({ type: "diplomacy", nationId: ally.id, action: "break" })).toBe(true);
    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.2 })).toBe(true);
    expect(simulation.navalExpeditions[0].sourceCell).toBe(source);
  });

  it("does not reduce defender population when a naval landing is resolved", () => {
    const { simulation, target } = coastalSimulation();
    const defender = nation(2, "ai", "Coastal Defender");
    defender.capital = target;
    defender.land = 2;
    simulation.nations.push(defender);
    simulation.owner[target] = defender.id;
    const initialDefenderPopulation = defender.population;

    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.4 })).toBe(true);
    const fleet = simulation.navalExpeditions[0];
    simulation.step(fleet.arrivalTick - simulation.tick);
    expect(defender.population).toBe(initialDefenderPopulation);
  });

  it("produces one-second compact network frames with ownership deltas", () => {
    const world = landWorld(6, 3);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Delta Tester");
    simulation.nations.push(player);
    simulation.owner[7] = player.id;
    simulation.mode = "playing";
    expect(simulation.command({ type: "attack", cell: 8, commitment: 0.2 })).toBe(true);
    simulation.step(10);
    expect(simulation.networkFrameDue()).toBe(true);
    expect(simulation.createNetworkFrame().ownerDeltas).toHaveLength(0);
    simulation.step(10);
    const frame = simulation.createNetworkFrame();
    expect(simulation.networkFrameDue()).toBe(true);
    expect(frame.ownerDeltas.some(([cell, owner]) => cell === 8 && owner === player.id)).toBe(true);
    expect(frame.nations).toHaveLength(1);
    expect(frame.tick).toBe(20);
  });

  it("retreats every independent front and returns surviving troops with the withdrawal loss", () => {
    const world = landWorld(6, 3);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Front Tester");
    const source = 7;
    simulation.nations.push(player);
    simulation.owner[source] = player.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "attack", cell: 8, commitment: 0.2 })).toBe(true);
    expect(simulation.command({ type: "attack", cell: 13, commitment: 0.25 })).toBe(true);
    expect(simulation.summary().attacks).toHaveLength(2);
    const populationAfterOrders = player.population;
    const reserved = simulation.attacks.reduce((total, attack) => total + attack.troops, 0);
    expect(simulation.command({ type: "stop_attacks" })).toBe(true);
    expect(simulation.summary().attacks).toHaveLength(0);
    expect(player.population).toBeCloseTo(populationAfterOrders + reserved * 0.75);
  });

  it("commits exactly 1% or 99% of available population to fleets", () => {
    const low = coastalSimulation().simulation;
    expect(low.command({ type: "naval_attack", cell: 44, commitment: 0.01 })).toBe(true);
    expect(low.navalExpeditions[0].committedPopulation).toBe(100);

    const high = coastalSimulation().simulation;
    expect(high.command({ type: "naval_attack", cell: 44, commitment: 0.99 })).toBe(true);
    expect(high.navalExpeditions[0].committedPopulation).toBe(9900);
  });

  it("launches a visible-duration fleet and establishes a neutral beachhead", () => {
    const { simulation, water, target } = coastalSimulation();
    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.4 })).toBe(true);
    const fleet = simulation.navalExpeditions[0];
    expect(fleet.committedPopulation).toBe(4000);
    expect(fleet.arrivalTick).toBeGreaterThan(simulation.tick);
    expect(simulation.summary().navalExpeditions).toHaveLength(1);
    simulation.step(fleet.arrivalTick - simulation.tick);
    expect(simulation.owner[target]).toBe(1);
    expect(simulation.owner[water]).toBe(0);
    expect(simulation.summary().navalExpeditions).toHaveLength(0);
  });

  it("allows an invasion fleet to turn around and return survivors", () => {
    const { simulation, target } = coastalSimulation();
    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.4 })).toBe(true);
    simulation.step(20);
    const fleet = simulation.navalExpeditions[0];
    expect(simulation.command({ type: "retreat_fleet", expeditionId: fleet.id })).toBe(true);
    expect(fleet.retreating).toBe(true);
    simulation.step(fleet.retreatArrivalTick - simulation.tick);
    expect(fleet.active).toBe(false);
    expect(simulation.owner[target]).toBe(0);
    expect(simulation.nations[0].population).toBeGreaterThanOrEqual(6000 + 4000 * 0.85);
  });
});

describe("technology eras and Capitals", () => {
  it("spawns a physical Capital at every founding location", () => {
    const simulation = new RoomSimulation(landWorld(30, 18));
    simulation.start({
      seed: 9, aiCount: 2, tribeCount: 1, difficulty: "beginner", tutorial: false,
      playerName: "Capital Tester", playerColor: "#48a8ff", devMode: true,
    });
    simulation.command({ type: "confirm_spawn" });
    expect(simulation.buildings.filter((building) => building.type === "capital")).toHaveLength(4);
    for (const founded of simulation.nations) {
      expect(simulation.buildings.some((building) => building.type === "capital" && building.cell === founded.capital)).toBe(true);
    }
  });

  it("charges RP and time for Era upgrades while preserving old research choices", () => {
    const simulation = new RoomSimulation(landWorld(8, 4));
    const player = nation(1, "human", "Scholar");
    player.research = 1000;
    simulation.nations.push(player);
    simulation.mode = "playing";
    for (const techId of ["ancient-0", "ancient-1", "ancient-2"]) expect(simulation.command({ type: "research", techId })).toBe(true);
    const beforeUpgrade = player.research;
    expect(simulation.command({ type: "upgrade_era" })).toBe(true);
    expect(player.research).toBe(beforeUpgrade - 150);
    expect(player.era).toBe("Ancient");
    simulation.step(599);
    expect(player.era).toBe("Ancient");
    simulation.step(1);
    expect(player.era).toBe("Medieval");
    expect(simulation.command({ type: "research", techId: "ancient-3" })).toBe(true);
  });

  it("tracks lifetime research separately from spendable RP", () => {
    const simulation = new RoomSimulation(landWorld(8, 4));
    const player = nation(1, "human", "Research Ledger");
    simulation.nations.push(player);
    simulation.mode = "playing";
    const lifetimeBefore = player.totalResearch;
    simulation.step(200);
    expect(player.totalResearch).toBeGreaterThan(lifetimeBefore);
    const lifetimeAfterIncome = player.totalResearch;
    expect(simulation.command({ type: "research", techId: "ancient-0" })).toBe(true);
    expect(player.totalResearch).toBe(lifetimeAfterIncome);
    expect(player.research).toBeLessThan(player.totalResearch);
  });

  it("paces each Era transition to roughly five minutes with standard infrastructure", () => {
    const simulation = new RoomSimulation(landWorld(18, 10));
    const player = nation(1, "human", "Pacing Nation");
    player.land = 100;
    simulation.nations.push(player);
    simulation.mode = "playing";
    const durations: number[] = [];
    for (let targetEraIndex = 1; targetEraIndex < 5; targetEraIndex += 1) {
      const startedAt = simulation.tick;
      if (player.era === "Industrial" && !simulation.buildings.some((building) => building.type === "university")) {
        simulation.buildings.push({
          id: 9000, type: "university", owner: player.id, cell: 20, state: "completed",
          progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0,
        });
      }
      while (ERA_ORDER.indexOf(player.era) < targetEraIndex && simulation.tick - startedAt < 6000) {
        const currentTechs = TECHS.filter((tech) => tech.era === player.era && !player.techs.includes(tech.id));
        const affordable = currentTechs.find((tech) => tech.cost <= player.research);
        const researchedInEra = TECHS.filter((tech) => tech.era === player.era && player.techs.includes(tech.id)).length;
        if (researchedInEra < 3 && affordable) simulation.command({ type: "research", techId: affordable.id });
        if (researchedInEra >= 3 && !player.eraUpgradeTarget) simulation.command({ type: "upgrade_era" });
        simulation.step(10);
      }
      durations.push((simulation.tick - startedAt) / TICKS_PER_SECOND);
    }
    expect(durations.every((seconds) => seconds >= 180 && seconds <= 390), JSON.stringify(durations)).toBe(true);
  });
});

describe("fallout and Port fleets", () => {
  it("allows immediate fallout capture with twenty times the neutral attack loss", () => {
    const make = (fallout: boolean) => {
      const world = landWorld(5, 3);
      const simulation = new RoomSimulation(world);
      const player = nation(1, "human", fallout ? "Fallout Force" : "Control Force");
      player.population = 1000;
      player.land = 1;
      simulation.nations.push(player);
      simulation.owner[7] = player.id;
      if (fallout) simulation.falloutUntil[8] = 900;
      simulation.mode = "playing";
      expect(simulation.command({ type: "attack", cell: 8, commitment: 0.5 })).toBe(true);
      simulation.step(20);
      return simulation.attacks[0].troops;
    };
    const normalSurvivors = make(false);
    const falloutSurvivors = make(true);
    expect(normalSurvivors).toBeGreaterThan(falloutSurvivors);
    expect(500 - falloutSurvivors).toBeCloseTo((500 - normalSurvivors) * 20);
  });

  it("builds Warships at Ports and pirates hostile automated trade ships", () => {
    const width = 20;
    const height = 5;
    const terrain = new Uint8Array(width * height);
    const elevation = new Uint8Array(width * height);
    const portA = 2 * width + 2;
    const portB = 2 * width + 4;
    const portC = 2 * width + 6;
    terrain[portA] = TerrainKind.Open;
    terrain[portB] = TerrainKind.Open;
    terrain[portC] = TerrainKind.Open;
    elevation[portA] = 40;
    elevation[portB] = 40;
    elevation[portC] = 40;
    const simulation = new RoomSimulation({ width, height, terrain, elevation, landCells: [portA, portB, portC] });
    const a = nation(1, "human", "Corsairs");
    const b = nation(2, "ai", "Merchants");
    const c = nation(3, "ai", "Caravels");
    a.era = "Medieval";
    b.era = "Medieval";
    c.era = "Medieval";
    b.tradePartners = [3];
    c.tradePartners = [2];
    a.capital = portA;
    b.capital = portB;
    c.capital = portC;
    simulation.nations.push(a, b, c);
    simulation.owner[portA] = 1;
    simulation.owner[portB] = 2;
    simulation.owner[portC] = 3;
    simulation.buildings.push(
      { id: 1, type: "port", owner: 1, cell: portA, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 },
      { id: 2, type: "port", owner: 2, cell: portB, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 },
      { id: 3, type: "port", owner: 3, cell: portC, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 },
    );
    simulation.mode = "playing";
    const moneyBefore = a.money;
    expect(simulation.command({ type: "build_warship", portId: 1 })).toBe(true);
    simulation.step(2000);
    expect(simulation.warships.some((ship) => ship.owner === a.id)).toBe(true);
    expect(a.stats.piracyStolen).toBeGreaterThan(0);
    expect(a.money).toBeGreaterThan(moneyBefore - 1200);
  });

  it("lets riverbank Ports commission a visible persistent Warship", () => {
    const world = landWorld(12, 4);
    const portCell = world.width + 3;
    const channel = world.width + 4;
    world.riverMask = new Uint8Array(world.width * world.height);
    world.riverMask[channel] = 1;
    world.rivers = [{ id: 1, name: "Port River", rank: 1, cells: [channel] }];
    world.landCells = world.landCells.filter((cell) => cell !== channel);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "River Harbor");
    player.era = "Medieval";
    player.money = 20_000;
    simulation.nations.push(player);
    simulation.owner[portCell] = player.id;
    simulation.mode = "playing";

    expect(simulation.command({ type: "build", cell: portCell, building: "port" })).toBe(true);
    simulation.step(BUILDINGS.port.buildSeconds * TICKS_PER_SECOND);
    const port = simulation.buildings.find((building) => building.type === "port")!;
    expect(simulation.command({ type: "build_warship", portId: port.id })).toBe(true);
    simulation.step(20);
    expect(simulation.warships[0].active).toBe(true);
    expect(simulation.warships[0].cell).toBe(channel);
  });

  it("uses a defending Warship to destroy a transport before landing", () => {
    const width = 20;
    const height = 5;
    const terrain = new Uint8Array(width * height);
    const elevation = new Uint8Array(width * height);
    const source = 2 * width + 2;
    const target = 2 * width + 4;
    terrain[source] = TerrainKind.Open;
    terrain[target] = TerrainKind.Open;
    elevation[source] = 40;
    elevation[target] = 40;
    const simulation = new RoomSimulation({ width, height, terrain, elevation, landCells: [source, target] });
    const attacker = nation(1, "human", "Transport Nation");
    attacker.capital = source;
    simulation.nations.push(attacker);
    simulation.owner[source] = attacker.id;
    simulation.mode = "playing";
    const defender = nation(2, "ai", "Fleet Shield");
    defender.capital = target;
    simulation.nations.push(defender);
    simulation.owner[target] = defender.id;
    simulation.buildings.push({
      id: 1, type: "port", owner: defender.id, cell: target, state: "completed", progress: 1,
      buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0,
    });
    simulation.warships.push({
      id: 1, owner: defender.id, portId: 1, cell: target, health: 100, maxHealth: 100,
      state: "patrol", lastFireTick: 0, active: true,
    });

    expect(simulation.command({ type: "naval_attack", cell: target, commitment: 0.4 })).toBe(true);
    simulation.step(500);
    expect(simulation.summary().navalExpeditions).toHaveLength(0);
    expect(simulation.owner[target]).toBe(defender.id);
    expect(simulation.events.some((event) => event.message.includes("transport fleet at sea"))).toBe(true);
  });

  it("upgrades a selected Port and improves ships commissioned from it", () => {
    const world = landWorld(8, 4);
    world.terrain[11] = TerrainKind.Ocean;
    world.landCells = world.landCells.filter((cell) => cell !== 11);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Harbor Works");
    player.era = "Medieval";
    player.money = 10000;
    simulation.nations.push(player);
    simulation.owner[10] = player.id;
    simulation.buildings.push({
      id: 1, type: "port", owner: player.id, cell: 10, state: "completed", progress: 1,
      buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0,
    });
    simulation.mode = "playing";
    expect(simulation.command({ type: "upgrade_building", buildingId: 1 })).toBe(true);
    const port = simulation.buildings[0];
    expect(port.state).toBe("upgrading");
    simulation.step(port.buildTicks);
    expect(port.state).toBe("completed");
    expect(port.level).toBe(2);
    expect(simulation.command({ type: "build_warship", portId: port.id })).toBe(true);
    expect(simulation.warships[0].maxHealth).toBe(108);
  });

  it("repairs damaged buildings and supports fixed-cost upgrades through level 100", () => {
    const world = landWorld(8, 4);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Century Builders");
    player.money = 1_000_000;
    simulation.nations.push(player);
    simulation.owner[10] = player.id;
    simulation.buildings.push({
      id: 1, type: "city", owner: player.id, cell: 10, state: "damaged", progress: 0,
      buildTicks: 1, integrity: 40, level: 99, wonder: false, cooldownUntil: 0,
    });
    simulation.mode = "playing";

    expect(simulation.command({ type: "repair", buildingId: 1 })).toBe(true);
    simulation.step(simulation.buildings[0].buildTicks);
    expect(simulation.buildings[0].state).toBe("completed");
    expect(buildingUpgradeCost("city", 1)).toBe(BUILDINGS.city.cost);
    expect(buildingUpgradeCost("city", 99)).toBe(BUILDINGS.city.cost);
    expect(simulation.command({ type: "upgrade_building", buildingId: 1 })).toBe(true);
    simulation.step(simulation.buildings[0].buildTicks);
    expect(simulation.buildings[0].level).toBe(MAX_BUILDING_LEVEL);
    expect(simulation.command({ type: "upgrade_building", buildingId: 1 })).toBe(false);
    expect(simulation.commandFailure()).toContain("level 100");
  });
});

describe("population growth", () => {
  it("grows toward a sublinear land capacity and slows as capacity fills", () => {
    const low = new RoomSimulation(landWorld(8, 4));
    const high = new RoomSimulation(landWorld(8, 4));
    const lowNation = nation(1, "human", "Growing Nation");
    const highNation = nation(1, "human", "Mature Nation");
    lowNation.land = 9;
    highNation.land = 9;
    lowNation.population = 4000;
    highNation.population = 9000;
    low.nations.push(lowNation);
    high.nations.push(highNation);
    low.buildings.push({ id: 1, type: "capital", owner: 1, cell: 1, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0, capitalPopulationGrantedOwner: 1 });
    high.buildings.push({ id: 1, type: "capital", owner: 1, cell: 1, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0, capitalPopulationGrantedOwner: 1 });
    low.mode = "playing";
    high.mode = "playing";

    low.step(10);
    high.step(10);

    expect(lowNation.population - 4000).toBeGreaterThan(highNation.population - 9000);
    expect(lowNation.population - 4000).toBeGreaterThan(110);
    expect(lowNation.population).toBeLessThanOrEqual(lowNation.maxPopulation);
    expect(highNation.population).toBeLessThanOrEqual(highNation.maxPopulation);
    expect(lowNation.maxPopulation).toBeCloseTo(highNation.maxPopulation);
  });
});

describe("terrain, economy, and construction rules", () => {
  it("uses the requested terrain casualties and five-building caps", () => {
    expect(BUILDINGS.city.limit).toBe(5);
    expect(BUILDINGS.port.limit).toBe(5);
    expect(BUILDINGS.silo.limit).toBe(5);
    expect(BUILDINGS.sam.limit).toBe(5);
    expect(BUILDINGS.capital.limit).toBe(1);
    expect(BUILDINGS.archive.limit).toBe(1);
    expect(TERRAIN_INFO[TerrainKind.Desert].attackLoss).toBe(1.5);
    expect(TERRAIN_INFO[TerrainKind.Mountain].attackLoss).toBe(2.5);
  });

  it("rejects a sixth ordinary building of the same type", () => {
    const world = landWorld(20, 3);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Five City Nation");
    player.money = 100_000;
    simulation.nations.push(player);
    simulation.mode = "playing";
    const cells = [0, 3, 6, 9, 12, 15];
    for (const cell of cells) simulation.owner[cell] = player.id;
    for (const cell of cells.slice(0, 5)) {
      expect(simulation.command({ type: "build", cell, building: "city" })).toBe(true);
    }
    expect(simulation.command({ type: "build", cell: cells[5], building: "city" })).toBe(false);
    expect(simulation.commandFailure()).toContain("limit reached (5)");
  });

  it("reports land, city, taxes, trade, and piracy breakdowns", () => {
    const simulation = new RoomSimulation(landWorld(10, 4));
    const player = nation(1, "human", "Open Books");
    player.land = 16;
    player.population = 18_000;
    player.tradePartners = [2];
    simulation.nations.push(player, nation(2, "ai", "Trade Partner"));
    simulation.buildings.push(
      { id: 1, type: "city", owner: 1, cell: 1, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 2, wonder: false, cooldownUntil: 0 },
      { id: 2, type: "market", owner: 1, cell: 2, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 },
      { id: 3, type: "port", owner: 1, cell: 3, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 },
    );
    simulation.warships.push({ id: 1, owner: 1, portId: 3, cell: 3, health: 100, maxHealth: 100, state: "patrol", lastFireTick: 0, active: true });
    const population = simulation.populationBreakdown(1);
    const treasury = simulation.treasuryBreakdown(1);
    expect(population.land).toBeGreaterThan(0);
    expect(population.cities).toBeGreaterThan(8000);
    expect(treasury.populationTaxes).toBeGreaterThan(0);
    expect(treasury.trading).toBeGreaterThan(0);
    expect(treasury.piracyEstimate).toBeGreaterThan(0);
  });
});

describe("persistent ships, Capitals, strategic defense, and queued construction", () => {
  it("uses repaired Capitals for population capacity and grants their population once", () => {
    const simulation = new RoomSimulation(landWorld(8, 4));
    const player = nation(1, "human", "Capital Restorer");
    player.money = 10_000;
    player.population = 2_000;
    simulation.nations.push(player);
    simulation.mode = "playing";
    simulation.owner[1] = player.id;
    simulation.buildings.push({ id: 1, type: "capital", owner: 1, cell: 1, state: "damaged", progress: 0, buildTicks: 1, integrity: 40, level: 1, wonder: false, cooldownUntil: 0 });
    expect(simulation.populationBreakdown(1).capitals).toBe(0);
    expect(simulation.command({ type: "repair", buildingId: 1 })).toBe(true);
    simulation.step(simulation.buildings[0].buildTicks);
    expect(simulation.populationBreakdown(1).capitals).toBe(7600);
    expect(player.population).toBeGreaterThanOrEqual(9_600);
    simulation.step(1);
    expect(simulation.buildings[0].capitalPopulationGrantedOwner).toBe(1);
  });

  it("reduces population and land taxes to one percent of their former rates", () => {
    const simulation = new RoomSimulation(landWorld(10, 4));
    const player = nation(1, "human", "Low Tax Nation");
    player.population = 10_000;
    player.land = 10;
    simulation.nations.push(player);
    const income = simulation.treasuryBreakdown(1);
    expect(income.populationTaxes).toBeCloseTo(0.072, 4);
    expect(income.landAndMarkets).toBeCloseTo(0.172, 4);
  });

  it("keeps trade vessels looping and pays the enlarged Port cargo on every arrival", () => {
    const simulation = new RoomSimulation(landWorld(10, 4));
    const a = nation(1, "human", "Trader A");
    const b = nation(2, "ai", "Trader B");
    a.tradePartners = [2];
    b.tradePartners = [1];
    simulation.nations.push(a, b);
    simulation.mode = "playing";
    simulation.buildings.push(
      { id: 1, type: "port", owner: 1, cell: 1, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 9999 },
      { id: 2, type: "port", owner: 2, cell: 8, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 9999 },
    );
    simulation.tradeShips.push({ id: 1, owner: 1, partner: 2, sourcePort: 1, targetPort: 2, sourceCell: 1, targetCell: 8, launchTick: 0, arrivalTick: 1, cargo: 900, active: true });
    const before = a.money;
    simulation.step(1);
    expect(simulation.tradeShips[0].active).toBe(true);
    expect(simulation.tradeShips[0].sourcePort).toBe(2);
    expect(a.money).toBeGreaterThanOrEqual(before + 900);
    expect(a.stats.tradeVoyages).toBe(1);
  });

  it("moves selected Warships to persistent patrol positions", () => {
    const world = landWorld(10, 4);
    for (let cell = 2; cell <= 7; cell += 1) world.terrain[cell] = TerrainKind.Ocean;
    world.landCells = world.landCells.filter((cell) => world.terrain[cell] !== TerrainKind.Ocean);
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Admiralty");
    simulation.nations.push(player);
    simulation.mode = "playing";
    simulation.warships.push({ id: 1, owner: 1, portId: 1, cell: 2, health: 100, maxHealth: 100, state: "patrol", lastFireTick: 0, active: true });
    expect(simulation.command({ type: "move_warship", warshipId: 1, cell: 7 })).toBe(true);
    expect(simulation.warships[0].state).toBe("moving");
    simulation.step((simulation.warships[0].moveArrivalTick ?? 0) + 1);
    expect(simulation.warships[0].cell).toBe(7);
    expect(simulation.warships[0].state).toBe("patrol");
    expect(simulation.warships[0].active).toBe(true);
  });

  it("queues repeated upgrade clicks and completes every paid level", () => {
    const simulation = new RoomSimulation(landWorld(8, 4));
    const player = nation(1, "human", "Builder");
    player.money = 100_000;
    simulation.nations.push(player);
    simulation.mode = "playing";
    simulation.buildings.push({ id: 1, type: "city", owner: 1, cell: 1, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 });
    expect(simulation.command({ type: "upgrade_building", buildingId: 1 })).toBe(true);
    expect(simulation.command({ type: "upgrade_building", buildingId: 1 })).toBe(true);
    expect(simulation.command({ type: "upgrade_building", buildingId: 1 })).toBe(true);
    expect(simulation.buildings[0].queuedUpgrades).toBe(2);
    simulation.step(simulation.buildings[0].buildTicks * 3 + 2);
    expect(simulation.buildings[0].level).toBe(4);
    expect(simulation.buildings[0].state).toBe("completed");
  });

  it("keeps a nuclear missile alive until the SAM physically reaches its contact tick", () => {
    const simulation = new RoomSimulation(landWorld(12, 5));
    const attacker = nation(1, "human", "Launcher");
    const defender = nation(2, "ai", "Shield");
    defender.era = "Modern";
    simulation.nations.push(attacker, defender);
    simulation.mode = "playing";
    simulation.owner[20] = 2;
    simulation.buildings.push({ id: 1, type: "sam", owner: 2, cell: 20, state: "completed", progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 });
    simulation.missiles.push({ id: 1, kind: "atomic", owner: 1, sourceBuilding: 2, sourceCell: 2, targetCell: 20, launchTick: 0, impactTick: 40, splitTick: 0, intercepted: false, resolved: false });
    simulation.step(1);
    const interceptor = simulation.missiles.find((missile) => missile.kind === "interceptor")!;
    expect(interceptor).toBeTruthy();
    const contactCell = simulation.missileTrajectoryCell(simulation.missiles[0], interceptor.impactTick);
    expect(interceptor.targetCell).toBe(contactCell);
    expect(haversineKm(simulation.buildings[0].cell, contactCell, simulation.world)).toBeLessThanOrEqual(900);
    simulation.step(interceptor.impactTick - simulation.tick - 1);
    expect(simulation.missiles[0].resolved).toBe(false);
    expect(simulation.missiles[0].intercepted).toBe(false);
    simulation.step(1);
    expect(simulation.missiles[0].interceptedTick).toBe(interceptor.impactTick);
    expect(simulation.missiles[0].resolved).toBe(false);
    simulation.step(TICKS_PER_SECOND);
    expect(simulation.missiles[0].resolved).toBe(true);
    expect(defender.stats.missilesIntercepted).toBe(1);
  });

  it("uses population superiority to speed or slow capture cadence around the neutral pace", () => {
    const simulation = new RoomSimulation(landWorld(12, 5));
    const attacker = nation(1, "human", "Large Nation");
    const defender = nation(2, "ai", "Small Nation");
    attacker.population = 40_000;
    defender.population = 10_000;
    simulation.nations.push(attacker, defender);
    expect(simulation.attackCaptureIntervalTicks(1, 0)).toBe(20);
    expect(simulation.attackCaptureIntervalTicks(1, 2)).toBe(10);
    attacker.population = 20_000;
    expect(simulation.attackCaptureIntervalTicks(1, 2)).toBe(14);
    attacker.population = 10_000;
    expect(simulation.attackCaptureIntervalTicks(1, 2)).toBe(20);
    attacker.population = 4_000;
    defender.population = 40_000;
    expect(simulation.attackCaptureIntervalTicks(1, 2)).toBe(50);
  });

  it("advances at most one cell every two seconds on neutral land, even with a large force", () => {
    const simulation = new RoomSimulation(landWorld(80, 40));
    const player = nation(1, "human", "Deliberate Advance");
    player.population = 1_000_000;
    simulation.nations.push(player);
    simulation.owner[1600] = 1;
    simulation.mode = "playing";
    expect(simulation.command({ type: "attack", cell: 1601, commitment: 0.9 })).toBe(true);
    const front = simulation.attacks[0];
    simulation.step(19);
    expect(front.capturedCells).toBe(0);
    simulation.step(1);
    expect(front.capturedCells).toBe(1);
    simulation.step(19);
    expect(front.capturedCells).toBe(1);
    simulation.step(1);
    expect(front.capturedCells).toBe(2);
    expect(front.lastCaptureTick).toBe(40);
  });

  it("counts mobilized population and never bursts when the strength ratio changes", () => {
    const simulation = new RoomSimulation(landWorld(80, 40));
    const attacker = nation(1, "human", "One");
    const defender = nation(2, "human", "Two");
    attacker.population = defender.population = 100_000;
    attacker.land = defender.land = 10;
    simulation.nations.push(attacker, defender);
    for (let cell = 1600; cell < 1610; cell++) simulation.owner[cell] = 1;
    for (let cell = 1610; cell < 1630; cell++) simulation.owner[cell] = 2;
    simulation.mode = "playing";
    expect(simulation.command({ type: "attack", cell: 1610, commitment: 0.5 })).toBe(true);
    expect(simulation.attackCaptureIntervalTicks(1, 2)).toBe(20);
    simulation.step(19);
    expect(simulation.attacks[0].capturedCells).toBe(0);
    simulation.step(1);
    expect(simulation.attacks[0].capturedCells).toBe(1);
    defender.population = 1_000;
    simulation.step(9);
    expect(simulation.attacks[0].capturedCells).toBe(1);
    simulation.step(1);
    expect(simulation.attacks[0].capturedCells).toBe(2);
    defender.population = 1_000_000;
    simulation.step(49);
    expect(simulation.attacks[0].capturedCells).toBe(2);
    simulation.step(1);
    expect(simulation.attacks[0].capturedCells).toBe(3);
  });

  it("keeps allied trade locked until betrayal, then allows trade to stop", () => {
    const simulation = new RoomSimulation(landWorld(8, 4));
    const player = nation(1, "human", "Diplomat");
    const ally = nation(2, "ai", "Neighbor");
    player.allies = [2];
    ally.allies = [1];
    player.tradePartners = [2];
    ally.tradePartners = [1];
    simulation.nations.push(player, ally);
    simulation.mode = "playing";
    expect(simulation.command({ type: "diplomacy", nationId: 2, action: "stop_trade" })).toBe(false);
    expect(simulation.commandFailure()).toContain("betray");
    expect(simulation.command({ type: "diplomacy", nationId: 2, action: "betray" })).toBe(true);
    expect(player.tradePartners).toContain(2);
    expect(simulation.command({ type: "diplomacy", nationId: 2, action: "stop_trade" })).toBe(true);
    expect(player.tradePartners).not.toContain(2);
  });

  it("starts friend matches with multiple human nations and applies remote commands as their owner", () => {
    const simulation = new RoomSimulation(landWorld(40, 20));
    const config = { seed: 42, aiCount: 2, tribeCount: 0, difficulty: "beginner" as const, tutorial: false, playerName: "Host", playerColor: "#48a8ff", devMode: true };
    simulation.startFriendMatch(config, [{ name: "Host", color: "#48a8ff" }, { name: "Guest", color: "#ff596d" }], 1);
    const before = simulation.nations[1].money;
    expect(simulation.nations[0].kind).toBe("human");
    expect(simulation.nations[1].kind).toBe("human");
    expect(simulation.executeRemoteCommand(2, { type: "dev_resources" })).toBe(true);
    expect(simulation.nations[1].money).toBe(before + 25_000);
    expect(simulation.playerId).toBe(1);
  });

  it("returns every surviving front troop when a normal expansion has no territory left", () => {
    const world = landWorld(5, 3);
    world.terrain.fill(TerrainKind.Ocean);
    const source = 6;
    const target = 7;
    world.terrain[source] = TerrainKind.Open;
    world.terrain[target] = TerrainKind.Open;
    world.landCells = [source, target];
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Returning Army");
    player.population = 1_000;
    player.land = 1;
    simulation.nations.push(player);
    simulation.owner[source] = 1;
    simulation.mode = "playing";
    expect(simulation.command({ type: "attack", cell: target, commitment: 0.5 })).toBe(true);
    simulation.step(20);
    expect(simulation.owner[target]).toBe(1);
    expect(simulation.attacks.some((attack) => attack.active)).toBe(false);
    expect(player.population).toBeGreaterThan(490);
  });

  it("lands on a two-cell island and lets the surviving fleet capture the connected island", () => {
    const world = landWorld(8, 3);
    world.terrain.fill(TerrainKind.Ocean);
    const source = 9;
    const beach = 13;
    const islandInterior = 14;
    for (const cell of [source, beach, islandInterior]) world.terrain[cell] = TerrainKind.Open;
    world.landCells = [source, beach, islandInterior];
    const simulation = new RoomSimulation(world);
    const player = nation(1, "human", "Island Fleet");
    player.era = "Space";
    player.population = 10_000;
    player.land = 1;
    player.capital = source;
    simulation.nations.push(player);
    simulation.owner[source] = 1;
    simulation.mode = "playing";
    expect(simulation.command({ type: "naval_attack", cell: beach, commitment: 0.5 })).toBe(true);
    simulation.step(500);
    expect(simulation.owner[beach]).toBe(1);
    expect(simulation.owner[islandInterior]).toBe(1);
  });

  it("uses a smaller circular founding territory", () => {
    const world = landWorld(40, 20);
    const simulation = new RoomSimulation(world);
    simulation.start({ seed: 42, aiCount: 0, tribeCount: 0, difficulty: "beginner", tutorial: false, playerName: "Round Start", playerColor: "#48a8ff", devMode: false });
    expect(simulation.command({ type: "confirm_spawn" })).toBe(true);
    const capital = simulation.nations[0].capital;
    const cx = capital % world.width;
    const cy = Math.floor(capital / world.width);
    const owned = world.landCells.filter((cell) => simulation.owner[cell] === 1);
    expect(owned.length).toBeLessThanOrEqual(49);
    expect(owned.every((cell) => {
      const x = cell % world.width;
      const y = Math.floor(cell / world.width);
      const dx = Math.min(Math.abs(x - cx), world.width - Math.abs(x - cx));
      return dx * dx + (y - cy) * (y - cy) <= 16;
    })).toBe(true);
  });

  it("destroys an in-progress Mars Base when its territory is captured", () => {
    const world = landWorld(5, 3);
    world.terrain.fill(TerrainKind.Ocean);
    const source = 6;
    const target = 7;
    world.terrain[source] = TerrainKind.Open;
    world.terrain[target] = TerrainKind.Open;
    world.landCells = [source, target];
    const simulation = new RoomSimulation(world);
    const attacker = nation(1, "human", "Earth Army");
    const defender = nation(2, "ai", "Mars Builder");
    attacker.population = 50_000;
    attacker.land = 1;
    defender.population = 10;
    defender.land = 1;
    simulation.nations.push(attacker, defender);
    simulation.owner[source] = 1;
    simulation.owner[target] = 2;
    simulation.buildings.push({ id: 1, type: "mars", owner: 2, cell: target, state: "constructing", progress: 100, buildTicks: 3000, integrity: 100, level: 1, wonder: false, cooldownUntil: 0 });
    simulation.mode = "playing";
    expect(simulation.command({ type: "attack", cell: target, commitment: 0.9 })).toBe(true);
    simulation.step(20);
    expect(simulation.owner[target]).toBe(1);
    expect(simulation.buildings[0].integrity).toBe(0);
    expect(simulation.events.some((event) => event.message.includes("Mars Base project was destroyed"))).toBe(true);
  });
});
