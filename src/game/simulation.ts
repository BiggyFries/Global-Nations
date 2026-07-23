import { BUILDINGS, EMBLEMS, ERA_ORDER, NATION_COLORS, NATION_NAMES, PERSONALITIES, TECHS, TERRAIN_INFO, TRIBE_NAMES } from "./data";
import {
  TICKS_PER_SECOND,
  TerrainKind,
  type AttackFront,
  type Building,
  type BuildingType,
  type EncirclementStatus,
  type GameCommand,
  type GameConfig,
  type GameEvent,
  type GameSummary,
  type Missile,
  type MissileKind,
  type Nation,
  type NavalExpedition,
  type SaveGame,
  type WorldData,
} from "./types";
import { haversineKm, neighbors } from "./world";

const SAVE_KEY = "global-nations-save-v1";
const FULL_NATION_KINDS = new Set(["human", "ai"]);

class SeededRandom {
  constructor(public state: number) {}
  next(): number {
    let x = this.state | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x | 0;
    return (x >>> 0) / 4294967296;
  }
  int(max: number): number {
    return Math.floor(this.next() * Math.max(1, max));
  }
  pick<T>(values: T[]): T {
    return values[this.int(values.length)];
  }
}

function colorFor(index: number): string {
  const base = NATION_COLORS[index % NATION_COLORS.length];
  if (index < NATION_COLORS.length) return base;
  const shift = ((index * 37) % 30) - 15;
  return `hsl(${(index * 137.5) % 360} 68% ${55 + shift / 3}%)`;
}

function wrappedDistanceSquared(a: number, b: number, world: WorldData): number {
  const ax = a % world.width;
  const ay = Math.floor(a / world.width);
  const bx = b % world.width;
  const by = Math.floor(b / world.width);
  const dx = Math.min(Math.abs(ax - bx), world.width - Math.abs(ax - bx));
  const dy = ay - by;
  return dx * dx + dy * dy;
}

export class RoomSimulation {
  readonly owner: Int16Array;
  readonly falloutUntil: Int32Array;
  readonly cellDefenseMultiplier: Float32Array;
  readonly nations: Nation[] = [];
  readonly buildings: Building[] = [];
  readonly attacks: AttackFront[] = [];
  readonly navalExpeditions: NavalExpedition[] = [];
  readonly missiles: Missile[] = [];
  readonly encirclements = new Map<string, EncirclementStatus>();
  readonly events: GameEvent[] = [];
  config: GameConfig;
  mode: GameSummary["mode"] = "menu";
  tick = 0;
  paused = false;
  speed = 1;
  playerId = 1;
  selectedCell = -1;
  selectedNation = 0;
  reservedCell = -1;
  spawnDeadline = 0;
  winner?: number;
  private random: SeededRandom;
  private nextAttackId = 1;
  private nextNavalId = 1;
  private nextBuildingId = 1;
  private nextMissileId = 1;
  private nextEventId = 1;
  private encirclementDirty = true;
  private autosaveTick = 600;
  private commandFailureText = "";

  constructor(readonly world: WorldData, config?: Partial<GameConfig>) {
    this.config = {
      seed: config?.seed ?? 42,
      aiCount: config?.aiCount ?? 7,
      tribeCount: config?.tribeCount ?? 50,
      difficulty: config?.difficulty ?? "beginner",
      tutorial: config?.tutorial ?? true,
      playerName: config?.playerName ?? "New Nation",
      playerColor: config?.playerColor ?? "#48a8ff",
      devMode: config?.devMode ?? true,
    };
    this.random = new SeededRandom(this.config.seed || 1);
    this.owner = new Int16Array(world.width * world.height);
    this.falloutUntil = new Int32Array(world.width * world.height);
    this.cellDefenseMultiplier = new Float32Array(world.width * world.height);
    this.cellDefenseMultiplier.fill(1);
  }

  start(config: GameConfig): void {
    this.config = { ...config };
    this.random = new SeededRandom(config.seed || 1);
    this.owner.fill(0);
    this.falloutUntil.fill(0);
    this.cellDefenseMultiplier.fill(1);
    this.nations.length = 0;
    this.buildings.length = 0;
    this.attacks.length = 0;
    this.navalExpeditions.length = 0;
    this.missiles.length = 0;
    this.encirclements.clear();
    this.events.length = 0;
    this.tick = 0;
    this.winner = undefined;
    this.paused = false;
    this.speed = 1;
    this.mode = "spawn";
    this.spawnDeadline = 20 * TICKS_PER_SECOND;
    this.reservedCell = this.findAutoSpawn([]);
    this.selectedCell = this.reservedCell;
    this.createNation("human", config.playerName || "New Nation", config.playerColor, config.difficulty, 0);
    this.addEvent("info", "Choose your Capital. You may move the reservation until the 20-second timer ends.");
  }

  private createNation(kind: Nation["kind"], name: string, color: string, difficulty: Nation["difficulty"], index: number): Nation {
    const nation: Nation = {
      id: this.nations.length + 1,
      name,
      kind,
      color,
      emblem: kind === "tribe" ? "●" : EMBLEMS[index % EMBLEMS.length],
      capital: -1,
      population: kind === "tribe" ? 2600 : 7600,
      maxPopulation: kind === "tribe" ? 5500 : 12000,
      money: kind === "tribe" ? 400 : 3600,
      research: kind === "tribe" ? 0 : 80,
      era: "Ancient",
      techs: [],
      generalXp: 0,
      generalLevel: 1,
      personality: PERSONALITIES[index % PERSONALITIES.length],
      difficulty,
      land: 0,
      alive: true,
      disconnected: false,
      aiNextTick: 20 + this.random.int(30),
      attackCooldown: 0,
      allies: [],
      tradePartners: [],
      marsProgress: 0,
    };
    this.nations.push(nation);
    return nation;
  }

  command(command: GameCommand): boolean {
    this.commandFailureText = "";
    if (command.type === "reserve_spawn") {
      if (this.mode !== "spawn" || !this.isValidSpawn(command.cell, [])) return false;
      this.reservedCell = command.cell;
      this.selectedCell = command.cell;
      return true;
    }
    if (command.type === "confirm_spawn") {
      if (this.mode !== "spawn") return false;
      this.finalizeSpawns();
      return true;
    }
    if (this.mode !== "playing") return false;
    const player = this.nation(this.playerId);
    if (!player?.alive) return false;
    switch (command.type) {
      case "attack":
        return this.createAttack(player.id, command.cell, command.commitment);
      case "naval_attack":
        return this.createNavalExpedition(player.id, command.cell, command.commitment);
      case "stop_attacks":
        for (const attack of this.attacks) if (attack.attacker === player.id) attack.active = false;
        this.addEvent("info", "All active fronts were ordered to stop.");
        return true;
      case "build":
        return this.placeBuilding(player.id, command.cell, command.building);
      case "repair":
        return this.repairBuilding(player.id, command.buildingId);
      case "research":
        return this.researchTech(player.id, command.techId);
      case "launch":
        return this.launchMissile(player.id, command.cell, command.missile);
      case "diplomacy":
        return this.applyDiplomacy(player.id, command.nationId, command.action);
      case "start_mars":
        return this.placeBuilding(player.id, command.cell, "mars");
      case "dev_resources":
        if (!this.config.devMode) return false;
        player.money += 25000;
        player.research += 2500;
        player.population = Math.max(player.population, 50000);
        this.recalculateNation(player.id);
        this.addEvent("good", "Developer resources granted.");
        return true;
      case "dev_era":
        if (!this.config.devMode) return false;
        this.advanceEra(player);
        return true;
      default:
        return false;
    }
  }

  commandFailure(): string {
    return this.commandFailureText;
  }

  canAttackByLand(ownerId: number, targetCell: number): boolean {
    return targetCell >= 0
      && targetCell < this.owner.length
      && this.world.terrain[targetCell] !== TerrainKind.Ocean
      && this.owner[targetCell] !== ownerId
      && neighbors(targetCell, this.world).some((cell) => this.owner[cell] === ownerId);
  }

  private fail(message: string): false {
    this.commandFailureText = message;
    return false;
  }

  setSelectedCell(cell: number): void {
    this.selectedCell = cell;
    this.selectedNation = cell >= 0 ? this.owner[cell] : 0;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  setSpeed(speed: number): void {
    this.speed = [1, 2, 4].includes(speed) ? speed : 1;
  }

  step(ticks = 1): void {
    for (let i = 0; i < ticks; i += 1) {
      if (this.paused || this.mode === "menu" || this.mode === "victory" || this.mode === "defeat") return;
      this.tick += 1;
      if (this.mode === "spawn") {
        if (this.tick >= this.spawnDeadline) this.finalizeSpawns();
        continue;
      }
      this.updateFallout();
      this.updateBuildings();
      this.updateMissiles();
      this.updateNavalExpeditions();
      this.updateAttacks();
      if ((this.encirclementDirty && this.tick % 5 === 0) || this.tick % 10 === 0) this.recalculateEncirclements();
      if (this.tick % TICKS_PER_SECOND === 0) {
        this.updateEconomy();
        this.updateAI();
        this.checkVictory();
      }
      if (this.tick >= this.autosaveTick) {
        this.autosaveTick = this.tick + 600;
        this.save();
      }
    }
  }

  private finalizeSpawns(): void {
    if (this.mode !== "spawn") return;
    const occupied: number[] = [];
    const human = this.nation(this.playerId)!;
    const playerCell = this.isValidSpawn(this.reservedCell, occupied) ? this.reservedCell : this.findAutoSpawn(occupied);
    this.claimSpawn(human, playerCell, 3);
    occupied.push(playerCell);
    for (let i = 0; i < this.config.aiCount; i += 1) {
      const ai = this.createNation("ai", NATION_NAMES[i % NATION_NAMES.length], colorFor(i + 1), this.config.difficulty, i + 1);
      const cell = this.findAutoSpawn(occupied);
      this.claimSpawn(ai, cell, 3);
      occupied.push(cell);
    }
    for (let i = 0; i < this.config.tribeCount; i += 1) {
      const tribe = this.createNation("tribe", `${TRIBE_NAMES[i % TRIBE_NAMES.length]} ${Math.floor(i / TRIBE_NAMES.length) + 1}`, "#7b7568", "beginner", i);
      const cell = this.findAutoSpawn(occupied, 2);
      this.claimSpawn(tribe, cell, 2);
      occupied.push(cell);
    }
    this.mode = "playing";
    this.recalculateAllNations();
    this.selectedNation = this.owner[this.selectedCell];
    this.encirclementDirty = true;
    this.addEvent("good", `The world has begun with ${this.config.aiCount + 1} nations and ${this.config.tribeCount} tribes.`);
    if (this.config.tutorial) this.addEvent("info", "Tutorial: left-click to inspect, then right-click nearby land to attack.");
  }

  private isValidSpawn(cell: number, occupied: number[], minGridDistance = 4): boolean {
    if (cell < 0 || this.world.terrain[cell] === TerrainKind.Ocean || this.world.terrain[cell] === TerrainKind.Snow) return false;
    return occupied.every((other) => wrappedDistanceSquared(cell, other, this.world) >= minGridDistance * minGridDistance);
  }

  private findAutoSpawn(occupied: number[], minGridDistance = 4): number {
    for (let attempt = 0; attempt < 3000; attempt += 1) {
      const cell = this.world.landCells[this.random.int(this.world.landCells.length)];
      if (this.isValidSpawn(cell, occupied, minGridDistance)) return cell;
    }
    return this.world.landCells.find((cell) => this.isValidSpawn(cell, occupied, 1)) ?? this.world.landCells[0];
  }

  private claimSpawn(nation: Nation, cell: number, radius: number): void {
    nation.capital = cell;
    const queue: Array<[number, number]> = [[cell, 0]];
    const seen = new Set<number>();
    while (queue.length) {
      const [current, distance] = queue.shift()!;
      if (seen.has(current) || this.world.terrain[current] === TerrainKind.Ocean || this.owner[current] !== 0) continue;
      seen.add(current);
      this.owner[current] = nation.id;
      if (distance < radius) for (const next of neighbors(current, this.world)) queue.push([next, distance + 1]);
    }
  }

  private nation(id: number): Nation | undefined {
    return id > 0 ? this.nations[id - 1] : undefined;
  }

  private updateEconomy(): void {
    for (const nation of this.nations) {
      if (!nation.alive) continue;
      const counts = this.buildingCounts(nation.id);
      const hasGardens = this.hasCompletedWonder("gardens", nation.id);
      const hasArchive = this.hasCompletedWonder("archive", nation.id);
      const hasExchange = this.hasCompletedWonder("exchange", nation.id);
      // Capacity scales sublinearly with territory, so compact nations remain viable
      // while very large nations cannot turn every new cell into linear manpower.
      nation.maxPopulation = Math.max(3000, 7200 + Math.pow(Math.max(1, nation.land), 0.68) * 600 + counts.city * 4500);
      if (hasGardens) nation.maxPopulation *= 1.15;
      const populationRatio = Math.min(1, nation.population / Math.max(1, nation.maxPopulation));
      const growth = (8 + Math.pow(Math.max(1, nation.population), 0.72) * 0.08)
        * Math.pow(Math.max(0, 1 - populationRatio), 0.82)
        * (hasGardens ? 1.15 : 1);
      nation.population = Math.min(nation.maxPopulation, nation.population + growth);
      const tradeBonus = 1 + nation.tradePartners.length * 0.06;
      nation.money += (16 + nation.land * 0.25 + nation.population * 0.0008 + counts.market * 8) * tradeBonus * (hasExchange ? 1.2 : 1);
      if (nation.kind !== "tribe") nation.research += (1.2 + counts.university * 2.3 + nation.population * 0.00008) * (hasArchive ? 1.2 : 1);
      nation.generalLevel = Math.min(10, 1 + Math.floor(nation.generalXp / 120));
    }
  }

  private buildingCounts(owner: number): Record<BuildingType, number> {
    const result = Object.fromEntries(Object.keys(BUILDINGS).map((key) => [key, 0])) as Record<BuildingType, number>;
    for (const building of this.buildings) if (building.owner === owner && building.state === "completed") result[building.type] += 1;
    return result;
  }

  private hasCompletedWonder(type: BuildingType, owner?: number): boolean {
    return this.buildings.some((building) => building.type === type && building.wonder && building.state === "completed" && (owner === undefined || building.owner === owner));
  }

  private createAttack(attackerId: number, targetCell: number, commitment: number): boolean {
    const attacker = this.nation(attackerId);
    const defenderId = this.owner[targetCell];
    if (!attacker || !attacker.alive) return this.fail("Your nation cannot issue orders right now.");
    if (defenderId === attackerId) return this.fail("That territory already belongs to your nation.");
    if (this.world.terrain[targetCell] === TerrainKind.Ocean) return this.fail("Water cannot be claimed. Right-click coastal land to send a fleet.");
    if (this.falloutUntil[targetCell] > this.tick) return this.fail("Fallout makes that territory temporarily unclaimable.");
    if (!this.hasBorder(attackerId, defenderId)) {
      if (attackerId === this.playerId) this.addEvent("warn", "That territory does not share a border with your nation.");
      return this.fail("No connected land front reaches that target.");
    }
    const fraction = Math.max(0.01, Math.min(0.99, commitment));
    const troops = Math.max(1, Math.floor(attacker.population * fraction));
    const existing = this.attacks.find((attack) => attack.active && attack.attacker === attackerId && attack.defender === defenderId);
    if (existing) {
      existing.targetCell = targetCell;
      existing.frontCell = targetCell;
      existing.commitment = fraction;
      existing.troops = troops;
    } else {
      this.attacks.push({
        id: this.nextAttackId++, attacker: attackerId, defender: defenderId, targetCell, frontCell: targetCell,
        commitment: fraction, troops, startedTick: this.tick, active: true,
      });
    }
    if (attackerId === this.playerId) this.addEvent("warn", defenderId ? `Attack front opened against ${this.nation(defenderId)?.name}.` : "Expansion front opened into neutral land.");
    return true;
  }

  private isCoastalLand(cell: number): boolean {
    return this.world.terrain[cell] !== TerrainKind.Ocean
      && neighbors(cell, this.world).some((next) => this.world.terrain[next] === TerrainKind.Ocean);
  }

  private createNavalExpedition(ownerId: number, targetCell: number, commitment: number): boolean {
    const nation = this.nation(ownerId);
    if (!nation?.alive) return this.fail("Your nation cannot launch a fleet right now.");
    if (this.world.terrain[targetCell] === TerrainKind.Ocean) return this.fail("Fleets must target coastal land, not water.");
    if (this.owner[targetCell] === ownerId) return this.fail("That coast already belongs to your nation.");
    if (this.falloutUntil[targetCell] > this.tick) return this.fail("Fallout makes that coast temporarily unclaimable.");
    if (!this.isCoastalLand(targetCell)) {
      if (ownerId === this.playerId) this.addEvent("warn", "Naval expeditions must target coastal land.");
      return this.fail("Naval expeditions must target coastal land.");
    }
    const portCells = this.buildings
      .filter((building) => building.owner === ownerId && building.type === "port" && building.state === "completed" && building.integrity > 0)
      .map((building) => building.cell);
    const coastalCells = this.world.landCells.filter((cell) => this.owner[cell] === ownerId && this.isCoastalLand(cell));
    const sources = portCells.length ? portCells : coastalCells;
    if (!sources.length) {
      if (ownerId === this.playerId) this.addEvent("warn", "Reach a coastline or complete a Port before launching a fleet.");
      return this.fail("Reach a coastline or complete a Port before launching a fleet.");
    }
    sources.sort((a, b) => haversineKm(a, targetCell, this.world) - haversineKm(b, targetCell, this.world));
    const sourceCell = sources[0];
    const distance = haversineKm(sourceCell, targetCell, this.world);
    const rangeByEra = [5000, 8500, 13000, 21000, 21000][ERA_ORDER.indexOf(nation.era)];
    if (distance > rangeByEra) {
      if (ownerId === this.playerId) this.addEvent("warn", `That coast is beyond the ${Math.round(rangeByEra).toLocaleString()} km fleet range.`);
      return this.fail(`That coast is beyond the ${Math.round(rangeByEra).toLocaleString()} km fleet range.`);
    }
    const fraction = Math.max(0.01, Math.min(0.99, commitment));
    const committedPopulation = Math.max(1, Math.floor(nation.population * fraction));
    if (nation.population - committedPopulation < 1) return this.fail("Leave at least one person at home.");
    nation.population -= committedPopulation;
    const portSpeed = portCells.includes(sourceCell) ? 0.72 : 1;
    const travelSeconds = Math.max(8, Math.min(32, distance / 430)) * portSpeed;
    this.navalExpeditions.push({
      id: this.nextNavalId++, owner: ownerId, sourceCell, targetCell, commitment: fraction,
      committedPopulation, launchTick: this.tick, arrivalTick: this.tick + Math.round(travelSeconds * TICKS_PER_SECOND),
      active: true, resolved: false,
    });
    this.addEvent(ownerId === this.playerId ? "warn" : "info", `${nation.name} launched a fleet carrying ${Math.round(committedPopulation).toLocaleString()} population.`);
    return true;
  }

  private updateNavalExpeditions(): void {
    for (const expedition of this.navalExpeditions) {
      if (!expedition.active || expedition.resolved || this.tick < expedition.arrivalTick) continue;
      expedition.active = false;
      expedition.resolved = true;
      const attacker = this.nation(expedition.owner);
      if (!attacker?.alive) continue;
      if (this.world.terrain[expedition.targetCell] === TerrainKind.Ocean || this.falloutUntil[expedition.targetCell] > this.tick) {
        attacker.population += expedition.committedPopulation * 0.7;
        this.addEvent("warn", `${attacker.name}'s fleet aborted its landing.`);
        continue;
      }
      const defenderId = this.owner[expedition.targetCell];
      if (defenderId === attacker.id) {
        attacker.population += expedition.committedPopulation;
        continue;
      }
      const defender = this.nation(defenderId);
      const terrain = TERRAIN_INFO[this.world.terrain[expedition.targetCell] as TerrainKind];
      const attackTech = 1 + ERA_ORDER.indexOf(attacker.era) * 0.14 + (attacker.generalLevel - 1) * 0.025;
      const landingPower = expedition.committedPopulation * attackTech / terrain.attackLoss;
      const defenseTech = defender ? 1 + ERA_ORDER.indexOf(defender.era) * 0.12 + (defender.generalLevel - 1) * 0.025 : 0;
      const defensePower = defender
        ? (defender.population * 0.12 * defenseTech * this.cellDefenseMultiplier[expedition.targetCell]) / Math.max(1, Math.sqrt(defender.land))
        : 0;
      const success = defenderId === 0 || landingPower > defensePower * (0.84 + this.random.next() * 0.32);
      const attackerLosses = Math.min(expedition.committedPopulation * 0.78, Math.max(expedition.committedPopulation * 0.08 * terrain.attackLoss, defensePower * 0.32));
      attacker.population += Math.max(0, expedition.committedPopulation - attackerLosses);
      if (defender) defender.population = Math.max(0, defender.population - landingPower * 0.08);
      if (success) {
        this.captureCell(expedition.targetCell, attacker.id);
        attacker.generalXp += defender ? 7 : 2;
        this.addEvent("good", `${attacker.name} established a naval beachhead.`);
      } else {
        this.addEvent("danger", `${attacker.name}'s naval landing was repelled.`);
      }
    }
  }

  private hasBorder(attacker: number, defender: number): boolean {
    for (const cell of this.world.landCells) {
      if (this.owner[cell] !== defender || this.falloutUntil[cell] > this.tick) continue;
      if (neighbors(cell, this.world).some((next) => this.owner[next] === attacker)) return true;
    }
    return false;
  }

  private updateAttacks(): void {
    if (this.tick % 2 !== 0) return;
    for (const attack of this.attacks) {
      if (!attack.active) continue;
      const attacker = this.nation(attack.attacker);
      const defender = this.nation(attack.defender);
      if (!attacker?.alive || (attack.defender > 0 && !defender?.alive)) {
        attack.active = false;
        continue;
      }
      attack.troops = Math.max(0, Math.min(attack.troops, Math.floor(attacker.population * attack.commitment)));
      const nearby = new Set<number>([attack.frontCell, attack.targetCell]);
      for (const origin of [...nearby]) for (const next of neighbors(origin, this.world)) nearby.add(next);
      let candidates = [...nearby].filter((cell) =>
        this.owner[cell] === attack.defender
        && this.falloutUntil[cell] <= this.tick
        && neighbors(cell, this.world).some((next) => this.owner[next] === attack.attacker));
      if (!candidates.length) {
        candidates = [];
        for (const cell of this.world.landCells) {
          if (this.owner[cell] !== attack.defender || this.falloutUntil[cell] > this.tick) continue;
          if (neighbors(cell, this.world).some((next) => this.owner[next] === attack.attacker)) candidates.push(cell);
        }
      }
      if (!candidates.length) {
        attack.active = false;
        continue;
      }
      candidates.sort((a, b) => wrappedDistanceSquared(a, attack.targetCell, this.world) - wrappedDistanceSquared(b, attack.targetCell, this.world));
      const target = candidates[Math.min(candidates.length - 1, this.random.int(Math.min(4, candidates.length)))];
      attack.frontCell = target;
      const terrain = TERRAIN_INFO[this.world.terrain[target] as TerrainKind];
      const attackTech = 1 + ERA_ORDER.indexOf(attacker.era) * 0.14 + (attacker.generalLevel - 1) * 0.025;
      const attackPower = Math.max(12, (attack.troops * 0.075 * attackTech) / Math.max(6, Math.sqrt(attacker.land)));
      let defensePower = 0;
      if (defender) {
        const localFortress = this.buildings.some((building) => building.owner === defender.id && building.type === "fortress" && building.state === "completed" && haversineKm(building.cell, target, this.world) < 450);
        const defenseTech = 1 + ERA_ORDER.indexOf(defender.era) * 0.12 + (defender.generalLevel - 1) * 0.025;
        defensePower = (defender.population * 0.048 * defenseTech * (localFortress ? 1.55 : 1) * this.cellDefenseMultiplier[target]) / Math.max(5, Math.sqrt(defender.land));
      }
      const attackerLoss = Math.max(2, defensePower * 0.09 * terrain.attackLoss);
      const defenderLoss = Math.max(0, attackPower * 0.075);
      attacker.population = Math.max(1, attacker.population - attackerLoss);
      attack.troops = Math.max(0, attack.troops - attackerLoss);
      if (defender) defender.population = Math.max(0, defender.population - defenderLoss);
      const threshold = defensePower * (0.78 + this.random.next() * 0.42);
      if (attack.defender === 0 || attackPower > threshold) {
        this.captureCell(target, attacker.id);
        attacker.generalXp += defender ? 1.4 : 0.25;
      }
      if (attacker.population < 300 || attack.troops < 1) attack.active = false;
    }
  }

  private captureCell(cell: number, newOwner: number): void {
    if (this.world.terrain[cell] === TerrainKind.Ocean) return;
    const oldOwner = this.owner[cell];
    if (oldOwner === newOwner) return;
    this.owner[cell] = newOwner;
    this.encirclementDirty = true;
    for (const building of this.buildings) {
      if (building.cell !== cell || building.owner === newOwner) continue;
      building.owner = newOwner;
      building.integrity = 40;
      if (building.state === "constructing") building.progress *= 0.5;
      building.state = "damaged";
    }
    if (oldOwner > 0) {
      this.recalculateNation(oldOwner);
      const victim = this.nation(oldOwner)!;
      if (victim.land === 0 && victim.alive) this.eliminate(victim, this.nation(newOwner));
    }
    this.recalculateNation(newOwner);
  }

  private eliminate(victim: Nation, captor?: Nation): void {
    victim.alive = false;
    victim.population = 0;
    for (const attack of this.attacks) if (attack.attacker === victim.id || attack.defender === victim.id) attack.active = false;
    if (captor) {
      captor.money += victim.money;
      captor.generalXp += victim.kind === "tribe" ? 24 : 90;
    }
    this.addEvent("danger", `${victim.name} was eliminated${captor ? ` by ${captor.name}` : ""}.`);
    if (victim.id === this.playerId) this.mode = "defeat";
  }

  private placeBuilding(ownerId: number, cell: number, type: BuildingType): boolean {
    const nation = this.nation(ownerId);
    const definition = BUILDINGS[type];
    if (!nation?.alive) return this.fail("Your nation cannot construct buildings right now.");
    if (this.world.terrain[cell] === TerrainKind.Ocean) return this.fail("Structures must be placed on land.");
    if (this.owner[cell] !== ownerId) return this.fail("Select land owned by your nation.");
    if (this.falloutUntil[cell] > this.tick) return this.fail("Construction is blocked by fallout.");
    if (this.buildings.some((building) => building.cell === cell && building.integrity > 0)) return this.fail("That territory already contains a structure.");
    if (ERA_ORDER.indexOf(nation.era) < ERA_ORDER.indexOf(definition.era)) return this.fail(`${definition.name} unlocks in the ${definition.era} Era.`);
    if (definition.coastal && !neighbors(cell, this.world).some((next) => this.world.terrain[next] === TerrainKind.Ocean)) return this.fail(`${definition.name} must be placed on coastal land.`);
    if (type === "silo" && !this.hasTech(nation, "Strategic Rocketry")) return this.fail("Research Strategic Rocketry first.");
    if (type === "sam" && !this.hasTech(nation, "Integrated Air Defense")) return this.fail("Research Integrated Air Defense first.");
    if (type === "mars" && !this.hasTech(nation, "Mars Habitation")) return this.fail("Research Mars Habitation first.");
    const ownedCount = this.buildings.filter((building) => building.owner === ownerId && building.type === type && building.integrity > 0).length;
    if (ownedCount >= definition.limit) return this.fail(`${definition.name} limit reached (${definition.limit}).`);
    if (definition.wonder && this.hasCompletedWonder(type)) return this.fail("Another nation has already completed that Wonder.");
    if (nation.money < definition.cost) {
      if (ownerId === this.playerId) this.addEvent("warn", `Not enough money for ${definition.name}.`);
      return this.fail(`Need ${Math.ceil(definition.cost - nation.money).toLocaleString()} more ¤ for ${definition.name}.`);
    }
    nation.money -= definition.cost;
    const building: Building = {
      id: this.nextBuildingId++, type, owner: ownerId, cell, state: "constructing", progress: 0,
      buildTicks: definition.buildSeconds * TICKS_PER_SECOND, integrity: 100, level: 1,
      wonder: Boolean(definition.wonder), cooldownUntil: 0,
    };
    this.buildings.push(building);
    this.addEvent(definition.wonder ? "warn" : "info", `${nation.name} began ${definition.wonder ? "the Wonder " : ""}${definition.name}.`);
    return true;
  }

  private repairBuilding(ownerId: number, buildingId: number): boolean {
    const building = this.buildings.find((item) => item.id === buildingId);
    const nation = this.nation(ownerId);
    if (!building || !nation || building.owner !== ownerId || building.state !== "damaged") return false;
    const cost = BUILDINGS[building.type].cost * 0.3;
    if (nation.money < cost) return false;
    nation.money -= cost;
    building.state = "repairing";
    building.progress = 0;
    building.buildTicks = Math.round(BUILDINGS[building.type].buildSeconds * TICKS_PER_SECOND * 0.5);
    return true;
  }

  private updateBuildings(): void {
    for (const building of this.buildings) {
      if (building.state !== "constructing" && building.state !== "repairing") continue;
      building.progress += 1;
      if (building.progress < building.buildTicks) continue;
      building.state = "completed";
      building.integrity = 100;
      if (building.wonder) this.resolveWonderRace(building);
      const nation = this.nation(building.owner);
      this.addEvent("good", `${nation?.name ?? "A nation"} completed ${BUILDINGS[building.type].name}.`);
      if (building.type === "mars" && nation) {
        this.winner = nation.id;
        this.mode = nation.id === this.playerId ? "victory" : "defeat";
        this.addEvent("good", `${nation.name} established the first Mars Base and won the match.`);
      }
      if (building.type === "port") this.encirclementDirty = true;
    }
  }

  private resolveWonderRace(winner: Building): void {
    for (const rival of this.buildings) {
      if (rival.id === winner.id || rival.type !== winner.type || rival.state !== "constructing") continue;
      const owner = this.nation(rival.owner);
      if (owner) owner.money += BUILDINGS[rival.type].cost * 0.75;
      rival.integrity = 0;
      rival.state = "damaged";
    }
  }

  private researchTech(ownerId: number, techId: string): boolean {
    const nation = this.nation(ownerId);
    const tech = TECHS.find((item) => item.id === techId);
    if (!nation || !tech) return this.fail("That technology is unavailable.");
    if (nation.techs.includes(tech.id)) return this.fail(`${tech.name} has already been researched.`);
    if (tech.era !== nation.era) return this.fail(`${tech.name} is not available in the ${nation.era} Era.`);
    if (nation.research < tech.cost) return this.fail(`Need ${Math.ceil(tech.cost - nation.research)} more RP for ${tech.name}.`);
    nation.research -= tech.cost;
    nation.techs.push(tech.id);
    this.addEvent("good", `${nation.name} researched ${tech.name}.`);
    if (nation.techs.filter((id) => TECHS.find((item) => item.id === id)?.era === nation.era).length >= 3) this.advanceEra(nation);
    return true;
  }

  private advanceEra(nation: Nation): void {
    const current = ERA_ORDER.indexOf(nation.era);
    if (current >= ERA_ORDER.length - 1) return;
    for (let eraIndex = 0; eraIndex <= current; eraIndex += 1) {
      for (const tech of TECHS.filter((item) => item.era === ERA_ORDER[eraIndex])) if (!nation.techs.includes(tech.id)) nation.techs.push(tech.id);
    }
    nation.era = ERA_ORDER[current + 1];
    nation.research += 300;
    this.addEvent("good", `${nation.name} entered the ${nation.era} Era.`);
  }

  private hasTech(nation: Nation, name: string): boolean {
    return nation.techs.some((id) => TECHS.find((tech) => tech.id === id)?.name === name);
  }

  private launchMissile(ownerId: number, targetCell: number, kind: Exclude<MissileKind, "interceptor" | "warhead">): boolean {
    const nation = this.nation(ownerId);
    const targetOwner = this.owner[targetCell];
    if (!nation || targetOwner === ownerId || this.world.terrain[targetCell] === TerrainKind.Ocean) return false;
    const silo = this.buildings.find((building) => building.owner === ownerId && building.type === "silo" && building.state === "completed" && building.cooldownUntil <= this.tick);
    if (!silo || ERA_ORDER.indexOf(nation.era) < ERA_ORDER.indexOf("Modern")) return false;
    const costs = { atomic: 6000, hydrogen: 12000, mirv: 21000 } as const;
    if (kind === "hydrogen" && !this.hasTech(nation, "Thermonuclear Engineering")) return false;
    if (kind === "mirv" && !this.hasTech(nation, "Multiple Reentry Systems")) return false;
    const distance = haversineKm(silo.cell, targetCell, this.world);
    if (nation.era !== "Space" && distance > 10000) return false;
    if (nation.money < costs[kind]) return false;
    nation.money -= costs[kind];
    const flightTicks = Math.round(Math.max(6, Math.min(20, distance / 600)) * TICKS_PER_SECOND);
    const launchTick = this.tick + 5 * TICKS_PER_SECOND;
    const missile: Missile = {
      id: this.nextMissileId++, kind, owner: ownerId, sourceBuilding: silo.id, sourceCell: silo.cell,
      targetCell, launchTick, impactTick: launchTick + flightTicks,
      splitTick: kind === "mirv" ? launchTick + Math.round(flightTicks * 0.6) : 0,
      intercepted: false, resolved: false,
    };
    this.missiles.push(missile);
    silo.cooldownUntil = this.tick + ({ atomic: 45, hydrogen: 75, mirv: 120 }[kind] * TICKS_PER_SECOND);
    this.addEvent("danger", `${nation.name} is arming a ${kind.toUpperCase()} missile.`);
    return true;
  }

  private updateMissiles(): void {
    for (const missile of [...this.missiles]) {
      if (missile.resolved || this.tick < missile.launchTick) continue;
      if (missile.kind === "interceptor" && this.tick >= missile.impactTick) {
        const target = this.missiles.find((item) => item.id === missile.targetMissile);
        if (target && !target.resolved) {
          target.intercepted = true;
          target.resolved = true;
          this.addEvent("good", `A SAM interceptor destroyed an incoming ${target.kind.toUpperCase()} above the globe.`);
        }
        missile.resolved = true;
        continue;
      }
      if (missile.kind !== "interceptor") this.trySamIntercept(missile);
      if (missile.kind === "mirv" && !missile.intercepted && this.tick >= missile.splitTick) {
        this.splitMirv(missile);
        continue;
      }
      if (this.tick >= missile.impactTick && !missile.intercepted) {
        this.resolveImpact(missile);
        missile.resolved = true;
      }
    }
  }

  private trySamIntercept(missile: Missile): void {
    if (this.missiles.some((item) => item.kind === "interceptor" && item.targetMissile === missile.id && !item.resolved)) return;
    const targetOwner = this.owner[missile.targetCell];
    const targetNation = this.nation(targetOwner);
    const sams = this.buildings
      .filter((building) => building.type === "sam" && building.state === "completed" && building.cooldownUntil <= this.tick)
      .filter((building) => building.owner !== missile.owner && (building.owner === targetOwner || targetNation?.allies.includes(building.owner)))
      .filter((building) => haversineKm(building.cell, missile.targetCell, this.world) <= (this.nation(building.owner)?.era === "Space" ? 1200 : 900));
    if (!sams.length) return;
    const sam = sams.sort((a, b) => haversineKm(a.cell, missile.targetCell, this.world) - haversineKm(b.cell, missile.targetCell, this.world))[0];
    const remaining = missile.impactTick - this.tick;
    if (remaining < 8) return;
    const advanced = this.nation(sam.owner)?.era === "Space";
    sam.cooldownUntil = this.tick + Math.round((advanced ? 5.5 : 8) * TICKS_PER_SECOND);
    this.missiles.push({
      id: this.nextMissileId++, kind: "interceptor", owner: sam.owner, sourceBuilding: sam.id,
      sourceCell: sam.cell, targetCell: missile.targetCell, launchTick: this.tick,
      impactTick: this.tick + Math.max(5, Math.round(remaining * 0.48)), splitTick: 0,
      intercepted: false, resolved: false, targetMissile: missile.id,
    });
    this.addEvent("info", `${this.nation(sam.owner)?.name} launched a SAM interceptor.`);
  }

  private splitMirv(missile: Missile): void {
    missile.resolved = true;
    const x = missile.targetCell % this.world.width;
    const y = Math.floor(missile.targetCell / this.world.width);
    const offsets = [[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]];
    for (const [dx, dy] of offsets) {
      const tx = (x + dx + this.world.width) % this.world.width;
      const ty = Math.max(0, Math.min(this.world.height - 1, y + dy));
      let target = ty * this.world.width + tx;
      if (this.world.terrain[target] === TerrainKind.Ocean) target = missile.targetCell;
      this.missiles.push({
        id: this.nextMissileId++, kind: "warhead", owner: missile.owner, sourceBuilding: missile.sourceBuilding,
        sourceCell: missile.sourceCell, targetCell: target, launchTick: this.tick,
        impactTick: missile.impactTick + this.random.int(8), splitTick: 0, intercepted: false, resolved: false,
      });
    }
    this.addEvent("danger", "A MIRV bus separated into five independent warheads.");
  }

  private resolveImpact(missile: Missile): void {
    const parameters = {
      atomic: { blast: 150, fallout: 225, kill: 0.6, seconds: 90 },
      hydrogen: { blast: 300, fallout: 450, kill: 0.85, seconds: 150 },
      warhead: { blast: 110, fallout: 180, kill: 0.55, seconds: 120 },
      mirv: { blast: 0, fallout: 0, kill: 0, seconds: 0 },
      interceptor: { blast: 0, fallout: 0, kill: 0, seconds: 0 },
    }[missile.kind];
    const affectedByNation = new Map<number, number>();
    for (const cell of this.world.landCells) {
      const distance = haversineKm(cell, missile.targetCell, this.world);
      if (distance > parameters.fallout) continue;
      const owner = this.owner[cell];
      if (owner > 0) affectedByNation.set(owner, (affectedByNation.get(owner) ?? 0) + 1);
      this.owner[cell] = 0;
      this.falloutUntil[cell] = Math.max(this.falloutUntil[cell], this.tick + parameters.seconds * TICKS_PER_SECOND);
      this.cellDefenseMultiplier[cell] = 1;
      if (distance <= parameters.blast) {
        for (const building of this.buildings) {
          if (building.cell !== cell || building.integrity <= 0) continue;
          if (building.wonder) {
            building.state = "damaged";
            building.integrity = 0;
          } else {
            building.integrity = 0;
            building.state = "damaged";
          }
        }
      }
    }
    for (const [owner, hitCells] of affectedByNation) {
      const nation = this.nation(owner);
      if (!nation) continue;
      const localShare = Math.min(1, hitCells / Math.max(1, nation.land));
      nation.population *= Math.max(0, 1 - localShare * parameters.kill);
      this.recalculateNation(owner);
      if (nation.land === 0 && nation.alive) this.eliminate(nation, this.nation(missile.owner));
    }
    this.encirclementDirty = true;
    this.addEvent("danger", `${missile.kind.toUpperCase()} impact created a radioactive fallout zone.`);
  }

  private updateFallout(): void {
    if (this.tick % TICKS_PER_SECOND !== 0) return;
    let expired = false;
    for (const cell of this.world.landCells) {
      if (this.falloutUntil[cell] > 0 && this.falloutUntil[cell] <= this.tick) {
        this.falloutUntil[cell] = 0;
        expired = true;
      }
    }
    if (expired) this.encirclementDirty = true;
  }

  private applyDiplomacy(ownerId: number, otherId: number, action: "alliance" | "trade" | "break"): boolean {
    const a = this.nation(ownerId);
    const b = this.nation(otherId);
    if (!a || !b || !b.alive || a.id === b.id || b.kind === "tribe") return false;
    if (action === "alliance") {
      if (!a.allies.includes(b.id)) a.allies.push(b.id);
      if (!b.allies.includes(a.id)) b.allies.push(a.id);
      this.addEvent("good", `${a.name} and ${b.name} formed an alliance.`);
    } else if (action === "trade") {
      if (!a.tradePartners.includes(b.id)) a.tradePartners.push(b.id);
      if (!b.tradePartners.includes(a.id)) b.tradePartners.push(a.id);
      this.addEvent("good", `${a.name} and ${b.name} opened trade.`);
    } else {
      a.allies = a.allies.filter((id) => id !== b.id);
      b.allies = b.allies.filter((id) => id !== a.id);
      a.tradePartners = a.tradePartners.filter((id) => id !== b.id);
      b.tradePartners = b.tradePartners.filter((id) => id !== a.id);
      this.addEvent("warn", `${a.name} ended its agreements with ${b.name}.`);
    }
    return true;
  }

  private updateAI(): void {
    for (const nation of this.nations) {
      if (!nation.alive || nation.kind === "human" || this.tick < nation.aiNextTick) continue;
      const delaySeconds = nation.kind === "tribe" ? 3.5 : ({ beginner: 3, standard: 2, hard: 1.3, expert: 0.9, stress: 0.5 }[nation.difficulty]);
      nation.aiNextTick = this.tick + Math.round(delaySeconds * TICKS_PER_SECOND) + this.random.int(12);
      if (nation.kind === "tribe") this.updateTribe(nation);
      else this.updateFullAI(nation);
    }
  }

  private updateTribe(nation: Nation): void {
    if (this.attacks.some((attack) => attack.active && attack.attacker === nation.id)) return;
    const neutral = this.findAdjacentCell(nation.id, 0);
    if (neutral >= 0 && nation.population > 900) this.createAttack(nation.id, neutral, 0.22);
  }

  private updateFullAI(nation: Nation): void {
    const activeEncirclement = [...this.encirclements.values()].find((status) => status.owner === nation.id && status.state === "active");
    if (activeEncirclement) {
      const port = this.buildings.find((building) => building.owner === nation.id && building.type === "port" && building.state === "damaged");
      if (port && nation.money >= BUILDINGS.port.cost * 0.3) this.repairBuilding(nation.id, port.id);
    }
    const availableTech = TECHS.find((tech) => tech.era === nation.era && !nation.techs.includes(tech.id) && tech.cost <= nation.research);
    if (availableTech && (nation.personality === "technologist" || this.random.next() < 0.5)) this.researchTech(nation.id, availableTech.id);
    this.aiBuild(nation);
    if (ERA_ORDER.indexOf(nation.era) >= ERA_ORDER.indexOf("Modern") && this.random.next() < 0.08) this.aiStrategicWeapons(nation);
    const active = this.attacks.filter((attack) => attack.active && attack.attacker === nation.id);
    if (active.length >= (nation.personality === "militarist" ? 3 : 2)) return;
    const neutral = this.findAdjacentCell(nation.id, 0);
    if (neutral >= 0 && nation.population > nation.maxPopulation * 0.32) {
      this.createAttack(nation.id, neutral, nation.personality === "expansionist" ? 0.35 : 0.22);
      return;
    }
    const enemies = this.adjacentOwners(nation.id).filter((id) => id > 0 && !nation.allies.includes(id));
    if (enemies.length && nation.population > nation.maxPopulation * 0.55) {
      const target = this.findAdjacentCell(nation.id, this.random.pick(enemies));
      if (target >= 0) this.createAttack(nation.id, target, nation.personality === "militarist" ? 0.48 : 0.3);
    }
  }

  private aiBuild(nation: Nation): void {
    const counts = this.buildingCounts(nation.id);
    const candidates: BuildingType[] = [];
    if (counts.city < 2) candidates.push("city");
    if (ERA_ORDER.indexOf(nation.era) >= 1 && counts.fortress < 2) candidates.push("fortress");
    if (ERA_ORDER.indexOf(nation.era) >= 1 && counts.port < 1) candidates.push("port");
    if (ERA_ORDER.indexOf(nation.era) >= 2 && counts.university < 1) candidates.push("university");
    if (ERA_ORDER.indexOf(nation.era) >= 2 && counts.market < 1) candidates.push("market");
    if (ERA_ORDER.indexOf(nation.era) >= 3 && this.hasTech(nation, "Integrated Air Defense") && counts.sam < 2) candidates.push("sam");
    if (ERA_ORDER.indexOf(nation.era) >= 3 && this.hasTech(nation, "Strategic Rocketry") && counts.silo < 1) candidates.push("silo");
    for (const type of candidates) {
      const definition = BUILDINGS[type];
      if (nation.money < definition.cost * 1.2) continue;
      const cell = this.findBuildingCell(nation.id, type);
      if (cell >= 0 && this.placeBuilding(nation.id, cell, type)) break;
    }
  }

  private aiStrategicWeapons(nation: Nation): void {
    const enemies = this.nations.filter((other) => other.alive && other.id !== nation.id && other.kind !== "tribe" && !nation.allies.includes(other.id));
    if (!enemies.length) return;
    enemies.sort((a, b) => b.land - a.land);
    const target = enemies[0];
    if (target.capital < 0) return;
    const kind: "atomic" | "hydrogen" | "mirv" = nation.era === "Space" && this.hasTech(nation, "Multiple Reentry Systems") && nation.money > 24000 ? "mirv" : nation.era === "Space" && this.hasTech(nation, "Thermonuclear Engineering") && nation.money > 15000 ? "hydrogen" : "atomic";
    this.launchMissile(nation.id, target.capital, kind);
  }

  private findAdjacentCell(ownerId: number, targetOwner: number): number {
    const candidates: number[] = [];
    for (const cell of this.world.landCells) {
      if (this.owner[cell] !== targetOwner || this.falloutUntil[cell] > this.tick) continue;
      if (neighbors(cell, this.world).some((next) => this.owner[next] === ownerId)) candidates.push(cell);
    }
    return candidates.length ? this.random.pick(candidates) : -1;
  }

  private adjacentOwners(ownerId: number): number[] {
    const found = new Set<number>();
    for (const cell of this.world.landCells) {
      if (this.owner[cell] !== ownerId) continue;
      for (const next of neighbors(cell, this.world)) if (this.owner[next] !== ownerId && this.world.terrain[next] !== TerrainKind.Ocean) found.add(this.owner[next]);
    }
    return [...found];
  }

  private findBuildingCell(ownerId: number, type: BuildingType): number {
    const candidates = this.world.landCells.filter((cell) => this.owner[cell] === ownerId && !this.buildings.some((building) => building.cell === cell && building.integrity > 0));
    if (BUILDINGS[type].coastal) return candidates.find((cell) => neighbors(cell, this.world).some((next) => this.world.terrain[next] === TerrainKind.Ocean)) ?? -1;
    return candidates.length ? this.random.pick(candidates) : -1;
  }

  recalculateEncirclements(): void {
    this.encirclementDirty = false;
    this.cellDefenseMultiplier.fill(1);
    const visited = new Uint8Array(this.owner.length);
    const nextStatuses = new Map<string, EncirclementStatus>();
    for (const start of this.world.landCells) {
      const victimId = this.owner[start];
      if (victimId <= 0 || visited[start] || this.falloutUntil[start] > this.tick) continue;
      const component: number[] = [];
      const queue = [start];
      visited[start] = 1;
      const boundaryOwners = new Set<number>();
      let hasCompletedPort = false;
      while (queue.length) {
        const cell = queue.pop()!;
        component.push(cell);
        if (this.buildings.some((building) => building.cell === cell && building.owner === victimId && building.type === "port" && building.state === "completed" && building.integrity > 0)) hasCompletedPort = true;
        for (const next of neighbors(cell, this.world)) {
          if (this.world.terrain[next] === TerrainKind.Ocean) continue;
          if (this.falloutUntil[next] > this.tick) {
            boundaryOwners.add(-1);
            continue;
          }
          if (this.owner[next] === victimId) {
            if (!visited[next]) {
              visited[next] = 1;
              queue.push(next);
            }
          } else boundaryOwners.add(this.owner[next]);
        }
      }
      const boundary = [...boundaryOwners];
      if (hasCompletedPort || boundary.length !== 1 || boundary[0] <= 0) continue;
      const surrounder = this.nation(boundary[0]);
      if (!surrounder || !FULL_NATION_KINDS.has(surrounder.kind)) continue;
      if (this.nation(victimId)?.allies.includes(surrounder.id)) continue;
      let representativeCell = component[0];
      for (const cell of component) if (cell < representativeCell) representativeCell = cell;
      const key = `${victimId}:${representativeCell}`;
      const previous = this.encirclements.get(key);
      const candidateSinceTick = previous?.surrounder === surrounder.id ? previous.candidateSinceTick : this.tick;
      const active = this.tick - candidateSinceTick >= 10 * TICKS_PER_SECOND;
      const status: EncirclementStatus = {
        key, owner: victimId, surrounder: surrounder.id, cells: component, representativeCell,
        state: active ? "active" : "candidate", candidateSinceTick,
        activationTick: candidateSinceTick + 10 * TICKS_PER_SECOND,
        suppliedByPort: false, defenseMultiplier: active ? 0.1 : 1,
      };
      nextStatuses.set(key, status);
      if (active) for (const cell of component) this.cellDefenseMultiplier[cell] = 0.1;
      if ((!previous || previous.state !== status.state) && status.state === "active") {
        this.addEvent("danger", `${this.nation(victimId)?.name} is encircled by ${surrounder.name}: defense reduced to 10%.`);
      }
    }
    this.encirclements.clear();
    for (const [key, value] of nextStatuses) this.encirclements.set(key, value);
  }

  private recalculateNation(id: number): void {
    const nation = this.nation(id);
    if (!nation) return;
    let land = 0;
    for (const cell of this.world.landCells) if (this.owner[cell] === id) land += 1;
    nation.land = land;
  }

  private recalculateAllNations(): void {
    for (const nation of this.nations) this.recalculateNation(nation.id);
  }

  private checkVictory(): void {
    const playable = this.world.landCells.length;
    for (const nation of this.nations) {
      if (!nation.alive || nation.kind === "tribe") continue;
      if (nation.land / playable >= 0.7) {
        this.winner = nation.id;
        this.mode = nation.id === this.playerId ? "victory" : "defeat";
        this.addEvent("good", `${nation.name} controls 70% of Earth and won the match.`);
        return;
      }
    }
  }

  private addEvent(tone: GameEvent["tone"], message: string): void {
    this.events.push({ id: this.nextEventId++, tick: this.tick, tone, message });
    if (this.events.length > 80) this.events.splice(0, this.events.length - 80);
  }

  summary(): GameSummary {
    const falloutCells = this.world.landCells.filter((cell) => this.falloutUntil[cell] > this.tick);
    return {
      mode: this.mode, tick: this.tick, speed: this.speed, paused: this.paused,
      playerId: this.playerId, selectedCell: this.selectedCell, selectedNation: this.selectedNation,
      player: this.nation(this.playerId), nations: this.nations, buildings: this.buildings.filter((building) => building.integrity > 0 || building.wonder),
      attacks: this.attacks.filter((attack) => attack.active), missiles: this.missiles.filter((missile) => !missile.resolved),
      navalExpeditions: this.navalExpeditions.filter((expedition) => expedition.active && !expedition.resolved),
      encirclements: [...this.encirclements.values()], events: this.events.slice(-12), falloutCells,
      winner: this.winner, spawnSeconds: this.mode === "spawn" ? Math.max(0, (this.spawnDeadline - this.tick) / TICKS_PER_SECOND) : undefined,
    };
  }

  stateHash(): string {
    let hash = 2166136261 >>> 0;
    const mix = (value: number): void => {
      hash ^= value | 0;
      hash = Math.imul(hash, 16777619) >>> 0;
    };
    mix(this.tick);
    mix(this.random.state);
    mix(this.mode.length);
    for (let cell = 0; cell < this.owner.length; cell += 1) {
      mix(this.owner[cell]);
      if (this.falloutUntil[cell]) mix(this.falloutUntil[cell] ^ cell);
    }
    for (const nation of this.nations) {
      mix(nation.id); mix(nation.land); mix(Math.round(nation.population * 10));
      mix(Math.round(nation.money * 10)); mix(Math.round(nation.research * 10));
      mix(ERA_ORDER.indexOf(nation.era)); mix(nation.alive ? 1 : 0);
    }
    for (const building of this.buildings) {
      mix(building.id); mix(building.owner); mix(building.cell); mix(building.progress);
      mix(building.integrity); mix(building.cooldownUntil);
    }
    for (const attack of this.attacks) {
      mix(attack.id); mix(attack.attacker); mix(attack.defender); mix(attack.targetCell); mix(attack.frontCell);
      mix(Math.round(attack.troops)); mix(attack.active ? 1 : 0);
    }
    for (const expedition of this.navalExpeditions) {
      mix(expedition.id); mix(expedition.owner); mix(expedition.sourceCell); mix(expedition.targetCell);
      mix(expedition.committedPopulation); mix(expedition.arrivalTick); mix(expedition.active ? 1 : 0);
    }
    for (const missile of this.missiles) {
      mix(missile.id); mix(missile.targetCell); mix(missile.launchTick); mix(missile.impactTick); mix(missile.resolved ? 1 : 0);
    }
    for (const status of [...this.encirclements.values()].sort((a, b) => a.key.localeCompare(b.key))) {
      mix(status.owner); mix(status.surrounder); mix(status.representativeCell); mix(status.candidateSinceTick);
      mix(status.state === "active" ? 1 : 0);
    }
    return hash.toString(16).padStart(8, "0");
  }

  save(): void {
    if (this.mode !== "playing") return;
    const save: SaveGame = {
      version: 1, config: this.config, tick: this.tick, owner: Array.from(this.owner), falloutUntil: Array.from(this.falloutUntil),
      nations: structuredClone(this.nations), buildings: structuredClone(this.buildings), attacks: structuredClone(this.attacks),
      navalExpeditions: structuredClone(this.navalExpeditions),
      missiles: structuredClone(this.missiles), mode: this.mode, winner: this.winner,
      randomState: this.random.state, nextAttackId: this.nextAttackId, nextNavalId: this.nextNavalId, nextBuildingId: this.nextBuildingId,
      nextMissileId: this.nextMissileId, nextEventId: this.nextEventId,
    };
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  }

  hasSave(): boolean {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    try {
      const save = JSON.parse(raw) as SaveGame;
      return save.version === 1 && save.owner.length === this.owner.length;
    } catch {
      return false;
    }
  }

  load(): boolean {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    try {
      const save = JSON.parse(raw) as SaveGame;
      if (save.version !== 1 || save.owner.length !== this.owner.length) return false;
      this.config = save.config;
      this.tick = save.tick;
      this.owner.set(save.owner);
      for (let cell = 0; cell < this.owner.length; cell += 1) if (this.world.terrain[cell] === TerrainKind.Ocean) this.owner[cell] = 0;
      this.falloutUntil.set(save.falloutUntil);
      this.nations.splice(0, this.nations.length, ...save.nations);
      this.buildings.splice(0, this.buildings.length, ...save.buildings);
      this.attacks.splice(0, this.attacks.length, ...save.attacks.map((attack) => ({
        ...attack,
        frontCell: attack.frontCell ?? attack.targetCell,
        troops: attack.troops ?? Math.max(1, Math.floor((save.nations[attack.attacker - 1]?.population ?? 1) * attack.commitment)),
      })));
      this.navalExpeditions.splice(0, this.navalExpeditions.length, ...(save.navalExpeditions ?? []));
      this.missiles.splice(0, this.missiles.length, ...save.missiles);
      this.mode = save.mode;
      this.winner = save.winner;
      this.random = new SeededRandom(save.randomState ?? (this.config.seed + this.tick));
      this.nextAttackId = save.nextAttackId ?? (Math.max(0, ...this.attacks.map((item) => item.id)) + 1);
      this.nextNavalId = save.nextNavalId ?? (Math.max(0, ...this.navalExpeditions.map((item) => item.id)) + 1);
      this.nextBuildingId = save.nextBuildingId ?? (Math.max(0, ...this.buildings.map((item) => item.id)) + 1);
      this.nextMissileId = save.nextMissileId ?? (Math.max(0, ...this.missiles.map((item) => item.id)) + 1);
      this.nextEventId = save.nextEventId ?? (Math.max(0, ...this.events.map((item) => item.id)) + 1);
      this.autosaveTick = this.tick + 60 * TICKS_PER_SECOND;
      this.recalculateAllNations();
      this.encirclementDirty = true;
      this.recalculateEncirclements();
      this.addEvent("good", "Saved match restored.");
      return true;
    } catch {
      return false;
    }
  }
}
