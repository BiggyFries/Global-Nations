import { describe, expect, it } from "vitest";
import { RoomSimulation } from "./simulation";
import { TerrainKind, type Nation, type WorldData } from "./types";

function nation(id: number, kind: Nation["kind"], name: string): Nation {
  return {
    id, name, kind, color: kind === "tribe" ? "#777168" : id === 1 ? "#48a8ff" : "#ff596d", emblem: "◆",
    capital: -1, population: 10000, maxPopulation: 12000, money: 5000, research: 100,
    era: "Ancient", techs: [], generalXp: 0, generalLevel: 1, personality: "defensive", difficulty: "standard",
    land: 1, alive: true, disconnected: false, aiNextTick: 0, attackCooldown: 0, allies: [], tradePartners: [], marsProgress: 0,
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
    expect(simulation.command({ type: "attack", cell: target, commitment: 1 })).toBe(true);
    expect(simulation.attacks[0].commitment).toBe(0.99);
    expect(simulation.attacks[0].troops).toBe(9900);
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
    low.mode = "playing";
    high.mode = "playing";

    low.step(10);
    high.step(10);

    expect(lowNation.population - 4000).toBeGreaterThan(highNation.population - 9000);
    expect(lowNation.population).toBeLessThanOrEqual(lowNation.maxPopulation);
    expect(highNation.population).toBeLessThanOrEqual(highNation.maxPopulation);
    expect(lowNation.maxPopulation).toBeCloseTo(highNation.maxPopulation);
  });
});
