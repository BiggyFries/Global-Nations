import {
  BUILDINGS,
  EMBLEMS,
  ERA_ORDER,
  ERA_UPGRADE_COST,
  ERA_UPGRADE_SECONDS,
  MAX_BUILDING_LEVEL,
  NATION_COLORS,
  NATION_FLAGS,
  NATION_NAMES,
  PERSONALITIES,
  TECHS,
  TERRAIN_INFO,
  TRIBE_NAMES,
  buildingUpgradeCost,
  buildingUpgradeSeconds,
} from "./data";
import {
  NETWORK_BROADCAST_TICKS,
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
  type NetworkFrame,
  type SaveGame,
  type TradeShip,
  type Warship,
  type WorldData,
} from "./types";
import { adjacentRiverIds, cellToLonLat, haversineKm, isPlayableLand, lonLatToCell, neighbors } from "./world";
import { expansionTickFraction } from "./expansion";

const SAVE_KEY = "global-nations-save-v2";
const NO_BUILDINGS: readonly Building[] = [];
const FULL_NATION_KINDS = new Set(["human", "ai"]);
const WARSHIP_COST = 1200;
const MAX_WARSHIPS_PER_NATION = 8;
const MIN_NATION_POPULATION = 10;
const CAPITAL_POPULATION = 7600;
const MIN_BUILDING_SPACING_CELLS = 2;
const FORTRESS_DEFENSE_RANGE_KM = 450;
const WARSHIP_PURSUIT_RANGE_KM = 20_050;

class CellMinHeap {
  private readonly items: Array<{ cell: number; score: number }> = [];
  get size(): number { return this.items.length; }
  push(cell: number, score: number): void {
    const item = { cell, score };
    this.items.push(item);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.items[parent].score <= score) break;
      this.items[index] = this.items[parent];
      index = parent;
    }
    this.items[index] = item;
  }
  pop(): { cell: number; score: number } | undefined {
    const root = this.items[0];
    const tail = this.items.pop();
    if (!tail || this.items.length === 0) return root;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      if (left >= this.items.length) break;
      const child = right < this.items.length && this.items[right].score < this.items[left].score ? right : left;
      if (this.items[child].score >= tail.score) break;
      this.items[index] = this.items[child];
      index = child;
    }
    this.items[index] = tail;
    return root;
  }
}

function emptyNationStats(): Nation["stats"] {
  return {
    landCaptured: 0,
    peakLand: 0,
    moneyEarned: 0,
    piracyStolen: 0,
    researchGenerated: 0,
    warshipsBuilt: 0,
    tradeVoyages: 0,
    nukesLaunched: 0,
    missilesIntercepted: 0,
    capitalsCaptured: 0,
    buildingsCompleted: 0,
  };
}

function encodeOwnerRuns(values: Int16Array): number[] {
  if (values.length === 0) return [];
  const runs: number[] = [];
  let value = values[0];
  let count = 1;
  for (let index = 1; index < values.length; index += 1) {
    if (values[index] === value) {
      count += 1;
      continue;
    }
    runs.push(value, count);
    value = values[index];
    count = 1;
  }
  runs.push(value, count);
  return runs;
}

function decodeOwnerRuns(runs: number[] | undefined, length: number): Int16Array | null {
  if (!Array.isArray(runs) || runs.length % 2 !== 0) return null;
  const decoded = new Int16Array(length);
  let offset = 0;
  for (let index = 0; index < runs.length; index += 2) {
    const value = runs[index];
    const count = runs[index + 1];
    if (!Number.isInteger(value) || !Number.isInteger(count) || count <= 0 || offset + count > length) return null;
    decoded.fill(value, offset, offset + count);
    offset += count;
  }
  return offset === length ? decoded : null;
}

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
  private readonly attackFrontierSets = new Map<number, Set<number>>();
  readonly owner: Int16Array;
  readonly falloutUntil: Int32Array;
  readonly cellDefenseMultiplier: Float32Array;
  readonly nations: Nation[] = [];
  readonly buildings: Building[] = [];
  readonly attacks: AttackFront[] = [];
  readonly navalExpeditions: NavalExpedition[] = [];
  readonly tradeShips: TradeShip[] = [];
  readonly warships: Warship[] = [];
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
  commandRevision = 0;
  reservedCell = -1;
  spawnDeadline = 0;
  winner?: number;
  private random: SeededRandom;
  private nextAttackId = 1;
  private nextNavalId = 1;
  private nextTradeShipId = 1;
  private nextWarshipId = 1;
  private nextBuildingId = 1;
  private nextMissileId = 1;
  private nextEventId = 1;
  private encirclementDirty = true;
  private encirclementDirtySinceTick = 0;
  private autosaveTick = 600;
  private autosavePending = false;
  private commandFailureText = "";
  private commandListener?: (playerId: number, command: GameCommand, tick: number) => void;
  private suppressCommandBroadcast = false;
  private readonly attackVisitMarks: Uint32Array;
  private attackVisitToken = 0;
  private readonly encirclementVisitMarks: Uint32Array;
  private encirclementVisitToken = 0;
  private readonly activeFalloutCells = new Set<number>();
  private readonly pendingOwnerChanges = new Map<number, number>();
  private frontierRevision = -1;
  private frontierByOwner = new Map<number, Map<number, number[]>>();
  private readonly waterRouteCache = new Map<string, number[]>();
  ownershipRevision = 0;
  mapRevision = 0;
  lastSaveBytes = 0;
  lastSaveDurationMs = 0;

  constructor(readonly world: WorldData, config?: Partial<GameConfig>) {
    this.config = {
      seed: config?.seed ?? 42,
      aiCount: config?.aiCount ?? 7,
      tribeCount: config?.tribeCount ?? 50,
      difficulty: config?.difficulty ?? "beginner",
      tutorial: config?.tutorial ?? true,
      playerName: config?.playerName ?? "New Nation",
      playerColor: config?.playerColor ?? "#48a8ff",
      playerFlag: config?.playerFlag ?? NATION_FLAGS[0],
      devMode: config?.devMode ?? false,
    };
    this.random = new SeededRandom(this.config.seed || 1);
    this.owner = new Int16Array(world.width * world.height);
    this.falloutUntil = new Int32Array(world.width * world.height);
    this.cellDefenseMultiplier = new Float32Array(world.width * world.height);
    this.attackVisitMarks = new Uint32Array(world.width * world.height);
    this.encirclementVisitMarks = new Uint32Array(world.width * world.height);
    this.cellDefenseMultiplier.fill(1);
  }

  start(config: GameConfig): void {
    this.config = { ...config };
    this.random = new SeededRandom(config.seed || 1);
    this.owner.fill(0);
    this.falloutUntil.fill(0);
    this.activeFalloutCells.clear();
    this.pendingOwnerChanges.clear();
    this.waterRouteCache.clear();
    this.ownershipRevision = 0;
    this.mapRevision = 0;
    this.frontierRevision = -1;
    this.frontierByOwner.clear();
    this.attackVisitToken = 0;
    this.encirclementVisitToken = 0;
    this.cellDefenseMultiplier.fill(1);
    this.nations.length = 0;
    this.buildings.length = 0;
    this.attacks.length = 0;
    this.attackFrontierSets.clear();
    this.navalExpeditions.length = 0;
    this.tradeShips.length = 0;
    this.warships.length = 0;
    this.missiles.length = 0;
    this.encirclements.clear();
    this.events.length = 0;
    this.tick = 0;
    this.autosaveTick = 60 * TICKS_PER_SECOND;
    this.autosavePending = false;
    this.lastSaveBytes = 0;
    this.lastSaveDurationMs = 0;
    this.winner = undefined;
    this.paused = false;
    this.speed = 1;
    this.mode = "spawn";
    this.spawnDeadline = 20 * TICKS_PER_SECOND;
    this.reservedCell = this.findAutoSpawn([]);
    this.selectedCell = this.reservedCell;
    const player = this.createNation("human", config.playerName || "New Nation", config.playerColor, config.difficulty, 0);
    player.emblem = config.playerFlag || NATION_FLAGS[0];
    this.addEvent("info", "Choose your Capital. You may move the reservation until the 20-second timer ends.");
  }

  private createNation(kind: Nation["kind"], name: string, color: string, difficulty: Nation["difficulty"], index: number): Nation {
    const nation: Nation = {
      id: this.nations.length + 1,
      name,
      kind,
      color,
      emblem: kind === "tribe" ? "●" : NATION_FLAGS[index % NATION_FLAGS.length] ?? EMBLEMS[index % EMBLEMS.length],
      capital: -1,
      population: kind === "tribe" ? 2600 : 7600,
      maxPopulation: kind === "tribe" ? 5500 : 12000,
      money: kind === "tribe" ? 400 : 3600,
      research: kind === "tribe" ? 0 : 80,
      totalResearch: kind === "tribe" ? 0 : 80,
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
      eraUpgradeTarget: undefined,
      eraUpgradeStartedTick: undefined,
      eraUpgradeCompleteTick: undefined,
      stats: emptyNationStats(),
    };
    this.nations.push(nation);
    return nation;
  }

  command(command: GameCommand): boolean {
    const success = this.executeCommand(command);
    if (success) this.commandRevision += 1;
    if (success && !this.suppressCommandBroadcast) this.commandListener?.(this.playerId, command, this.tick);
    return success;
  }

  private executeCommand(command: GameCommand): boolean {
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
      case "attack_all":
        return this.createAllAngleAttack(player.id, command.cell, command.commitment);
      case "naval_attack":
        return this.createNavalExpedition(player.id, command.cell, command.commitment);
      case "stop_attacks":
        return this.stopAllAttacks(player.id);
      case "retreat_attack":
        return this.retreatAttack(player.id, command.attackId);
      case "defend_attack":
        return this.defendAttack(player.id, command.attackId, command.commitment);
      case "retreat_fleet":
        return this.retreatFleet(player.id, command.expeditionId);
      case "build_warship":
        return this.buildWarship(player.id, command.portId);
      case "move_warship":
        return this.moveWarship(player.id, command.warshipId, command.cell);
      case "build":
        return this.placeBuilding(player.id, command.cell, command.building);
      case "upgrade_building":
        return this.upgradeBuilding(player.id, command.buildingId);
      case "repair":
        return this.repairBuilding(player.id, command.buildingId);
      case "research":
        return this.researchTech(player.id, command.techId);
      case "upgrade_era":
        return this.startEraUpgrade(player.id);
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
        this.advanceEra(player, true);
        return true;
      default:
        return false;
    }
  }

  onLocalCommand(listener: (playerId: number, command: GameCommand, tick: number) => void): void {
    this.commandListener = listener;
  }

  executeRemoteCommand(playerId: number, command: GameCommand): boolean {
    if (playerId < 1 || playerId > this.nations.length) return false;
    const localPlayerId = this.playerId;
    this.suppressCommandBroadcast = true;
    this.playerId = playerId;
    const success = this.command(command);
    this.playerId = localPlayerId;
    this.suppressCommandBroadcast = false;
    return success;
  }

  startFriendMatch(config: GameConfig, players: Array<{ name: string; color: string; flag?: string }>, localPlayerId: number): void {
    const fullConfig = { ...config, aiCount: Math.max(config.aiCount, players.length - 1), tutorial: false };
    this.playerId = 1;
    this.start(fullConfig);
    this.finalizeSpawns();
    for (let index = 0; index < players.length && index < this.nations.length; index += 1) {
      const nation = this.nations[index];
      nation.kind = "human";
      nation.name = players[index].name;
      nation.color = players[index].color;
      nation.emblem = players[index].flag || nation.emblem;
      nation.disconnected = false;
    }
    this.playerId = Math.max(1, Math.min(players.length, localPlayerId));
    const local = this.nation(this.playerId);
    if (local?.capital !== undefined) {
      this.selectedCell = local.capital;
      this.selectedNation = local.id;
    }
    this.addEvent("good", `Friend room started with ${players.length} human nation${players.length === 1 ? "" : "s"}.`, "chat");
  }

  commandFailure(): string {
    return this.commandFailureText;
  }

  canAttackByLand(ownerId: number, targetCell: number): boolean {
    const targetOwner = targetCell >= 0 && targetCell < this.owner.length ? this.owner[targetCell] : 0;
    return targetCell >= 0
      && targetCell < this.owner.length
      && isPlayableLand(targetCell, this.world)
      && this.owner[targetCell] !== ownerId
      && !this.areAllied(ownerId, targetOwner)
      && this.resolveLandFrontTarget(ownerId, targetCell) >= 0;
  }

  private setOwner(cell: number, owner: number): number {
    const previous = this.owner[cell];
    if (previous === owner) return previous;
    this.owner[cell] = owner;
    this.pendingOwnerChanges.set(cell, owner);
    this.ownershipRevision += 1;
    this.mapRevision += 1;
    this.frontierRevision = -1;
    return previous;
  }

  private markEncirclementDirty(): void {
    if (!this.encirclementDirty) this.encirclementDirtySinceTick = this.tick;
    this.encirclementDirty = true;
  }

  /**
   * Resolve a click anywhere inside one connected neutral/enemy territory
   * component to its nearest land cell that actually touches the attacker.
   * This preserves "click the region you mean" controls without allowing an
   * order to jump an ocean or a disconnected pocket.
   */
  private resolveLandFrontTarget(attackerId: number, clickedCell: number): number {
    if (clickedCell < 0 || clickedCell >= this.owner.length) return -1;
    if (!isPlayableLand(clickedCell, this.world) || this.owner[clickedCell] === attackerId) return -1;
    const targetOwner = this.owner[clickedCell];
    this.attackVisitToken = (this.attackVisitToken + 1) >>> 0;
    if (this.attackVisitToken === 0) {
      this.attackVisitMarks.fill(0);
      this.attackVisitToken = 1;
    }
    const queue = [clickedCell];
    this.attackVisitMarks[clickedCell] = this.attackVisitToken;
    for (let head = 0; head < queue.length; head += 1) {
      const cell = queue[head];
      const adjacent = neighbors(cell, this.world);
      if (adjacent.some((next) => this.owner[next] === attackerId)) return cell;
      for (const next of adjacent) {
        if (this.attackVisitMarks[next] === this.attackVisitToken) continue;
        if (!isPlayableLand(next, this.world) || this.owner[next] !== targetOwner) continue;
        this.attackVisitMarks[next] = this.attackVisitToken;
        queue.push(next);
      }
    }
    return -1;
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
      this.updateEraUpgrades();
      this.updateMissiles();
      this.updateNavalExpeditions();
      this.updateTradeShips();
      this.updateWarships();
      this.updateAttacks();
      const encirclementActivationDue = [...this.encirclements.values()]
        .some((status) => status.state === "candidate" && status.activationTick <= this.tick);
      if ((this.encirclementDirty && this.tick % TICKS_PER_SECOND === 0) || encirclementActivationDue) this.recalculateEncirclements();
      if (this.tick % TICKS_PER_SECOND === 0) {
        this.updateEconomy();
        this.updateAI();
        this.checkVictory();
      }
      if (this.tick % (5 * TICKS_PER_SECOND) === 0) this.compactEntityHistory();
      if (this.tick >= this.autosaveTick) {
        this.autosaveTick = this.tick + 60 * TICKS_PER_SECOND;
        this.scheduleAutosave();
      }
    }
  }

  private scheduleAutosave(): void {
    if (this.autosavePending || typeof localStorage === "undefined") return;
    this.autosavePending = true;
    const perform = (): void => {
      this.autosavePending = false;
      if (this.mode === "playing") this.save();
    };
    const idleCallback = (globalThis as typeof globalThis & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (idleCallback) idleCallback(perform, { timeout: 2_000 });
    else setTimeout(perform, 0);
  }

  private compactEntityHistory(): void {
    const retentionTicks = 30 * TICKS_PER_SECOND;
    const removeWhere = <T>(items: T[], remove: (item: T) => boolean): void => {
      let write = 0;
      for (let read = 0; read < items.length; read += 1) {
        const item = items[read];
        if (!remove(item)) items[write++] = item;
      }
      items.length = write;
    };
    removeWhere(this.attacks, (front) => !front.active && this.tick - front.startedTick > retentionTicks);
    removeWhere(this.navalExpeditions, (fleet) => fleet.resolved && this.tick - Math.max(fleet.arrivalTick, fleet.retreatArrivalTick) > retentionTicks);
    removeWhere(this.tradeShips, (ship) => !ship.active && this.tick - ship.arrivalTick > retentionTicks);
    removeWhere(this.missiles, (missile) => missile.resolved && this.tick - missile.impactTick > retentionTicks);
  }

  private finalizeSpawns(): void {
    if (this.mode !== "spawn") return;
    const occupied: number[] = [];
    const human = this.nation(this.playerId)!;
    const playerCell = this.isValidSpawn(this.reservedCell, occupied) ? this.reservedCell : this.findAutoSpawn(occupied);
    this.claimSpawn(human, playerCell, 4);
    occupied.push(playerCell);
    for (let i = 0; i < this.config.aiCount; i += 1) {
      const ai = this.createNation("ai", NATION_NAMES[i % NATION_NAMES.length], colorFor(i + 1), this.config.difficulty, i + 1);
      const cell = this.findAutoSpawn(occupied);
      this.claimSpawn(ai, cell, 4);
      occupied.push(cell);
    }
    for (let i = 0; i < this.config.tribeCount; i += 1) {
      const tribe = this.createNation("tribe", `${TRIBE_NAMES[i % TRIBE_NAMES.length]} ${Math.floor(i / TRIBE_NAMES.length) + 1}`, "#7b7568", "beginner", i);
      const cell = this.findAutoSpawn(occupied, 2);
      this.claimSpawn(tribe, cell, 2);
      occupied.push(cell);
    }
    this.initializeDefaultTrade();
    this.mode = "playing";
    this.recalculateAllNations();
    this.selectedNation = this.owner[this.selectedCell];
    this.markEncirclementDirty();
    this.addEvent("good", `The world has begun with ${this.config.aiCount + 1} nations and ${this.config.tribeCount} tribes.`);
    if (this.config.tutorial) this.addEvent("info", "Tutorial: left-click to inspect, then right-click nearby land to attack.");
  }

  private isValidSpawn(cell: number, occupied: number[], minGridDistance = 8): boolean {
    if (!isPlayableLand(cell, this.world) || this.world.terrain[cell] === TerrainKind.Snow) return false;
    return occupied.every((other) => wrappedDistanceSquared(cell, other, this.world) >= minGridDistance * minGridDistance);
  }

  private findAutoSpawn(occupied: number[], minGridDistance = 8): number {
    for (let attempt = 0; attempt < 3000; attempt += 1) {
      const cell = this.world.landCells[this.random.int(this.world.landCells.length)];
      if (this.isValidSpawn(cell, occupied, minGridDistance)) return cell;
    }
    return this.world.landCells.find((cell) => this.isValidSpawn(cell, occupied, 1)) ?? this.world.landCells[0];
  }

  private claimSpawn(nation: Nation, cell: number, radius: number): void {
    nation.capital = cell;
    const queue: number[] = [cell];
    const seen = new Set<number>();
    while (queue.length) {
      const current = queue.shift()!;
      if (seen.has(current) || !isPlayableLand(current, this.world) || this.owner[current] !== 0) continue;
      if (wrappedDistanceSquared(current, cell, this.world) > radius * radius) continue;
      seen.add(current);
      this.setOwner(current, nation.id);
      for (const next of neighbors(current, this.world)) queue.push(next);
    }
    this.buildings.push({
      id: this.nextBuildingId++, type: "capital", owner: nation.id, cell, state: "completed",
      progress: 1, buildTicks: 1, integrity: 100, level: 1, wonder: false, cooldownUntil: 0,
      capitalPopulationGrantedOwner: nation.id,
    });
  }

  private nation(id: number): Nation | undefined {
    const nation = id > 0 ? this.nations[id - 1] : undefined;
    if (nation && !nation.stats) nation.stats = { ...emptyNationStats(), peakLand: nation.land };
    return nation;
  }

  private updateEconomy(): void {
    for (const nation of this.nations) {
      if (!nation.alive) continue;
      if (!nation.stats) nation.stats = { ...emptyNationStats(), peakLand: nation.land };
      nation.population = Math.max(MIN_NATION_POPULATION, nation.population);
      // Capacity scales sublinearly with territory, so compact nations remain viable
      // while very large nations cannot turn every new cell into linear manpower.
      nation.maxPopulation = this.populationBreakdown(nation.id).total;
      const growth = this.populationGrowthPerSecond(nation.id);
      if (nation.population < nation.maxPopulation) nation.population = Math.min(nation.maxPopulation, nation.population + growth);
      const treasury = this.treasuryBreakdown(nation.id);
      nation.money += treasury.totalPerSecond;
      nation.stats.moneyEarned += treasury.totalPerSecond;
      if (nation.kind !== "tribe") {
        const researchGain = this.researchBreakdown(nation.id).totalPerSecond;
        nation.research += researchGain;
        nation.totalResearch += researchGain;
        nation.stats.researchGenerated += researchGain;
      }
      nation.generalLevel = Math.min(10, 1 + Math.floor(nation.generalXp / 120));
    }
  }

  populationGrowthPerSecond(ownerId: number): number {
    const nation = this.nation(ownerId);
    if (!nation?.alive || nation.population >= nation.maxPopulation) return 0;
    const populationRatio = Math.min(1, nation.population / Math.max(1, nation.maxPopulation));
    return (18 + Math.pow(Math.max(1, nation.population), 0.72) * 0.13)
      * Math.pow(Math.max(0, 1 - populationRatio), 0.7)
      * 2.35
      * (this.hasCompletedWonder("gardens", nation.id) ? 1.15 : 1)
      * (this.hasTech(nation, "Public Health") ? 1.25 : 1);
  }

  private initializeDefaultTrade(): void {
    const fullNations = this.nations.filter((nation) => nation.kind === "human" || nation.kind === "ai");
    for (const nation of fullNations) {
      nation.tradePartners = fullNations.filter((other) => other.id !== nation.id).map((other) => other.id);
    }
  }

  private buildingCounts(owner: number): Record<BuildingType, number> {
    const result = Object.fromEntries(Object.keys(BUILDINGS).map((key) => [key, 0])) as Record<BuildingType, number>;
    for (const building of this.buildings) if (building.owner === owner && building.state === "completed") result[building.type] += 1;
    return result;
  }

  private buildingLevels(owner: number): Record<BuildingType, number> {
    const result = Object.fromEntries(Object.keys(BUILDINGS).map((key) => [key, 0])) as Record<BuildingType, number>;
    for (const building of this.buildings) {
      if (building.owner === owner && building.state === "completed") result[building.type] += Math.max(1, building.level);
    }
    return result;
  }

  populationBreakdown(ownerId: number): { capitals: number; land: number; cities: number; total: number } {
    const nation = this.nation(ownerId);
    if (!nation) return { capitals: 0, land: 0, cities: 0, total: 0 };
    const multiplier = this.hasCompletedWonder("gardens", ownerId) ? 1.15 : 1;
    const levels = this.buildingLevels(ownerId);
    const capitalLevels = this.buildings.filter((building) => building.owner === ownerId && building.type === "capital" && building.state === "completed" && building.integrity > 0).length;
    const capitals = capitalLevels * CAPITAL_POPULATION * multiplier;
    const land = Math.pow(Math.max(1, nation.land), 0.68) * 600 * multiplier;
    const cities = levels.city * 4500 * multiplier;
    return { capitals, land, cities, total: Math.max(MIN_NATION_POPULATION, capitals + land + cities) };
  }

  researchBreakdown(ownerId: number): { population: number; universities: number; eraAndWonderMultiplier: number; totalPerSecond: number } {
    const nation = this.nation(ownerId);
    if (!nation || nation.kind === "tribe") return { population: 0, universities: 0, eraAndWonderMultiplier: 1, totalPerSecond: 0 };
    const levels = this.buildingLevels(ownerId);
    const eraAndWonderMultiplier = [1, 1.45, 1.7, 2.05, 2.5][ERA_ORDER.indexOf(nation.era)] * (this.hasCompletedWonder("archive", ownerId) ? 1.2 : 1);
    const population = (1.05 + nation.population * 0.000075) * eraAndWonderMultiplier;
    const universities = levels.university * 2.15 * eraAndWonderMultiplier;
    return { population, universities, eraAndWonderMultiplier, totalPerSecond: population + universities };
  }

  treasuryBreakdown(ownerId: number): {
    populationTaxes: number;
    landAndMarkets: number;
    trading: number;
    piracyEstimate: number;
    totalPerSecond: number;
  } {
    const nation = this.nation(ownerId);
    if (!nation) return { populationTaxes: 0, landAndMarkets: 0, trading: 0, piracyEstimate: 0, totalPerSecond: 0 };
    const levels = this.buildingLevels(ownerId);
    const eraIndex = ERA_ORDER.indexOf(nation.era);
    const scale = [1, 1.08, 1.18, 1.3, 1.45][eraIndex] * (this.hasCompletedWonder("exchange", ownerId) ? 1.2 : 1);
    const populationBase = nation.population * 0.00072 * 0.01;
    const landAndMarketBase = (15 + nation.land * 0.22 + levels.market * 7) * 0.01;
    const portBase = levels.port * 1.5;
    const tradeBonus = 1 + nation.tradePartners.length * 0.06;
    const totalPerSecond = (populationBase + landAndMarketBase + portBase) * tradeBonus * scale;
    const populationTaxes = populationBase * scale;
    const landAndMarkets = landAndMarketBase * scale;
    const trading = Math.max(0, totalPerSecond - populationTaxes - landAndMarkets);
    const activeWarships = this.warships.filter((ship) => ship.owner === ownerId && ship.active).length;
    const hostileCargo = this.tradeShips
      .filter((ship) => ship.active && !this.isFriendly(ownerId, ship.owner))
      .reduce((total, ship) => total + ship.cargo, 0);
    const piracyEstimate = activeWarships
      ? Math.max(activeWarships * (2 + eraIndex * 0.6), Math.min(hostileCargo / 25, activeWarships * 35))
      : 0;
    return { populationTaxes, landAndMarkets, trading, piracyEstimate, totalPerSecond };
  }

  private hasCompletedWonder(type: BuildingType, owner?: number): boolean {
    return this.buildings.some((building) => building.type === type && building.wonder && building.state === "completed" && (owner === undefined || building.owner === owner));
  }

  private createAttack(attackerId: number, targetCell: number, commitment: number, reservedTroops?: number, silent = false): boolean {
    const attacker = this.nation(attackerId);
    const defenderId = this.owner[targetCell];
    if (!attacker || !attacker.alive) return this.fail("Your nation cannot issue orders right now.");
    if (defenderId === attackerId) return this.fail("That territory already belongs to your nation.");
    if (this.areAllied(attackerId, defenderId)) return this.fail("Break the alliance before attacking this nation.");
    if (!isPlayableLand(targetCell, this.world)) return this.fail("Water cannot be claimed. Use a fleet to cross or travel along a river.");
    const frontCell = this.resolveLandFrontTarget(attackerId, targetCell);
    if (frontCell < 0) return this.fail("No connected land route reaches that territory. Target a coast with Fleet instead.");
    const fraction = Math.max(0.01, Math.min(0.99, commitment));
    const troops = reservedTroops ?? Math.min(
      Math.max(0, Math.floor(attacker.population - MIN_NATION_POPULATION)),
      Math.max(1, Math.floor(attacker.population * fraction)),
    );
    if (reservedTroops === undefined) {
      if (troops < 1) return this.fail(`Leave at least ${MIN_NATION_POPULATION} people at home.`);
      attacker.population = Math.max(MIN_NATION_POPULATION, attacker.population - troops);
    }
    // Seed a short section of the real border rather than a single brittle
    // tip. An opposing capture must not silently cancel an otherwise valid
    // front that still has neighboring land contact.
    const frontierCells: number[] = [];
    const nearby = [{ cell: frontCell, distance: 0 }];
    const visited = new Set([frontCell]);
    for (let head = 0; head < nearby.length; head++) {
      const { cell, distance } = nearby[head];
      const adjacent = neighbors(cell, this.world);
      if (adjacent.some((next) => this.owner[next] === attackerId)) frontierCells.push(cell);
      if (distance >= 3) continue;
      for (const next of adjacent) {
        if (visited.has(next) || this.owner[next] !== defenderId || !isPlayableLand(next, this.world)) continue;
        visited.add(next);
        nearby.push({ cell: next, distance: distance + 1 });
      }
    }
    this.attacks.push({
      id: this.nextAttackId++, attacker: attackerId, defender: defenderId, targetCell, frontCell,
      commitment: fraction, initialTroops: troops, troops, startedTick: this.tick, active: true,
      lastCaptureTick: this.tick,
      frontierCells, frontierHead: 0,
      retreating: false, capturedCells: 0, defendingTroops: 0, countered: false,
    });
    if (!silent && attackerId === this.playerId) this.addEvent("warn", defenderId ? `Attack front opened against ${this.nation(defenderId)?.name}.` : "Expansion front opened into neutral land.");
    else if (defenderId === this.playerId) {
      this.addEvent("danger", `${attacker.name} attacked with ${Math.round(troops).toLocaleString()} population.`, "combat");
    }
    return true;
  }

  private createAllAngleAttack(attackerId: number, clickedCell: number, commitment: number): boolean {
    const attacker = this.nation(attackerId);
    const defenderId = this.owner[clickedCell];
    if (!attacker?.alive) return this.fail("Your nation cannot issue orders right now.");
    if (defenderId === attackerId) return this.fail("That territory already belongs to your nation.");
    if (this.areAllied(attackerId, defenderId)) return this.fail("Break the alliance before opening attack fronts.");
    if (!isPlayableLand(clickedCell, this.world)) return this.fail("All-front campaigns require connected land.");
    const borderCells = this.connectedCampaignBorderCells(attackerId, clickedCell);
    if (!borderCells.length) return this.fail("Your nation does not share a connected land border with that target.");

    borderCells.sort((a, b) => wrappedDistanceSquared(a, clickedCell, this.world) - wrappedDistanceSquared(b, clickedCell, this.world));
    const selected: number[] = [];
    const minimumSpacingSquared = 4 * 4;
    for (const cell of borderCells) {
      if (selected.every((other) => wrappedDistanceSquared(cell, other, this.world) >= minimumSpacingSquared)) selected.push(cell);
      if (selected.length >= 24) break;
    }
    if (!selected.length) selected.push(borderCells[0]);

    const fraction = Math.max(0.01, Math.min(0.99, commitment));
    const totalTroops = Math.min(
      Math.max(0, Math.floor(attacker.population - MIN_NATION_POPULATION)),
      Math.max(1, Math.floor(attacker.population * fraction)),
    );
    if (totalTroops < 1) return this.fail(`Leave at least ${MIN_NATION_POPULATION} people at home.`);
    if (selected.length > totalTroops) selected.length = totalTroops;
    attacker.population = Math.max(MIN_NATION_POPULATION, attacker.population - totalTroops);
    const baseTroops = Math.floor(totalTroops / selected.length);
    let remainder = totalTroops % selected.length;
    let opened = 0;
    for (const cell of selected) {
      const troops = baseTroops + (remainder-- > 0 ? 1 : 0);
      if (this.createAttack(attackerId, cell, fraction, troops, true)) {
        const front = this.attacks[this.attacks.length - 1];
        front.sweep = true;
        front.targetCell = clickedCell;
        opened += 1;
      }
      else attacker.population += troops;
    }
    if (!opened) return this.fail("No connected fronts could be opened.");
    this.addEvent("warn", `${attacker.name} opened ${opened} continuous fronts against ${this.nation(defenderId)?.name ?? "open land"}.`);
    return true;
  }

  private connectedCampaignBorderCells(attackerId: number, clickedCell: number): number[] {
    const targetOwner = this.owner[clickedCell];
    this.attackVisitToken = (this.attackVisitToken + 1) >>> 0;
    if (this.attackVisitToken === 0) {
      this.attackVisitMarks.fill(0);
      this.attackVisitToken = 1;
    }
    const queue = [clickedCell];
    const border: number[] = [];
    this.attackVisitMarks[clickedCell] = this.attackVisitToken;
    for (let head = 0; head < queue.length; head += 1) {
      const cell = queue[head];
      const adjacent = neighbors(cell, this.world);
      if (adjacent.some((next) => this.owner[next] === attackerId)) border.push(cell);
      for (const next of adjacent) {
        if (this.attackVisitMarks[next] === this.attackVisitToken) continue;
        if (!isPlayableLand(next, this.world) || this.owner[next] !== targetOwner) continue;
        this.attackVisitMarks[next] = this.attackVisitToken;
        queue.push(next);
      }
    }
    return border;
  }

  private finishAttack(attack: AttackFront, returnRate = 1): void {
    if (!attack.active) return;
    attack.active = false;
    this.attackFrontierSets.delete(attack.id);
    attack.frontierCells = [];
    attack.frontierHead = 0;
    const attacker = this.nation(attack.attacker);
    if (attacker?.alive && attack.troops > 0) attacker.population += attack.troops * returnRate;
    attack.troops = 0;
    attack.defendingTroops = 0;
  }

  private defendAttack(ownerId: number, attackId: number, commitment: number): boolean {
    const attack = this.attacks.find((front) => front.id === attackId && front.defender === ownerId && front.active);
    const defender = this.nation(ownerId);
    if (!attack || !defender?.alive) return this.fail("That incoming attack is no longer active.");
    const fraction = Math.max(0.01, Math.min(0.99, commitment));
    const troops = Math.max(1, Math.floor(defender.population * fraction));
    attack.defendingTroops = Math.min(
      Math.floor(defender.population),
      Math.max(attack.defendingTroops ?? 0, troops),
    );
    attack.countered = true;
    this.addEvent("warn", `${defender.name} assigned ${troops.toLocaleString()} defensive strength to counter front ${attack.id}.`);
    return true;
  }

  private retreatAttack(ownerId: number, attackId: number): boolean {
    const attack = this.attacks.find((front) => front.id === attackId && front.attacker === ownerId && front.active);
    if (!attack) return this.fail("That attack front is no longer active.");
    attack.retreating = true;
    const survivors = Math.floor(attack.troops * 0.75);
    this.finishAttack(attack, 0.75);
    this.addEvent("info", `${this.nation(ownerId)?.name} retreated ${survivors.toLocaleString()} survivors from front ${attack.id}.`);
    return true;
  }

  private stopAllAttacks(ownerId: number): boolean {
    const active = this.attacks.filter((attack) => attack.attacker === ownerId && attack.active);
    if (!active.length) return this.fail("There are no active attack fronts to stop.");
    for (const attack of active) {
      attack.retreating = true;
      this.finishAttack(attack, 0.75);
    }
    this.addEvent("info", `All ${active.length} active fronts retreated; surviving forces returned with a 25% withdrawal loss.`);
    return true;
  }

  private isCoastalLand(cell: number): boolean {
    return isPlayableLand(cell, this.world)
      && neighbors(cell, this.world).some((next) => this.world.terrain[next] === TerrainKind.Ocean);
  }

  private isRiverbank(cell: number): boolean {
    return isPlayableLand(cell, this.world) && adjacentRiverIds(cell, this.world).length > 0;
  }

  private isNavigableWater(cell: number): boolean {
    return cell >= 0 && cell < this.owner.length
      && (this.world.terrain[cell] === TerrainKind.Ocean || (this.world.riverMask?.[cell] ?? 0) > 0);
  }

  private nearestNavigableWater(cell: number): number {
    if (this.isNavigableWater(cell)) return cell;
    const adjacent = neighbors(cell, this.world).filter((next) => this.isNavigableWater(next));
    if (!adjacent.length) return -1;
    adjacent.sort((a, b) => haversineKm(a, cell, this.world) - haversineKm(b, cell, this.world) || a - b);
    return adjacent[0];
  }

  private navigableWaterBerths(cell: number, towardCell?: number): number[] {
    if (this.isNavigableWater(cell)) return [cell];
    const adjacent = neighbors(cell, this.world).filter((next) => this.isNavigableWater(next));
    adjacent.sort((a, b) => {
      if (towardCell !== undefined) {
        const towardDifference = haversineKm(a, towardCell, this.world) - haversineKm(b, towardCell, this.world);
        if (Math.abs(towardDifference) > 0.001) return towardDifference;
      }
      return haversineKm(a, cell, this.world) - haversineKm(b, cell, this.world) || a - b;
    });
    return adjacent;
  }

  private coastToCoastWaterRoute(sourceCell: number, targetCell: number): { route: number[]; distance: number } | undefined {
    const sourceBerths = this.navigableWaterBerths(sourceCell, targetCell);
    const targetBerths = this.navigableWaterBerths(targetCell, sourceCell);
    const berthPairs = sourceBerths.flatMap((sourceWater) => targetBerths.map((targetWater) => ({
      sourceWater,
      targetWater,
      directDistance: haversineKm(sourceWater, targetWater, this.world),
    })));
    berthPairs.sort((a, b) => a.directDistance - b.directDistance || a.sourceWater - b.sourceWater || a.targetWater - b.targetWater);
    let best: { route: number[]; distance: number } | undefined;
    for (const pair of berthPairs) {
      const water = this.waterRoute(pair.sourceWater, pair.targetWater);
      if (!water) continue;
      const route = [sourceCell, ...water, targetCell];
      const distance = this.routeDistance(route);
      if (!best || distance < best.distance) best = { route, distance };
      // The best direct berth pair is normally the shortest route. Keep a
      // small fallback window for enclosed bays without multiplying global
      // pathfinding work across every coast candidate.
      if (best && pair.directDistance > best.distance) break;
    }
    return best;
  }

  private waterOnlyRouteToCell(sourceCell: number, targetCell: number): { targetWater: number; route: number[]; distance: number } | undefined {
    if (!this.isNavigableWater(sourceCell)) return undefined;
    let best: { targetWater: number; route: number[]; distance: number } | undefined;
    for (const targetWater of this.navigableWaterBerths(targetCell, sourceCell)) {
      const route = this.waterRoute(sourceCell, targetWater);
      if (!route) continue;
      const distance = this.routeDistance(route);
      if (!best || distance < best.distance) best = { targetWater, route, distance };
    }
    return best;
  }

  private waterRoute(sourceCell: number, targetCell: number): number[] | undefined {
    if (!this.isNavigableWater(sourceCell) || !this.isNavigableWater(targetCell)) return undefined;
    if (sourceCell === targetCell) return [sourceCell];
    const cacheKey = `${sourceCell}:${targetCell}`;
    const cached = this.waterRouteCache.get(cacheKey);
    if (cached) return cached.slice();
    const queue = new CellMinHeap();
    const costs = new Map<number, number>([[sourceCell, 0]]);
    const cameFrom = new Map<number, number>();
    queue.push(sourceCell, haversineKm(sourceCell, targetCell, this.world) / 45);
    let visited = 0;
    while (queue.size && visited < 220_000) {
      const current = queue.pop()!.cell;
      visited += 1;
      if (current === targetCell) {
        const route = [current];
        while (cameFrom.has(route[route.length - 1])) route.push(cameFrom.get(route[route.length - 1])!);
        route.reverse();
        this.waterRouteCache.set(cacheKey, route);
        this.waterRouteCache.set(`${targetCell}:${sourceCell}`, route.slice().reverse());
        if (this.waterRouteCache.size > 160) this.waterRouteCache.delete(this.waterRouteCache.keys().next().value as string);
        return route.slice();
      }
      const currentCost = costs.get(current);
      if (currentCost === undefined) continue;
      for (const next of neighbors(current, this.world)) {
        if (!this.isNavigableWater(next)) continue;
        const nextCost = currentCost + 1;
        if (nextCost >= (costs.get(next) ?? Number.POSITIVE_INFINITY)) continue;
        costs.set(next, nextCost);
        cameFrom.set(next, current);
        queue.push(next, nextCost + haversineKm(next, targetCell, this.world) / 45);
      }
    }
    return undefined;
  }

  private routeDistance(route: number[]): number {
    let distance = 0;
    for (let index = 1; index < route.length; index += 1) distance += haversineKm(route[index - 1], route[index], this.world);
    return distance;
  }

  private routeCellAtProgress(route: number[] | undefined, progress: number, fallback: number): number {
    if (!route?.length) return fallback;
    return route[Math.min(route.length - 1, Math.max(0, Math.round(progress * (route.length - 1))))];
  }

  private hydrateLegacyShipRoutes(): void {
    for (const fleet of this.navalExpeditions) {
      if (fleet.routeCells?.length || fleet.routeKind === "river") continue;
      const sourceWater = this.nearestNavigableWater(fleet.sourceCell);
      const targetWater = this.nearestNavigableWater(fleet.targetCell);
      const route = sourceWater >= 0 && targetWater >= 0 ? this.waterRoute(sourceWater, targetWater) : undefined;
      if (route) fleet.routeCells = [fleet.sourceCell, ...route, fleet.targetCell];
    }
    for (const ship of this.tradeShips) {
      if (ship.routeCells?.length) continue;
      const sourceWater = this.nearestNavigableWater(ship.sourceCell);
      const targetWater = this.nearestNavigableWater(ship.targetCell);
      const route = sourceWater >= 0 && targetWater >= 0 ? this.waterRoute(sourceWater, targetWater) : undefined;
      if (route) ship.routeCells = [ship.sourceCell, ...route, ship.targetCell];
    }
    for (const warship of this.warships) {
      if (this.isNavigableWater(warship.cell)) continue;
      const berth = this.nearestNavigableWater(warship.cell);
      if (berth >= 0) warship.cell = berth;
      else warship.active = false;
    }
  }

  private riverFleetRoute(ownerId: number, targetCell: number): { sourceCell: number; routeCells: number[]; riverName: string; distance: number } | undefined {
    const targetRiverIds = adjacentRiverIds(targetCell, this.world);
    if (!targetRiverIds.length || !this.world.rivers?.length) return undefined;
    let best: { sourceCell: number; routeCells: number[]; riverName: string; distance: number } | undefined;
    const ownedRiverbankMap = new Map<number, Set<number>>();
    for (const river of this.world.rivers) {
      for (const channelCell of river.cells) for (const bankCell of neighbors(channelCell, this.world)) {
        if (bankCell === targetCell || this.owner[bankCell] !== ownerId || !isPlayableLand(bankCell, this.world)) continue;
        const ids = ownedRiverbankMap.get(bankCell) ?? new Set<number>();
        ids.add(river.id);
        ownedRiverbankMap.set(bankCell, ids);
      }
    }
    const ownedRiverbanks = [...ownedRiverbankMap].map(([cell, riverIds]) => ({ cell, riverIds: [...riverIds] }));
    for (const targetRiverId of targetRiverIds) {
      const targetRiver = this.world.rivers.find((candidate) => candidate.id === targetRiverId);
      if (!targetRiver?.cells.length) continue;
      const targetIndexByCell = new Map(targetRiver.cells.map((cell, index) => [cell, index]));
      const targetIndices = neighbors(targetCell, this.world)
        .filter((cell) => targetIndexByCell.has(cell))
        .map((cell) => targetIndexByCell.get(cell))
        .filter((index): index is number => index !== undefined);
      if (!targetIndices.length) continue;
      for (const source of ownedRiverbanks) {
        for (const sourceRiverId of source.riverIds) {
          const sourceRiver = this.world.rivers.find((candidate) => candidate.id === sourceRiverId);
          if (!sourceRiver?.cells.length) continue;
          const sourceIndexByCell = new Map(sourceRiver.cells.map((cell, index) => [cell, index]));
          const sourceIndices = neighbors(source.cell, this.world)
            .filter((cell) => sourceIndexByCell.has(cell))
            .map((cell) => sourceIndexByCell.get(cell))
            .filter((index): index is number => index !== undefined);
          for (const sourceIndex of sourceIndices) for (const targetIndex of targetIndices) {
            let channel: number[];
            let riverName: string;
            if (sourceRiver.id === targetRiver.id) {
              const start = Math.min(sourceIndex, targetIndex);
              const end = Math.max(sourceIndex, targetIndex);
              channel = sourceIndex <= targetIndex
                ? sourceRiver.cells.slice(start, end + 1)
                : sourceRiver.cells.slice(start, end + 1).reverse();
              riverName = sourceRiver.name;
            } else {
              const sourceToMouth = sourceRiver.cells.slice(sourceIndex);
              const mouthToTarget = targetRiver.cells.slice(targetIndex).reverse();
              channel = [...sourceToMouth, ...mouthToTarget];
              riverName = `${sourceRiver.name}–${targetRiver.name} waterway`;
            }
            const routeCells = [source.cell, ...channel, targetCell];
            let distance = 0;
            for (let index = 1; index < routeCells.length; index += 1) {
              distance += haversineKm(routeCells[index - 1], routeCells[index], this.world);
            }
            if (!best || distance < best.distance) best = { sourceCell: source.cell, routeCells, riverName, distance };
          }
        }
      }
    }
    return best;
  }

  canLaunchRiverFleet(ownerId: number, targetCell: number): boolean {
    const targetOwner = targetCell >= 0 && targetCell < this.owner.length ? this.owner[targetCell] : 0;
    return ownerId > 0
      && this.owner[targetCell] !== ownerId
      && !this.areAllied(ownerId, targetOwner)
      && isPlayableLand(targetCell, this.world)
      && Boolean(this.riverFleetRoute(ownerId, targetCell));
  }

  private createNavalExpedition(ownerId: number, targetCell: number, commitment: number): boolean {
    const nation = this.nation(ownerId);
    if (!nation?.alive) return this.fail("Your nation cannot launch a fleet right now.");
    if (!isPlayableLand(targetCell, this.world)) return this.fail("Fleets target land on the far bank, not the water channel itself.");
    if (this.owner[targetCell] === ownerId) return this.fail("That coast already belongs to your nation.");
    if (this.areAllied(ownerId, this.owner[targetCell])) return this.fail("Break the alliance before sending a fleet against this nation.");
    const riverRoute = this.riverFleetRoute(ownerId, targetCell);
    const coastalTarget = this.isCoastalLand(targetCell);
    if (!coastalTarget && !riverRoute) {
      if (ownerId === this.playerId) this.addEvent("warn", "Fleets require a coast or a major river connected to your territory.");
      return this.fail("Reach the same major riverbank or target coastal land.");
    }
    const portCells = this.buildings
      .filter((building) => building.owner === ownerId && building.type === "port" && building.state === "completed" && building.integrity > 0)
      .map((building) => building.cell);
    let sourceCell: number;
    let distance: number;
    let routeKind: "ocean" | "river";
    let routeCells: number[] | undefined;
    let riverName: string | undefined;
    if (riverRoute) {
      sourceCell = riverRoute.sourceCell;
      distance = riverRoute.distance;
      routeKind = "river";
      routeCells = riverRoute.routeCells;
      riverName = riverRoute.riverName;
    } else {
      const coastalCells = this.world.landCells.filter((cell) => this.owner[cell] === ownerId && this.isCoastalLand(cell));
      const sources = coastalCells;
      if (!sources.length) {
        if (ownerId === this.playerId) this.addEvent("warn", "Reach a coastline or complete a coastal Port before launching an ocean fleet.");
        return this.fail("Reach a coastline or complete a coastal Port before launching an ocean fleet.");
      }
      if (!this.navigableWaterBerths(targetCell).length) return this.fail("No navigable water reaches that coast.");
      sources.sort((a, b) => haversineKm(a, targetCell, this.world) - haversineKm(b, targetCell, this.world));
      let bestOceanRoute: { source: number; route: number[]; distance: number } | undefined;
      for (const source of sources.slice(0, 8)) {
        const waterRoute = this.coastToCoastWaterRoute(source, targetCell);
        if (!waterRoute) continue;
        bestOceanRoute = { source, ...waterRoute };
        break;
      }
      if (!bestOceanRoute) return this.fail("No continuous ocean route connects your coast to that landing.");
      sourceCell = bestOceanRoute.source;
      routeCells = bestOceanRoute.route;
      distance = bestOceanRoute.distance;
      routeKind = "ocean";
    }
    const rangeByEra = [5000, 8500, 13000, 21000, 21000][ERA_ORDER.indexOf(nation.era)];
    if (routeKind !== "river" && distance > rangeByEra) {
      if (ownerId === this.playerId) this.addEvent("warn", `That route is beyond the ${Math.round(rangeByEra).toLocaleString()} km fleet range.`);
      return this.fail(`That route is beyond the ${Math.round(rangeByEra).toLocaleString()} km fleet range.`);
    }
    const fraction = Math.max(0.01, Math.min(0.99, commitment));
    const committedPopulation = Math.min(
      Math.max(0, Math.floor(nation.population - MIN_NATION_POPULATION)),
      Math.max(1, Math.floor(nation.population * fraction)),
    );
    if (committedPopulation < 1) return this.fail(`Leave at least ${MIN_NATION_POPULATION} people at home.`);
    nation.population = Math.max(MIN_NATION_POPULATION, nation.population - committedPopulation);
    const portSpeed = portCells.includes(sourceCell) ? 0.72 : 1;
    const travelSeconds = (routeKind === "river"
      ? Math.max(4, Math.min(26, distance / 260))
      : Math.max(8, Math.min(32, distance / 430))) * portSpeed;
    this.navalExpeditions.push({
      id: this.nextNavalId++, owner: ownerId, sourceCell, targetCell, commitment: fraction,
      committedPopulation, launchTick: this.tick, arrivalTick: this.tick + Math.round(travelSeconds * TICKS_PER_SECOND),
      active: true, resolved: false, retreating: false, retreatStartTick: 0, retreatArrivalTick: 0, retreatStartProgress: 0,
      routeKind, routeCells, riverName,
    });
    this.addEvent(
      ownerId === this.playerId ? "warn" : "info",
      routeKind === "river"
        ? `${nation.name} launched a river fleet on the ${riverName} carrying ${Math.round(committedPopulation).toLocaleString()} population.`
        : `${nation.name} launched an ocean fleet carrying ${Math.round(committedPopulation).toLocaleString()} population.`,
    );
    if (ownerId !== this.playerId && this.owner[targetCell] === this.playerId) {
      this.addEvent("danger", `${nation.name} sent a fleet carrying ${Math.round(committedPopulation).toLocaleString()} population toward your coast.`, "combat");
    }
    return true;
  }

  private retreatFleet(ownerId: number, expeditionId: number): boolean {
    const expedition = this.navalExpeditions.find((fleet) => fleet.id === expeditionId && fleet.owner === ownerId && fleet.active && !fleet.resolved);
    if (!expedition) return this.fail("That fleet can no longer return home.");
    if (expedition.retreating) return this.fail("That fleet is already returning home.");
    const duration = Math.max(1, expedition.arrivalTick - expedition.launchTick);
    expedition.retreatStartProgress = Math.max(0.02, Math.min(0.98, (this.tick - expedition.launchTick) / duration));
    expedition.retreating = true;
    expedition.retreatStartTick = this.tick;
    expedition.retreatArrivalTick = this.tick + Math.max(5, Math.round(duration * expedition.retreatStartProgress));
    this.addEvent("info", `${this.nation(ownerId)?.name}'s invasion fleet is returning home.`);
    return true;
  }

  private updateNavalExpeditions(): void {
    for (const expedition of this.navalExpeditions) {
      if (!expedition.active || expedition.resolved) continue;
      if (expedition.retreating) {
        if (this.tick < expedition.retreatArrivalTick) continue;
        expedition.active = false;
        expedition.resolved = true;
        const owner = this.nation(expedition.owner);
        if (owner?.alive) owner.population += expedition.committedPopulation * 0.85;
        this.addEvent("info", `${owner?.name ?? "A nation"} recovered its returning fleet.`);
        continue;
      }
      if (this.tick < expedition.arrivalTick) continue;
      expedition.active = false;
      expedition.resolved = true;
      const attacker = this.nation(expedition.owner);
      if (!attacker?.alive) continue;
      if (!isPlayableLand(expedition.targetCell, this.world)) {
        attacker.population += expedition.committedPopulation * 0.7;
        this.addEvent("warn", `${attacker.name}'s fleet aborted its landing.`);
        continue;
      }
      const defenderId = this.owner[expedition.targetCell];
      if (defenderId === attacker.id) {
        attacker.population += expedition.committedPopulation;
        continue;
      }
      if (this.areAllied(attacker.id, defenderId)) {
        attacker.population += expedition.committedPopulation;
        this.addEvent("good", `${attacker.name}'s fleet returned because the destination is now allied.`);
        continue;
      }
      const defender = this.nation(defenderId);
      const terrain = TERRAIN_INFO[this.world.terrain[expedition.targetCell] as TerrainKind];
      const attackTech = 1 + ERA_ORDER.indexOf(attacker.era) * 0.14 + (attacker.generalLevel - 1) * 0.025;
      const falloutMultiplier = this.falloutUntil[expedition.targetCell] > this.tick ? 20 : 1;
      const landingPower = expedition.committedPopulation * attackTech / (terrain.attackLoss * falloutMultiplier);
      const defenseTech = defender ? 1 + ERA_ORDER.indexOf(defender.era) * 0.12 + (defender.generalLevel - 1) * 0.025 : 0;
      const defensePower = defender
        ? (defender.population * 0.12 * defenseTech * this.cellDefenseMultiplier[expedition.targetCell]) / Math.max(1, Math.sqrt(defender.land))
        : 0;
      const success = defenderId === 0 || landingPower > defensePower * (0.84 + this.random.next() * 0.32);
      const attackerLosses = Math.min(expedition.committedPopulation * 0.95, Math.max(expedition.committedPopulation * 0.08 * terrain.attackLoss * falloutMultiplier, defensePower * 0.32));
      const survivors = Math.max(0, expedition.committedPopulation - attackerLosses);
      if (success) {
        this.captureCell(expedition.targetCell, attacker.id);
        const onward = neighbors(expedition.targetCell, this.world).find((cell) => isPlayableLand(cell, this.world) && this.owner[cell] !== attacker.id);
        if (onward !== undefined && survivors >= 1 && this.createAttack(attacker.id, onward, expedition.commitment, survivors)) {
          const front = this.attacks[this.attacks.length - 1];
          front.sweep = true;
          front.targetCell = onward;
        }
        else attacker.population += survivors;
        attacker.generalXp += defender ? 7 : 2;
        this.addEvent("good", `${attacker.name} established a naval beachhead.`);
      } else {
        attacker.population += survivors * 0.4;
        this.addEvent("danger", `${attacker.name}'s naval landing was repelled.`);
      }
    }
  }

  private updateAttacks(): void {
    if (!this.attacks.some((front) => front.active)) return;
    // Index defenses once, not a whole-building scan for every captured cell.
    const forts = new Map<number, Building[]>();
    const capitals = new Set<number>();
    const structuresAtCell = new Map<number, Building[]>();
    for (const building of this.buildings) {
      const structures = structuresAtCell.get(building.cell) ?? [];
      structures.push(building);
      structuresAtCell.set(building.cell, structures);
      if (building.state !== "completed" || building.integrity <= 0) continue;
      if (building.type === "capital") capitals.add(building.cell);
      if (building.type === "fortress") {
        const owned = forts.get(building.owner) ?? [];
        owned.push(building);
        forts.set(building.owner, owned);
      }
    }
    for (const attack of this.attacks) {
      if (!attack.active) continue;
      const attacker = this.nation(attack.attacker);
      const defender = this.nation(attack.defender);
      if (!attacker?.alive || (attack.defender > 0 && (!defender?.alive || this.areAllied(attacker.id, attack.defender)))) {
        this.finishAttack(attack);
        continue;
      }
      attack.frontierCells ??= [attack.frontCell];
      attack.frontierHead ??= 0;
      let pending = this.attackFrontierSets.get(attack.id);
      if (!pending) {
        pending = new Set(attack.frontierCells.slice(attack.frontierHead));
        this.attackFrontierSets.set(attack.id, pending);
      }
      const enqueue = (origin: number): void => {
        for (const cell of neighbors(origin, this.world)) {
          if (!pending.has(cell) && this.owner[cell] === attack.defender && isPlayableLand(cell, this.world)) {
            pending.add(cell);
            attack.frontierCells!.push(cell);
          }
        }
      };
      // Same 100 ms budget and [0, 4] width jitter as the reference rate.
      // The queue widens locally; it never rescans the globe or crosses water.
      const width = pending.size + this.random.int(5);
      let budget = 1;
      while (budget > 0 && attack.active && attack.troops >= 1) {
        const defendingTroops = attack.defendingTroops ?? 0;
        if (defendingTroops > 0) {
          const clash = Math.min(attack.troops, defendingTroops);
          attack.troops -= clash;
          attack.defendingTroops = defendingTroops - clash;
          if (attack.troops < 1) {
            this.finishAttack(attack);
            break;
          }
        }
        if (attack.frontierHead >= attack.frontierCells.length) {
          this.finishAttack(attack);
          break;
        }
        const target = attack.frontierCells[attack.frontierHead++];
        pending.delete(target);
        if (this.owner[target] === attacker.id) { enqueue(target); continue; }
        if (this.owner[target] !== attack.defender || !isPlayableLand(target, this.world)
          || !neighbors(target, this.world).some((cell) => this.owner[cell] === attacker.id)) continue;
        const terrain = TERRAIN_INFO[this.world.terrain[target] as TerrainKind];
        const falloutMultiplier = this.falloutUntil[target] > this.tick ? 20 : 1;
        const localFortress = defender ? forts.get(defender.id)?.find((building) =>
          building.owner === defender.id && building.state === "completed"
          && haversineKm(building.cell, target, this.world) < FORTRESS_DEFENSE_RANGE_KM) : undefined;
        attack.lastTickFraction = expansionTickFraction({
          terrain: this.world.terrain[target] as TerrainKind, force: attack.troops,
          frontWidth: width, attackerLand: attacker.land,
          defender: defender ? { population: defender.population, land: defender.land, fortress: Boolean(localFortress) } : null,
          falloutRatio: falloutMultiplier > 1 ? this.activeFalloutCells.size / Math.max(1, this.world.landCells.length) : undefined,
        });
        budget -= attack.lastTickFraction;
        let normalDefense = 0;
        if (defender) {
          const capital = capitals.has(target);
          const defenseTech = 1 + ERA_ORDER.indexOf(defender.era) * 0.12 + (defender.generalLevel - 1) * 0.025;
          const populationDefense = defender.population / Math.max(1, defender.land);
          const fortressBonus = localFortress ? 1.22 + Math.max(1, localFortress.level) * 0.045 : 1;
          normalDefense = populationDefense * defenseTech * fortressBonus * (capital ? 1.8 : 1) * this.cellDefenseMultiplier[target];
        }
        const sustainedAttrition = attack.troops
          * (attack.defender === 0 ? 0.007 : 0.0085)
          * terrain.attackLoss
          * falloutMultiplier;
        const defensiveTerrain = attack.countered ? 1 : terrain.attackLoss;
        const attackerLoss = Math.min(
          attack.troops,
          Math.max(
            attack.defender === 0 ? 3 * falloutMultiplier : 5,
            sustainedAttrition + normalDefense * 0.32 * defensiveTerrain * falloutMultiplier,
          ),
        );
        attack.troops = Math.max(0, attack.troops - attackerLoss);
        if (attack.troops >= 1) {
          this.captureCell(target, attacker.id, structuresAtCell.get(target) ?? NO_BUILDINGS);
          attack.frontCell = target;
          attack.lastCaptureTick = this.tick;
          attack.capturedCells += 1;
          if (attack.active) enqueue(target);
          attacker.generalXp += defender ? 1.4 : 0.25;
        }
      }
      if (attack.active && attack.frontierHead > 128) {
        attack.frontierCells = attack.frontierCells.slice(attack.frontierHead);
        attack.frontierHead = 0;
      }
      if (attack.troops < 1) {
        this.finishAttack(attack);
      }
    }
  }

  private captureCell(cell: number, newOwner: number, localStructures: readonly Building[] = this.buildings): void {
    if (!isPlayableLand(cell, this.world)) return;
    const oldOwner = this.owner[cell];
    if (oldOwner === newOwner) return;
    this.setOwner(cell, newOwner);
    this.markEncirclementDirty();
    for (const building of localStructures) {
      if (building.cell !== cell || building.owner === newOwner) continue;
      if (building.type === "mars") {
        building.integrity = 0;
        building.state = "damaged";
        building.progress = 0;
        const formerOwner = this.nation(building.owner);
        if (formerOwner) formerOwner.marsProgress = 0;
        this.addEvent("danger", `${formerOwner?.name ?? "A nation"}'s Mars Base project was destroyed when its territory was captured.`, "strategic", cell);
        continue;
      }
      building.owner = newOwner;
      building.integrity = 40;
      if (building.state === "constructing" || building.state === "upgrading") building.progress *= 0.5;
      building.state = "damaged";
      building.queuedUpgrades = 0;
      if (building.type === "capital") {
        building.capitalPopulationGrantedOwner = undefined;
        const captor = this.nation(newOwner);
        if (captor) captor.stats.capitalsCaptured += 1;
      }
    }
    if (oldOwner > 0) {
      const victim = this.nation(oldOwner)!;
      victim.land = Math.max(0, victim.land - 1);
      if (victim.land === 0 && victim.alive) this.eliminate(victim, this.nation(newOwner), "attack");
    }
    const newNation = this.nation(newOwner);
    if (newNation) {
      newNation.land += 1;
      newNation.stats.landCaptured += 1;
      newNation.stats.peakLand = Math.max(newNation.stats.peakLand, newNation.land);
    }
  }

  private eliminate(victim: Nation, captor?: Nation, cause: "attack" | "nuclear" = "attack"): void {
    victim.alive = false;
    victim.population = cause === "attack" ? 0 : Math.max(MIN_NATION_POPULATION, victim.population);
    for (const attack of this.attacks) {
      if (attack.attacker === victim.id) {
        attack.troops = 0;
        this.finishAttack(attack, 0);
      } else if (attack.defender === victim.id) this.finishAttack(attack);
    }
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
    if (type === "capital") return this.fail("Capitals are founded only at the starting location.");
    if (!isPlayableLand(cell, this.world)) return this.fail("Structures must be placed on dry playable land.");
    if (this.owner[cell] !== ownerId) return this.fail("Select land owned by your nation.");
    if (this.falloutUntil[cell] > this.tick) return this.fail("Construction is blocked by fallout.");
    if (this.buildings.some((building) => building.cell === cell && building.integrity > 0)) return this.fail("That territory already contains a structure.");
    const tooClose = this.buildings.some((building) =>
      building.integrity > 0
      && wrappedDistanceSquared(building.cell, cell, this.world) < MIN_BUILDING_SPACING_CELLS * MIN_BUILDING_SPACING_CELLS);
    if (tooClose) return this.fail("Leave at least one clear territory cell between buildings.");
    if (ERA_ORDER.indexOf(nation.era) < ERA_ORDER.indexOf(definition.era)) return this.fail(`${definition.name} unlocks in the ${definition.era} Era.`);
    if (definition.coastal && !this.isCoastalLand(cell) && !this.isRiverbank(cell)) return this.fail(`${definition.name} must be placed on coastal or riverbank land.`);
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
      queuedUpgrades: 0,
    };
    this.buildings.push(building);
    if (type === "mars") this.addEvent("danger", `${nation.name} began the Mars Base project. Capture or nuke the construction site before it completes.`, "strategic", cell);
    else this.addEvent(definition.wonder ? "warn" : "info", `${nation.name} began ${definition.wonder ? "the Wonder " : ""}${definition.name}.`);
    return true;
  }

  private repairBuilding(ownerId: number, buildingId: number): boolean {
    const building = this.buildings.find((item) => item.id === buildingId);
    const nation = this.nation(ownerId);
    if (!building || !nation || building.owner !== ownerId) return this.fail("Select one of your damaged buildings.");
    if (building.state !== "damaged") return this.fail("That building does not need repairs.");
    const cost = building.type === "capital" ? 900 : BUILDINGS[building.type].cost * 0.3;
    if (nation.money < cost) return this.fail(`Need ${Math.ceil(cost - nation.money).toLocaleString()} more ¤ to repair this building.`);
    nation.money -= cost;
    building.state = "repairing";
    building.progress = 0;
    building.buildTicks = building.type === "capital"
      ? 30 * TICKS_PER_SECOND
      : Math.max(TICKS_PER_SECOND, Math.round(BUILDINGS[building.type].buildSeconds * TICKS_PER_SECOND * 0.5));
    this.addEvent("info", `${nation.name} began repairing ${BUILDINGS[building.type].name} ${building.id}.`);
    if (building.type === "port") this.markEncirclementDirty();
    return true;
  }

  private upgradeBuilding(ownerId: number, buildingId: number): boolean {
    const building = this.buildings.find((item) => item.id === buildingId);
    const nation = this.nation(ownerId);
    if (!building || !nation || building.owner !== ownerId) return this.fail("Select one of your buildings.");
    if ((building.state !== "completed" && building.state !== "upgrading") || building.integrity <= 0) return this.fail("Finish or repair the building before upgrading it.");
    if (building.type === "capital" || building.type === "mars" || building.wonder) return this.fail("That structure cannot be upgraded.");
    const queued = building.queuedUpgrades ?? 0;
    if (building.level + queued >= MAX_BUILDING_LEVEL) return this.fail(`${BUILDINGS[building.type].name} is already queued through level ${MAX_BUILDING_LEVEL}.`);
    const queuedLevel = building.level + queued;
    const cost = buildingUpgradeCost(building.type, queuedLevel);
    if (nation.money < cost) return this.fail(`Need ${Math.ceil(cost - nation.money).toLocaleString()} more ¤ for this upgrade.`);
    nation.money -= cost;
    if (building.state === "upgrading") {
      building.queuedUpgrades = queued + 1;
      this.addEvent("info", `${nation.name} queued ${BUILDINGS[building.type].name} ${building.id} through level ${building.level + building.queuedUpgrades + 1}.`);
      return true;
    }
    building.state = "upgrading";
    building.progress = 0;
    building.buildTicks = buildingUpgradeSeconds(building.type, building.level) * TICKS_PER_SECOND;
    building.queuedUpgrades = 0;
    this.addEvent("info", `${nation.name} began upgrading ${BUILDINGS[building.type].name} ${building.id} to level ${building.level + 1}.`);
    if (building.type === "port") this.markEncirclementDirty();
    return true;
  }

  private updateBuildings(): void {
    for (const building of this.buildings) {
      if (building.state !== "constructing" && building.state !== "repairing" && building.state !== "upgrading") continue;
      const wasUpgrade = building.state === "upgrading";
      building.progress += 1;
      if (building.progress < building.buildTicks) continue;
      building.state = "completed";
      building.integrity = 100;
      if (wasUpgrade) building.level = Math.min(MAX_BUILDING_LEVEL, building.level + 1);
      if (building.wonder) this.resolveWonderRace(building);
      const nation = this.nation(building.owner);
      this.addEvent("good", `${nation?.name ?? "A nation"} completed ${BUILDINGS[building.type].name}${wasUpgrade ? ` level ${building.level}` : ""}.`);
      if (!wasUpgrade && nation) nation.stats.buildingsCompleted += 1;
      if (building.type === "capital" && nation && building.capitalPopulationGrantedOwner !== nation.id) {
        nation.population += CAPITAL_POPULATION;
        building.capitalPopulationGrantedOwner = nation.id;
        this.addEvent("good", `${nation.name} restored a captured Capital and gained ${CAPITAL_POPULATION.toLocaleString()} population.`);
      }
      if (wasUpgrade && (building.queuedUpgrades ?? 0) > 0 && building.level < MAX_BUILDING_LEVEL) {
        building.queuedUpgrades = Math.max(0, (building.queuedUpgrades ?? 0) - 1);
        building.state = "upgrading";
        building.progress = 0;
        building.buildTicks = buildingUpgradeSeconds(building.type, building.level) * TICKS_PER_SECOND;
      }
      if (building.type === "mars" && nation) {
        this.winner = nation.id;
        this.mode = nation.id === this.playerId ? "victory" : "defeat";
        this.addEvent("good", `${nation.name} established the first Mars Base and won the match.`);
      }
      if (building.type === "port") this.markEncirclementDirty();
    }
  }

  private buildWarship(ownerId: number, portId: number): boolean {
    const nation = this.nation(ownerId);
    const port = this.buildings.find((building) => building.id === portId && building.owner === ownerId && building.type === "port" && building.state === "completed" && building.integrity > 0);
    if (!nation?.alive || !port) return this.fail("Select one of your completed Ports.");
    if (ERA_ORDER.indexOf(nation.era) < ERA_ORDER.indexOf("Medieval")) return this.fail("Warships unlock in the Medieval Era.");
    if (this.warships.filter((ship) => ship.owner === ownerId && ship.active).length >= MAX_WARSHIPS_PER_NATION) return this.fail(`Warship limit reached (${MAX_WARSHIPS_PER_NATION}).`);
    if (nation.money < WARSHIP_COST) return this.fail(`Need ${Math.ceil(WARSHIP_COST - nation.money).toLocaleString()} more ¤ for a Warship.`);
    const berthCell = this.nearestNavigableWater(port.cell);
    if (berthCell < 0) return this.fail("This Port has no navigable water berth.");
    nation.money -= WARSHIP_COST;
    this.warships.push({
      id: this.nextWarshipId++, owner: ownerId, portId, cell: berthCell,
      health: 100 + (port.level - 1) * 8, maxHealth: 100 + (port.level - 1) * 8,
      state: "patrol", lastFireTick: this.tick, active: true,
    });
    nation.stats.warshipsBuilt += 1;
    this.addEvent("good", `${nation.name} commissioned a Warship at ${BUILDINGS.port.name} ${port.id}.`);
    return true;
  }

  private moveWarship(ownerId: number, warshipId: number, requestedCell: number): boolean {
    const warship = this.warships.find((ship) => ship.id === warshipId && ship.owner === ownerId && ship.active);
    const owner = this.nation(ownerId);
    if (!warship || !owner?.alive) return this.fail("Select one of your active Warships.");
    const sourceCell = this.currentWarshipCell(warship);
    const waterRoute = this.waterOnlyRouteToCell(sourceCell, requestedCell);
    if (!waterRoute) return this.fail("No continuous ocean, lake, or major-river route reaches that position.");
    warship.cell = sourceCell;
    warship.sourceCell = sourceCell;
    warship.targetCell = waterRoute.targetWater;
    warship.routeCells = waterRoute.route;
    warship.moveStartTick = this.tick;
    warship.moveArrivalTick = this.tick + Math.round(Math.max(2, Math.min(28, waterRoute.distance / 520)) * TICKS_PER_SECOND);
    warship.state = "moving";
    warship.targetId = undefined;
    warship.targetType = undefined;
    this.addEvent("info", `${owner.name}'s Warship is moving to a new patrol position.`);
    return true;
  }

  private updateTradeShips(): void {
    if (this.tick % TICKS_PER_SECOND === 0) {
      for (const port of this.buildings) {
        if (port.type !== "port" || port.state !== "completed" || port.integrity <= 0 || port.cooldownUntil > this.tick) continue;
        const owner = this.nation(port.owner);
        if (!owner?.alive || !owner.tradePartners.length) continue;
        if (this.tradeShips.some((ship) => ship.active && ship.owner === owner.id && (ship.sourcePort === port.id || ship.targetPort === port.id))) continue;
        const targets = this.buildings.filter((building) =>
          building.type === "port"
          && building.state === "completed"
          && building.integrity > 0
          && owner.tradePartners.includes(building.owner));
        if (!targets.length) continue;
        targets.sort((a, b) => a.id - b.id);
        const target = targets[(port.id + Math.floor(this.tick / (25 * TICKS_PER_SECOND))) % targets.length];
        const waterRoute = this.coastToCoastWaterRoute(port.cell, target.cell);
        if (!waterRoute) continue;
        const routeCells = waterRoute.route;
        const distance = waterRoute.distance;
        const portEfficiency = 1 + Math.max(0, port.level - 1) * 0.025;
        const travelTicks = Math.round(Math.max(9, Math.min(34, distance / (430 * portEfficiency))) * TICKS_PER_SECOND);
        const cargo = Math.round((180 + distance * 0.035) * portEfficiency * 3);
        this.tradeShips.push({
          id: this.nextTradeShipId++, owner: owner.id, partner: target.owner, sourcePort: port.id, targetPort: target.id,
          sourceCell: port.cell, targetCell: target.cell, launchTick: this.tick, arrivalTick: this.tick + travelTicks,
          cargo, active: true, routeCells,
        });
        port.cooldownUntil = this.tick + Math.round((25 / portEfficiency) * TICKS_PER_SECOND);
      }
    }
    for (const ship of this.tradeShips) {
      if (!ship.active || this.tick < ship.arrivalTick) continue;
      const owner = this.nation(ship.owner);
      const partner = this.nation(ship.partner);
      const sourcePort = this.buildings.find((building) => building.id === ship.sourcePort && building.type === "port" && building.state === "completed" && building.integrity > 0);
      const targetPort = this.buildings.find((building) => building.id === ship.targetPort && building.type === "port" && building.state === "completed" && building.integrity > 0);
      if (!owner?.alive || !partner?.alive || !sourcePort || !targetPort) {
        ship.active = false;
        continue;
      }
      owner.money += ship.cargo;
      partner.money += Math.round(ship.cargo * 0.65);
      owner.stats.moneyEarned += ship.cargo;
      partner.stats.moneyEarned += Math.round(ship.cargo * 0.65);
      owner.stats.tradeVoyages += 1;
      this.addEvent("good", `${owner?.name ?? "A nation"} completed a Port trade voyage worth ${ship.cargo.toLocaleString()} ¤.`);
      [ship.sourcePort, ship.targetPort] = [ship.targetPort, ship.sourcePort];
      [ship.sourceCell, ship.targetCell] = [ship.targetCell, ship.sourceCell];
      ship.routeCells = ship.routeCells?.slice().reverse();
      ship.launchTick = this.tick;
      const distance = this.routeDistance(ship.routeCells ?? [ship.sourceCell, ship.targetCell]);
      ship.arrivalTick = this.tick + Math.round(Math.max(9, Math.min(34, distance / 430)) * TICKS_PER_SECOND);
    }
  }

  private isFriendly(ownerId: number, otherId: number): boolean {
    const nation = this.nation(ownerId);
    return ownerId === otherId || Boolean(nation?.allies.includes(otherId));
  }

  private areAllied(ownerId: number, otherId: number): boolean {
    return otherId > 0 && Boolean(this.nation(ownerId)?.allies.includes(otherId));
  }

  private currentWarshipCell(warship: Warship): number {
    if (!warship.routeCells?.length || warship.moveStartTick === undefined || warship.moveArrivalTick === undefined) return warship.cell;
    const progress = Math.max(0, Math.min(1, (this.tick - warship.moveStartTick) / Math.max(1, warship.moveArrivalTick - warship.moveStartTick)));
    return this.routeCellAtProgress(warship.routeCells, progress, warship.cell);
  }

  private currentTradeShipCell(ship: TradeShip): number {
    const progress = Math.max(0, Math.min(1, (this.tick - ship.launchTick) / Math.max(1, ship.arrivalTick - ship.launchTick)));
    return this.routeCellAtProgress(ship.routeCells, progress, ship.targetCell);
  }

  private currentFleetCell(fleet: NavalExpedition): number {
    const duration = Math.max(1, fleet.arrivalTick - fleet.launchTick);
    const outbound = Math.max(0, Math.min(1, (this.tick - fleet.launchTick) / duration));
    const returnProgress = fleet.retreating
      ? Math.max(0, Math.min(1, (this.tick - fleet.retreatStartTick) / Math.max(1, fleet.retreatArrivalTick - fleet.retreatStartTick)))
      : 0;
    const progress = fleet.retreating ? fleet.retreatStartProgress * (1 - returnProgress) : outbound;
    return this.routeCellAtProgress(fleet.routeCells, progress, fleet.targetCell);
  }

  private setWarshipCourse(
    warship: Warship,
    targetCell: number,
    state: "moving" | "engaging",
    targetType?: Warship["targetType"],
    targetId?: number,
  ): boolean {
    const sourceCell = this.currentWarshipCell(warship);
    const waterRoute = this.waterOnlyRouteToCell(sourceCell, targetCell);
    if (!waterRoute) return false;
    warship.cell = sourceCell;
    warship.sourceCell = sourceCell;
    warship.targetCell = waterRoute.targetWater;
    warship.routeCells = waterRoute.route;
    warship.moveStartTick = this.tick;
    warship.moveArrivalTick = this.tick + Math.round(Math.max(2, Math.min(28, waterRoute.distance / 520)) * TICKS_PER_SECOND);
    warship.state = state;
    warship.targetType = targetType;
    warship.targetId = targetId;
    return true;
  }

  private clearWarshipCourse(warship: Warship): void {
    warship.cell = this.currentWarshipCell(warship);
    warship.sourceCell = undefined;
    warship.targetCell = undefined;
    warship.routeCells = undefined;
    warship.moveStartTick = undefined;
    warship.moveArrivalTick = undefined;
    warship.targetId = undefined;
    warship.targetType = undefined;
  }

  private resolveWarshipEngagement(warship: Warship): boolean {
    const owner = this.nation(warship.owner);
    if (!owner || !warship.targetType || warship.targetId === undefined) return false;
    if (warship.targetType === "trade") {
      const target = this.tradeShips.find((ship) => ship.id === warship.targetId && ship.active);
      if (!target || this.isFriendly(warship.owner, target.owner)) return false;
      const targetCell = this.currentTradeShipCell(target);
      if (haversineKm(warship.cell, targetCell, this.world) > 220) {
        return this.setWarshipCourse(warship, targetCell, "engaging", "trade", target.id);
      }
      target.active = false;
      target.piratedBy = warship.owner;
      owner.money += target.cargo;
      owner.stats.moneyEarned += target.cargo;
      owner.stats.piracyStolen += target.cargo;
      this.addEvent("warn", `${owner.name}'s Warship pirated a trade ship carrying ${target.cargo.toLocaleString()} ¤.`);
    } else if (warship.targetType === "transport") {
      const target = this.navalExpeditions.find((fleet) => fleet.id === warship.targetId && fleet.active && !fleet.resolved);
      if (!target || this.isFriendly(warship.owner, target.owner)) return false;
      const targetCell = this.currentFleetCell(target);
      if (haversineKm(warship.cell, targetCell, this.world) > 220) {
        return this.setWarshipCourse(warship, targetCell, "engaging", "transport", target.id);
      }
      target.committedPopulation = 0;
      target.active = false;
      target.resolved = true;
      this.addEvent("danger", `${owner.name}'s Warship destroyed ${this.nation(target.owner)?.name ?? "a hostile"} transport fleet at sea.`);
    } else {
      const target = this.warships.find((ship) => ship.id === warship.targetId && ship.active);
      if (!target || this.isFriendly(warship.owner, target.owner)) return false;
      const targetCell = this.currentWarshipCell(target);
      if (haversineKm(warship.cell, targetCell, this.world) > 220) {
        return this.setWarshipCourse(warship, targetCell, "engaging", "warship", target.id);
      }
      const targetOwner = this.nation(target.owner);
      target.health = Math.max(0, target.health - (10 + ERA_ORDER.indexOf(owner.era) * 2));
      warship.health = Math.max(0, warship.health - (8 + ERA_ORDER.indexOf(targetOwner?.era ?? "Ancient") * 2));
      if (target.health <= 0) {
        target.active = false;
        this.addEvent("danger", `${owner.name}'s Warship destroyed a hostile Warship.`);
      }
      if (warship.health <= 0) {
        warship.active = false;
        this.addEvent("danger", `${owner.name} lost a Warship in battle.`);
      }
    }
    warship.lastFireTick = this.tick;
    return false;
  }

  private updateWarships(): void {
    for (const warship of this.warships) {
      if (!warship.active) continue;
      const owner = this.nation(warship.owner);
      if (!owner?.alive) {
        warship.active = false;
        continue;
      }
      if (!this.isNavigableWater(warship.cell)) {
        const waterCell = this.nearestNavigableWater(warship.cell);
        if (waterCell < 0) {
          warship.active = false;
          continue;
        }
        warship.cell = waterCell;
      }
      if (warship.routeCells?.length) warship.cell = this.currentWarshipCell(warship);
      if ((warship.state === "moving" || warship.state === "engaging") && this.tick < (warship.moveArrivalTick ?? this.tick)) continue;
      if (warship.state === "moving") {
        this.clearWarshipCourse(warship);
        warship.state = "patrol";
      } else if (warship.state === "engaging") {
        warship.cell = warship.targetCell ?? warship.cell;
        const targetType = warship.targetType;
        const targetId = warship.targetId;
        warship.routeCells = undefined;
        warship.sourceCell = undefined;
        warship.targetCell = undefined;
        warship.moveStartTick = undefined;
        warship.moveArrivalTick = undefined;
        warship.targetType = targetType;
        warship.targetId = targetId;
        const pursuing = this.resolveWarshipEngagement(warship);
        if (!warship.active || pursuing) continue;
        this.clearWarshipCourse(warship);
        warship.state = "patrol";
      }
      if (warship.state === "repairing") {
        warship.health = Math.min(warship.maxHealth, warship.health + 0.7);
        if (warship.health >= warship.maxHealth) warship.state = "patrol";
        continue;
      }
      if (warship.health <= 25) {
        warship.state = "repairing";
        warship.targetId = undefined;
        warship.targetType = undefined;
        continue;
      }
      if (this.tick % TICKS_PER_SECOND !== 0) continue;
      const candidates: Array<{ type: NonNullable<Warship["targetType"]>; id: number; cell: number; distance: number }> = [];
      for (const ship of this.tradeShips) {
        if (!ship.active || this.isFriendly(warship.owner, ship.owner)) continue;
        const cell = this.currentTradeShipCell(ship);
        candidates.push({ type: "trade", id: ship.id, cell, distance: haversineKm(warship.cell, cell, this.world) });
      }
      for (const fleet of this.navalExpeditions) {
        if (!fleet.active || fleet.resolved || this.isFriendly(warship.owner, fleet.owner)) continue;
        const cell = this.currentFleetCell(fleet);
        candidates.push({ type: "transport", id: fleet.id, cell, distance: haversineKm(warship.cell, cell, this.world) });
      }
      for (const ship of this.warships) {
        if (!ship.active || ship.id === warship.id || this.isFriendly(warship.owner, ship.owner)) continue;
        const cell = this.currentWarshipCell(ship);
        candidates.push({ type: "warship", id: ship.id, cell, distance: haversineKm(warship.cell, cell, this.world) });
      }
      const target = candidates
        .filter((candidate) => candidate.distance <= WARSHIP_PURSUIT_RANGE_KM)
        .sort((a, b) => a.distance - b.distance || a.id - b.id)[0];
      if (target) this.setWarshipCourse(warship, target.cell, "engaging", target.type, target.id);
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
    if (ERA_ORDER.indexOf(tech.era) > ERA_ORDER.indexOf(nation.era)) return this.fail(`${tech.name} requires the ${tech.era} Era.`);
    if (nation.research < tech.cost) return this.fail(`Need ${Math.ceil(tech.cost - nation.research)} more RP for ${tech.name}.`);
    nation.research -= tech.cost;
    nation.techs.push(tech.id);
    this.addEvent("good", `${nation.name} researched ${tech.name}.`);
    return true;
  }

  private startEraUpgrade(ownerId: number): boolean {
    const nation = this.nation(ownerId);
    if (!nation?.alive) return this.fail("Your nation cannot advance right now.");
    const current = ERA_ORDER.indexOf(nation.era);
    if (current >= ERA_ORDER.length - 1) return this.fail("Your nation is already in the Space Era.");
    if (nation.eraUpgradeTarget) return this.fail(`The ${nation.eraUpgradeTarget} Era upgrade is already underway.`);
    const currentEraResearch = nation.techs.filter((id) => TECHS.find((tech) => tech.id === id)?.era === nation.era).length;
    if (currentEraResearch < 3) return this.fail(`Research ${3 - currentEraResearch} more ${nation.era} technology${3 - currentEraResearch === 1 ? "" : "ies"} first.`);
    const targetIndex = current + 1;
    const cost = ERA_UPGRADE_COST[targetIndex];
    if (nation.research < cost) return this.fail(`Need ${Math.ceil(cost - nation.research)} more RP to begin the ${ERA_ORDER[targetIndex]} Era.`);
    nation.research -= cost;
    nation.eraUpgradeTarget = ERA_ORDER[targetIndex];
    nation.eraUpgradeStartedTick = this.tick;
    nation.eraUpgradeCompleteTick = this.tick + ERA_UPGRADE_SECONDS[targetIndex] * TICKS_PER_SECOND;
    this.addEvent("info", `${nation.name} began its ${nation.eraUpgradeTarget} Era transition.`);
    return true;
  }

  private updateEraUpgrades(): void {
    for (const nation of this.nations) {
      if (!nation.eraUpgradeTarget || !nation.eraUpgradeCompleteTick || this.tick < nation.eraUpgradeCompleteTick) continue;
      nation.era = nation.eraUpgradeTarget;
      nation.eraUpgradeTarget = undefined;
      nation.eraUpgradeStartedTick = undefined;
      nation.eraUpgradeCompleteTick = undefined;
      this.addEvent("good", `${nation.name} entered the ${nation.era} Era.`);
    }
  }

  private advanceEra(nation: Nation, immediate = false): void {
    const current = ERA_ORDER.indexOf(nation.era);
    if (current >= ERA_ORDER.length - 1) return;
    if (immediate) {
      nation.era = ERA_ORDER[current + 1];
      nation.eraUpgradeTarget = undefined;
      nation.eraUpgradeStartedTick = undefined;
      nation.eraUpgradeCompleteTick = undefined;
      this.addEvent("good", `${nation.name} entered the ${nation.era} Era.`);
    }
  }

  private hasTech(nation: Nation, name: string): boolean {
    return nation.techs.some((id) => TECHS.find((tech) => tech.id === id)?.name === name);
  }

  private launchMissile(ownerId: number, targetCell: number, kind: Exclude<MissileKind, "interceptor" | "warhead">): boolean {
    const nation = this.nation(ownerId);
    const targetOwner = this.owner[targetCell];
    if (!nation || targetOwner === ownerId || !isPlayableLand(targetCell, this.world)) return false;
    if (this.areAllied(ownerId, targetOwner)) return this.fail("Break the alliance before targeting this nation.");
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
    nation.stats.nukesLaunched += 1;
    const siloCooldown = { atomic: 45, hydrogen: 75, mirv: 120 }[kind]
      * Math.max(0.16, 1 - Math.max(0, silo.level - 1) * 0.0085);
    silo.cooldownUntil = this.tick + Math.round(siloCooldown * TICKS_PER_SECOND);
    this.addEvent("danger", `${nation.name} is arming a ${kind.toUpperCase()} missile.`);
    if (ownerId !== this.playerId && targetOwner === this.playerId) {
      this.addEvent("danger", `${nation.name} launched a ${kind.toUpperCase()} missile at your territory.`, "combat");
    }
    return true;
  }

  private updateMissiles(): void {
    for (const missile of [...this.missiles]) {
      if (missile.resolved || this.tick < missile.launchTick) continue;
      if (missile.interceptedTick !== undefined) {
        if (this.tick >= (missile.airburstUntilTick ?? missile.interceptedTick)) missile.resolved = true;
        continue;
      }
      if (missile.kind === "interceptor" && this.tick >= missile.impactTick) {
        const target = this.missiles.find((item) => item.id === missile.targetMissile);
        if (target && !target.resolved) {
          target.intercepted = true;
          target.interceptedTick = this.tick;
          target.airburstUntilTick = this.tick + TICKS_PER_SECOND;
          missile.intercepted = true;
          missile.interceptedTick = this.tick;
          missile.airburstUntilTick = this.tick + TICKS_PER_SECOND;
          const defender = this.nation(missile.owner);
          if (defender) defender.stats.missilesIntercepted += 1;
          this.addEvent("good", `A SAM interceptor destroyed an incoming ${target.kind.toUpperCase()} above the globe.`);
        } else {
          missile.resolved = true;
        }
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

  missileTrajectoryCell(missile: Missile, tick: number): number {
    const source = cellToLonLat(missile.sourceCell, this.world);
    const target = cellToLonLat(missile.targetCell, this.world);
    const toVector = ({ lon, lat }: { lon: number; lat: number }): [number, number, number] => {
      const lambda = lon * Math.PI / 180;
      const phi = lat * Math.PI / 180;
      return [Math.cos(phi) * Math.cos(lambda), Math.sin(phi), Math.cos(phi) * Math.sin(lambda)];
    };
    const a = toVector(source);
    const b = toVector(target);
    const amount = Math.max(0, Math.min(1, (tick - missile.launchTick) / Math.max(1, missile.impactTick - missile.launchTick)));
    const dot = Math.max(-0.9999, Math.min(0.9999, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const omega = Math.acos(dot);
    const sinOmega = Math.sin(omega);
    const left = sinOmega < 0.001 ? 1 - amount : Math.sin((1 - amount) * omega) / sinOmega;
    const right = sinOmega < 0.001 ? amount : Math.sin(amount * omega) / sinOmega;
    const x = a[0] * left + b[0] * right;
    const y = a[1] * left + b[1] * right;
    const z = a[2] * left + b[2] * right;
    const length = Math.hypot(x, y, z) || 1;
    const lon = Math.atan2(z / length, x / length) * 180 / Math.PI;
    const lat = Math.asin(Math.max(-1, Math.min(1, y / length))) * 180 / Math.PI;
    return lonLatToCell(lon, lat, this.world);
  }

  private trySamIntercept(missile: Missile): void {
    if (this.missiles.some((item) => item.kind === "interceptor" && item.targetMissile === missile.id && !item.resolved)) return;
    const targetOwner = this.owner[missile.targetCell];
    const targetNation = this.nation(targetOwner);
    const sams = this.buildings
      .filter((building) => building.type === "sam" && building.state === "completed" && building.cooldownUntil <= this.tick)
      .filter((building) => building.owner !== missile.owner && (building.owner === targetOwner || targetNation?.allies.includes(building.owner)));
    const firstPossibleTick = this.tick + 5;
    const finalPossibleTick = missile.kind === "mirv" && missile.splitTick > 0
      ? Math.min(missile.impactTick, missile.splitTick)
      : missile.impactTick;
    const opportunities = sams.flatMap((sam) => {
      const baseRange = this.nation(sam.owner)?.era === "Space" ? 1200 : 900;
      const range = baseRange * (1 + Math.max(0, sam.level - 1) * 0.02);
      for (let contactTick = firstPossibleTick; contactTick <= finalPossibleTick; contactTick += 1) {
        const contactCell = this.missileTrajectoryCell(missile, contactTick);
        const distance = haversineKm(sam.cell, contactCell, this.world);
        if (distance <= range) return [{ sam, contactTick, contactCell, distance }];
      }
      return [];
    });
    if (!opportunities.length) return;
    opportunities.sort((a, b) => a.contactTick - b.contactTick || a.distance - b.distance || a.sam.id - b.sam.id);
    const { sam, contactTick, contactCell } = opportunities[0];
    const advanced = this.nation(sam.owner)?.era === "Space";
    const cooldown = (advanced ? 5.5 : 8) * Math.max(0.16, 1 - Math.max(0, sam.level - 1) * 0.0085);
    sam.cooldownUntil = this.tick + Math.round(cooldown * TICKS_PER_SECOND);
    this.missiles.push({
      id: this.nextMissileId++, kind: "interceptor", owner: sam.owner, sourceBuilding: sam.id,
      sourceCell: sam.cell, targetCell: contactCell, launchTick: this.tick,
      impactTick: contactTick, splitTick: 0,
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
      if (!isPlayableLand(target, this.world)) target = missile.targetCell;
      this.missiles.push({
        id: this.nextMissileId++, kind: "warhead", owner: missile.owner, sourceBuilding: missile.sourceBuilding,
        sourceCell: missile.sourceCell, targetCell: target, launchTick: this.tick,
        impactTick: missile.impactTick + this.random.int(8), splitTick: 0, intercepted: false, resolved: false,
      });
    }
    this.addEvent("danger", "A MIRV bus separated into five independent warheads.");
  }

  private landCellsWithinKm(centerCell: number, radiusKm: number): number[] {
    const { lat } = cellToLonLat(centerCell, this.world);
    const centerX = centerCell % this.world.width;
    const centerY = Math.floor(centerCell / this.world.width);
    const latDegrees = radiusKm / 111;
    const yRadius = Math.ceil(latDegrees / (180 / this.world.height)) + 1;
    const cells: number[] = [];
    for (let y = Math.max(0, centerY - yRadius); y <= Math.min(this.world.height - 1, centerY + yRadius); y += 1) {
      const rowLat = 90 - ((y + 0.5) / this.world.height) * 180;
      const longitudeScale = Math.max(0.08, Math.cos(((lat + rowLat) * 0.5 * Math.PI) / 180));
      const lonDegrees = Math.min(180, radiusKm / (111 * longitudeScale));
      const xRadius = Math.min(Math.floor((this.world.width - 1) / 2), Math.ceil(lonDegrees / (360 / this.world.width)) + 1);
      for (let dx = -xRadius; dx <= xRadius; dx += 1) {
        const x = (centerX + dx + this.world.width) % this.world.width;
        const cell = y * this.world.width + x;
        if (isPlayableLand(cell, this.world) && haversineKm(cell, centerCell, this.world) <= radiusKm) cells.push(cell);
      }
    }
    return cells;
  }

  private resolveImpact(missile: Missile): void {
    const parameters = {
      atomic: { blast: 150, fallout: 225, kill: 0.6, seconds: 90 },
      hydrogen: { blast: 300, fallout: 450, kill: 0.85, seconds: 90 },
      warhead: { blast: 110, fallout: 180, kill: 0.55, seconds: 90 },
      mirv: { blast: 0, fallout: 0, kill: 0, seconds: 0 },
      interceptor: { blast: 0, fallout: 0, kill: 0, seconds: 0 },
    }[missile.kind];
    const affectedByNation = new Map<number, number>();
    for (const cell of this.landCellsWithinKm(missile.targetCell, parameters.fallout)) {
      const distance = haversineKm(cell, missile.targetCell, this.world);
      const owner = this.owner[cell];
      if (owner > 0) affectedByNation.set(owner, (affectedByNation.get(owner) ?? 0) + 1);
      this.setOwner(cell, 0);
      this.falloutUntil[cell] = Math.max(this.falloutUntil[cell], this.tick + parameters.seconds * TICKS_PER_SECOND);
      this.activeFalloutCells.add(cell);
      this.cellDefenseMultiplier[cell] = 1;
      if (distance <= parameters.blast) {
        for (const building of this.buildings) {
          if (building.cell !== cell || building.integrity <= 0) continue;
          if (building.type === "mars") {
            const ownerNation = this.nation(building.owner);
            if (ownerNation) ownerNation.marsProgress = 0;
            this.addEvent("danger", `${ownerNation?.name ?? "A nation"}'s Mars Base project was destroyed by a nuclear strike.`, "strategic", building.cell);
          }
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
      nation.population = Math.max(MIN_NATION_POPULATION, nation.population * Math.max(0, 1 - localShare * parameters.kill));
      this.recalculateNation(owner);
      if (nation.land === 0 && nation.alive) this.eliminate(nation, this.nation(missile.owner), "nuclear");
    }
    if (parameters.fallout > 0) this.mapRevision += 1;
    this.markEncirclementDirty();
    this.addEvent("danger", `${missile.kind.toUpperCase()} impact created a radioactive fallout zone.`);
  }

  private updateFallout(): void {
    if (this.tick % TICKS_PER_SECOND !== 0) return;
    let expired = false;
    for (const cell of this.activeFalloutCells) {
      if (this.falloutUntil[cell] <= this.tick) {
        this.falloutUntil[cell] = 0;
        this.activeFalloutCells.delete(cell);
        expired = true;
      }
    }
    if (expired) {
      this.mapRevision += 1;
      this.markEncirclementDirty();
    }
  }

  private applyDiplomacy(ownerId: number, otherId: number, action: "alliance" | "trade" | "betray" | "stop_trade" | "break"): boolean {
    const a = this.nation(ownerId);
    const b = this.nation(otherId);
    if (!a || !b || !b.alive || a.id === b.id || b.kind === "tribe") return false;
    if (action === "alliance") {
      if (!a.allies.includes(b.id)) a.allies.push(b.id);
      if (!b.allies.includes(a.id)) b.allies.push(a.id);
      if (!a.tradePartners.includes(b.id)) a.tradePartners.push(b.id);
      if (!b.tradePartners.includes(a.id)) b.tradePartners.push(a.id);
      this.ceaseHostilities(a.id, b.id);
      this.addEvent("good", `${a.name} and ${b.name} formed an alliance.`);
      if (ownerId !== this.playerId && otherId === this.playerId) {
        this.addEvent("good", `${a.name} requested an alliance.`, "alliance");
      }
    } else if (action === "trade") {
      if (!a.tradePartners.includes(b.id)) a.tradePartners.push(b.id);
      if (!b.tradePartners.includes(a.id)) b.tradePartners.push(a.id);
      this.addEvent("good", `${a.name} and ${b.name} opened trade.`);
    } else if (action === "betray") {
      a.allies = a.allies.filter((id) => id !== b.id);
      b.allies = b.allies.filter((id) => id !== a.id);
      this.addEvent("warn", `${a.name} betrayed its alliance with ${b.name}. Trade remains open until separately stopped.`);
    } else if (action === "stop_trade") {
      if (a.allies.includes(b.id)) return this.fail("Allied nations must betray the alliance before stopping trade.");
      a.tradePartners = a.tradePartners.filter((id) => id !== b.id);
      b.tradePartners = b.tradePartners.filter((id) => id !== a.id);
      for (const ship of this.tradeShips) {
        if ((ship.owner === a.id && ship.partner === b.id) || (ship.owner === b.id && ship.partner === a.id)) ship.active = false;
      }
      this.addEvent("warn", `${a.name} stopped trading with ${b.name}.`);
    } else {
      // Compatibility for older replay commands and saves.
      a.allies = a.allies.filter((id) => id !== b.id);
      b.allies = b.allies.filter((id) => id !== a.id);
      a.tradePartners = a.tradePartners.filter((id) => id !== b.id);
      b.tradePartners = b.tradePartners.filter((id) => id !== a.id);
      this.addEvent("warn", `${a.name} ended its agreements with ${b.name}.`);
    }
    return true;
  }

  touchingNations(ownerId: number): number[] {
    return this.adjacentOwners(ownerId)
      .filter((id) => id > 0 && id !== ownerId && this.nation(id)?.kind !== "tribe")
      .sort((a, b) => a - b);
  }

  private ceaseHostilities(aId: number, bId: number): void {
    for (const attack of this.attacks) {
      if (!attack.active) continue;
      if ((attack.attacker === aId && attack.defender === bId) || (attack.attacker === bId && attack.defender === aId)) {
        this.finishAttack(attack);
      }
    }
    for (const fleet of this.navalExpeditions) {
      if (!fleet.active || fleet.resolved) continue;
      const targetOwner = this.owner[fleet.targetCell];
      if (!((fleet.owner === aId && targetOwner === bId) || (fleet.owner === bId && targetOwner === aId))) continue;
      fleet.active = false;
      fleet.resolved = true;
      const owner = this.nation(fleet.owner);
      if (owner?.alive) owner.population += fleet.committedPopulation;
    }
    for (const missile of this.missiles) {
      if (missile.resolved || missile.kind === "interceptor") continue;
      const targetOwner = this.owner[missile.targetCell];
      if ((missile.owner === aId && targetOwner === bId) || (missile.owner === bId && targetOwner === aId)) missile.resolved = true;
    }
  }

  private updateAI(): void {
    for (const nation of this.nations) {
      if (!nation.alive || nation.kind === "human" || this.tick < nation.aiNextTick) continue;
      const delaySeconds = nation.kind === "tribe" ? 3.5 : ({ beginner: 3, standard: 2, hard: 1.3, expert: 0.9, stress: 0.5 }[nation.difficulty]);
      nation.aiNextTick = this.tick + Math.round(delaySeconds * TICKS_PER_SECOND) + this.random.int(12);
      const incoming = this.attacks.find((attack) => attack.active && attack.defender === nation.id && !attack.countered);
      if (incoming && nation.population > MIN_NATION_POPULATION + 50) {
        this.defendAttack(nation.id, incoming.id, nation.kind === "tribe" ? 0.12 : nation.personality === "defensive" ? 0.3 : 0.2);
      }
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
    const currentEraTechs = nation.techs.filter((id) => TECHS.find((tech) => tech.id === id)?.era === nation.era).length;
    if (currentEraTechs >= 3 && !nation.eraUpgradeTarget && ERA_ORDER.indexOf(nation.era) < ERA_ORDER.length - 1) this.startEraUpgrade(nation.id);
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
    if (ERA_ORDER.indexOf(nation.era) >= 1 && this.random.next() < 0.16) {
      const port = this.buildings.find((building) => building.owner === nation.id && building.type === "port" && building.state === "completed");
      if (port && nation.money > WARSHIP_COST * 1.3) this.buildWarship(nation.id, port.id);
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

  private rebuildFrontierIndex(): void {
    if (this.frontierRevision === this.ownershipRevision) return;
    const index = new Map<number, Map<number, number[]>>();
    for (const cell of this.world.landCells) {
      const targetOwner = this.owner[cell];
      const adjacentOwners = new Set<number>();
      for (const next of neighbors(cell, this.world)) {
        if (!isPlayableLand(next, this.world)) continue;
        const ownerId = this.owner[next];
        if (ownerId !== targetOwner) adjacentOwners.add(ownerId);
      }
      for (const ownerId of adjacentOwners) {
        if (ownerId <= 0) continue;
        let byTarget = index.get(ownerId);
        if (!byTarget) {
          byTarget = new Map<number, number[]>();
          index.set(ownerId, byTarget);
        }
        const cells = byTarget.get(targetOwner) ?? [];
        cells.push(cell);
        byTarget.set(targetOwner, cells);
      }
    }
    this.frontierByOwner = index;
    this.frontierRevision = this.ownershipRevision;
  }

  private findAdjacentCell(ownerId: number, targetOwner: number): number {
    this.rebuildFrontierIndex();
    const candidates = this.frontierByOwner.get(ownerId)?.get(targetOwner) ?? [];
    return candidates.length ? this.random.pick(candidates) : -1;
  }

  private adjacentOwners(ownerId: number): number[] {
    this.rebuildFrontierIndex();
    return [...(this.frontierByOwner.get(ownerId)?.keys() ?? [])];
  }

  private findBuildingCell(ownerId: number, type: BuildingType): number {
    const nation = this.nation(ownerId);
    const firstOwned = nation && this.owner[nation.capital] === ownerId
      ? nation.capital
      : this.world.landCells.find((cell) => this.owner[cell] === ownerId) ?? -1;
    if (firstOwned < 0) return -1;
    const occupied = new Set(
      this.buildings
        .filter((building) => building.integrity > 0)
        .map((building) => building.cell),
    );
    this.attackVisitToken = (this.attackVisitToken + 1) >>> 0;
    if (this.attackVisitToken === 0) {
      this.attackVisitMarks.fill(0);
      this.attackVisitToken = 1;
    }
    const queue = [firstOwned];
    const candidates: number[] = [];
    this.attackVisitMarks[firstOwned] = this.attackVisitToken;
    for (let head = 0; head < queue.length && head < 16384; head += 1) {
      const cell = queue[head];
      const spaced = !this.buildings.some((building) => building.integrity > 0
        && wrappedDistanceSquared(building.cell, cell, this.world) < MIN_BUILDING_SPACING_CELLS * MIN_BUILDING_SPACING_CELLS);
      if (!occupied.has(cell) && spaced) {
        const coastal = neighbors(cell, this.world).some((next) => this.world.terrain[next] === TerrainKind.Ocean);
        if (BUILDINGS[type].coastal ? coastal : true) {
          candidates.push(cell);
          if (candidates.length >= 48) break;
        }
      }
      for (const next of neighbors(cell, this.world)) {
        if (this.attackVisitMarks[next] === this.attackVisitToken || this.owner[next] !== ownerId) continue;
        this.attackVisitMarks[next] = this.attackVisitToken;
        queue.push(next);
      }
    }
    return candidates.length ? this.random.pick(candidates) : -1;
  }

  recalculateEncirclements(): void {
    const wasDirty = this.encirclementDirty;
    this.encirclementDirty = false;
    const previousVisualSignature = [...this.encirclements.values()]
      .map((status) => `${status.key}:${status.state}:${status.surrounder}`)
      .sort()
      .join("|");
    this.cellDefenseMultiplier.fill(1);
    this.encirclementVisitToken = (this.encirclementVisitToken + 1) >>> 0;
    if (this.encirclementVisitToken === 0) {
      this.encirclementVisitMarks.fill(0);
      this.encirclementVisitToken = 1;
    }
    const nextStatuses = new Map<string, EncirclementStatus>();
    const operationalPorts = new Set(
      this.buildings
        .filter((building) => building.type === "port" && building.state === "completed" && building.integrity > 0)
        .map((building) => `${building.owner}:${building.cell}`),
    );
    for (const start of this.world.landCells) {
      const victimId = this.owner[start];
      if (victimId <= 0 || this.encirclementVisitMarks[start] === this.encirclementVisitToken || this.falloutUntil[start] > this.tick) continue;
      const component: number[] = [];
      const queue = [start];
      this.encirclementVisitMarks[start] = this.encirclementVisitToken;
      const boundaryOwners = new Set<number>();
      let hasCompletedPort = false;
      while (queue.length) {
        const cell = queue.pop()!;
        component.push(cell);
        if (operationalPorts.has(`${victimId}:${cell}`)) hasCompletedPort = true;
        for (const next of neighbors(cell, this.world)) {
          if (!isPlayableLand(next, this.world)) continue;
          if (this.falloutUntil[next] > this.tick) {
            boundaryOwners.add(-1);
            continue;
          }
          if (this.owner[next] === victimId) {
            if (this.encirclementVisitMarks[next] !== this.encirclementVisitToken) {
              this.encirclementVisitMarks[next] = this.encirclementVisitToken;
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
      const candidateSinceTick = previous?.surrounder === surrounder.id
        ? previous.candidateSinceTick
        : wasDirty ? this.encirclementDirtySinceTick : this.tick;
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
    const nextVisualSignature = [...this.encirclements.values()]
      .map((status) => `${status.key}:${status.state}:${status.surrounder}`)
      .sort()
      .join("|");
    if (nextVisualSignature !== previousVisualSignature) this.mapRevision += 1;
  }

  private recalculateNation(id: number): void {
    const nation = this.nation(id);
    if (!nation) return;
    let land = 0;
    for (const cell of this.world.landCells) if (this.owner[cell] === id) land += 1;
    nation.land = land;
    nation.stats.peakLand = Math.max(nation.stats.peakLand, land);
  }

  private recalculateAllNations(): void {
    for (const nation of this.nations) this.recalculateNation(nation.id);
  }

  private checkVictory(): void {
    const playable = this.world.landCells.length;
    for (const nation of this.nations) {
      if (!nation.alive || nation.kind === "tribe") continue;
      if (nation.land / playable >= 0.7) {
        for (const attack of this.attacks) if (attack.active) this.finishAttack(attack);
        this.winner = nation.id;
        this.mode = nation.id === this.playerId ? "victory" : "defeat";
        this.addEvent("good", `${nation.name} controls 70% of Earth and won the match.`);
        return;
      }
    }
  }

  private addEvent(tone: GameEvent["tone"], message: string, feed?: GameEvent["feed"], cell?: number): void {
    this.events.push({ id: this.nextEventId++, tick: this.tick, tone, message, feed, cell });
    if (this.events.length > 80) this.events.splice(0, this.events.length - 80);
  }

  summary(): GameSummary {
    const falloutCells = [...this.activeFalloutCells];
    return {
      mode: this.mode, tick: this.tick, speed: this.speed, paused: this.paused,
      playerId: this.playerId, selectedCell: this.selectedCell, selectedNation: this.selectedNation,
      player: this.nation(this.playerId), nations: this.nations, buildings: this.buildings.filter((building) => building.integrity > 0 || building.wonder),
      attacks: this.attacks.filter((attack) => attack.active), missiles: this.missiles.filter((missile) => !missile.resolved),
      navalExpeditions: this.navalExpeditions.filter((expedition) => expedition.active && !expedition.resolved),
      tradeShips: this.tradeShips.filter((ship) => ship.active),
      warships: this.warships.filter((ship) => ship.active),
      encirclements: [...this.encirclements.values()], events: this.events.slice(-12), falloutCells,
      winner: this.winner, spawnSeconds: this.mode === "spawn" ? Math.max(0, (this.spawnDeadline - this.tick) / TICKS_PER_SECOND) : undefined,
    };
  }

  networkFrameDue(): boolean {
    return this.mode === "playing" && this.tick % NETWORK_BROADCAST_TICKS === 0;
  }

  /**
   * Compact one-second server frame: ownership is delta encoded, while the
   * small moving-entity lists contain only interpolation endpoints.
   */
  createNetworkFrame(clearOwnerDeltas = false): NetworkFrame {
    const frame: NetworkFrame = {
      tick: this.tick,
      mapRevision: this.mapRevision,
      ownerDeltas: [...this.pendingOwnerChanges.entries()],
      nations: this.nations.map((nation) => [
        nation.id,
        Math.round(nation.population),
        Math.round(nation.money),
        Math.round(nation.research),
        Math.round(nation.totalResearch),
        nation.land,
        ERA_ORDER.indexOf(nation.era),
      ]),
      attacks: this.attacks
        .filter((attack) => attack.active)
        .map((attack) => [
          attack.id,
          attack.attacker,
          attack.defender,
          attack.frontCell,
          Math.round(attack.troops),
          Math.round(attack.defendingTroops ?? 0),
        ]),
      naval: this.navalExpeditions
        .filter((fleet) => fleet.active && !fleet.resolved)
        .map((fleet) => [
          fleet.id,
          fleet.owner,
          fleet.sourceCell,
          fleet.targetCell,
          Math.round(fleet.committedPopulation),
          fleet.retreating ? fleet.retreatArrivalTick : fleet.arrivalTick,
          fleet.routeKind === "river" ? 1 : 0,
        ]),
      missiles: this.missiles
        .filter((missile) => !missile.resolved)
        .map((missile) => [missile.id, missile.kind, missile.owner, missile.targetCell, missile.launchTick, missile.impactTick]),
    };
    if (clearOwnerDeltas) this.pendingOwnerChanges.clear();
    return frame;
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
      mix(Math.round(nation.totalResearch * 10));
      mix(ERA_ORDER.indexOf(nation.era)); mix(nation.alive ? 1 : 0);
      for (const ally of nation.allies.slice().sort((a, b) => a - b)) mix(ally * 17);
      for (const partner of nation.tradePartners.slice().sort((a, b) => a - b)) mix(partner * 31);
    }
    for (const building of this.buildings) {
      mix(building.id); mix(building.owner); mix(building.cell); mix(building.progress);
      mix(building.integrity); mix(building.cooldownUntil); mix(building.level);
    }
    for (const attack of this.attacks) {
      mix(attack.id); mix(attack.attacker); mix(attack.defender); mix(attack.targetCell); mix(attack.frontCell);
      mix(Math.round(attack.troops)); mix(Math.round(attack.defendingTroops ?? 0));
      mix(attack.active ? 1 : 0); mix(attack.countered ? 1 : 0);
      mix(attack.lastCaptureTick ?? attack.startedTick);
      for (const cell of (attack.frontierCells ?? []).slice(attack.frontierHead ?? 0)) mix(cell);
    }
    for (const expedition of this.navalExpeditions) {
      mix(expedition.id); mix(expedition.owner); mix(expedition.sourceCell); mix(expedition.targetCell);
      mix(expedition.committedPopulation); mix(expedition.arrivalTick); mix(expedition.active ? 1 : 0); mix(expedition.retreating ? 1 : 0);
      mix(expedition.routeKind === "river" ? 1 : 0);
      for (const cell of expedition.routeCells ?? []) mix(cell);
    }
    for (const ship of this.tradeShips) {
      mix(ship.id); mix(ship.owner); mix(ship.partner); mix(ship.arrivalTick); mix(ship.active ? 1 : 0);
      for (const cell of ship.routeCells ?? []) mix(cell);
    }
    for (const ship of this.warships) {
      mix(ship.id); mix(ship.owner); mix(ship.cell); mix(Math.round(ship.health * 10)); mix(ship.active ? 1 : 0); mix(ship.targetId ?? 0);
      mix(ship.moveStartTick ?? 0); mix(ship.moveArrivalTick ?? 0);
      for (const cell of ship.routeCells ?? []) mix(cell);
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
    if (this.mode !== "playing" || typeof localStorage === "undefined" || typeof localStorage.setItem !== "function") return;
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();
    const fallout: Array<[number, number]> = [];
    for (const cell of this.activeFalloutCells) {
      const remainingTicks = this.falloutUntil[cell] - this.tick;
      if (remainingTicks > 0) fallout.push([cell, remainingTicks]);
    }
    const save: SaveGame = {
      version: 3, config: this.config, tick: this.tick, worldCellCount: this.owner.length,
      ownerRle: encodeOwnerRuns(this.owner), fallout,
      nations: this.nations, buildings: this.buildings, attacks: this.attacks,
      navalExpeditions: this.navalExpeditions,
      tradeShips: this.tradeShips, warships: this.warships,
      missiles: this.missiles, mode: this.mode, winner: this.winner,
      randomState: this.random.state, nextAttackId: this.nextAttackId, nextNavalId: this.nextNavalId, nextBuildingId: this.nextBuildingId,
      nextTradeShipId: this.nextTradeShipId, nextWarshipId: this.nextWarshipId,
      nextMissileId: this.nextMissileId, nextEventId: this.nextEventId,
    };
    const raw = JSON.stringify(save);
    localStorage.setItem(SAVE_KEY, raw);
    this.lastSaveBytes = new Blob([raw]).size;
    this.lastSaveDurationMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
  }

  hasSave(): boolean {
    if (typeof localStorage === "undefined" || typeof localStorage.getItem !== "function") return false;
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    try {
      const save = JSON.parse(raw) as SaveGame;
      if (save.version === 2) return save.owner?.length === this.owner.length;
      if (save.version !== 3 || save.worldCellCount !== this.owner.length) return false;
      return decodeOwnerRuns(save.ownerRle, this.owner.length) !== null;
    } catch {
      return false;
    }
  }

  load(): boolean {
    if (typeof localStorage === "undefined" || typeof localStorage.getItem !== "function") return false;
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    try {
      const save = JSON.parse(raw) as SaveGame;
      let decodedOwner: Int16Array | null = null;
      if (save.version === 2 && save.owner?.length === this.owner.length) decodedOwner = Int16Array.from(save.owner);
      else if (save.version === 3 && save.worldCellCount === this.owner.length) {
        decodedOwner = decodeOwnerRuns(save.ownerRle, this.owner.length);
      }
      if (!decodedOwner) return false;
      this.config = save.config;
      this.tick = save.tick;
      this.owner.set(decodedOwner);
      for (let cell = 0; cell < this.owner.length; cell += 1) if (!isPlayableLand(cell, this.world)) this.owner[cell] = 0;
      this.falloutUntil.fill(0);
      if (save.version === 2 && save.falloutUntil?.length === this.falloutUntil.length) {
        this.falloutUntil.set(save.falloutUntil);
      } else {
        for (const [cell, remainingTicks] of save.fallout ?? []) {
          if (cell >= 0 && cell < this.falloutUntil.length && remainingTicks > 0) {
            this.falloutUntil[cell] = this.tick + remainingTicks;
          }
        }
      }
      this.activeFalloutCells.clear();
      for (const cell of this.world.landCells) if (this.falloutUntil[cell] > this.tick) this.activeFalloutCells.add(cell);
      this.pendingOwnerChanges.clear();
      this.ownershipRevision += 1;
      this.mapRevision += 1;
      this.frontierRevision = -1;
      this.nations.splice(0, this.nations.length, ...save.nations.map((nation) => ({
        ...nation,
        population: nation.alive ? Math.max(MIN_NATION_POPULATION, nation.population) : Math.max(0, nation.population),
        totalResearch: nation.totalResearch ?? nation.research,
        stats: {
          landCaptured: nation.stats?.landCaptured ?? 0,
          peakLand: nation.stats?.peakLand ?? nation.land,
          moneyEarned: nation.stats?.moneyEarned ?? 0,
          piracyStolen: nation.stats?.piracyStolen ?? 0,
          researchGenerated: nation.stats?.researchGenerated ?? nation.totalResearch ?? nation.research,
          warshipsBuilt: nation.stats?.warshipsBuilt ?? 0,
          tradeVoyages: nation.stats?.tradeVoyages ?? 0,
          nukesLaunched: nation.stats?.nukesLaunched ?? 0,
          missilesIntercepted: nation.stats?.missilesIntercepted ?? 0,
          capitalsCaptured: nation.stats?.capitalsCaptured ?? 0,
          buildingsCompleted: nation.stats?.buildingsCompleted ?? 0,
        },
      })));
      this.buildings.splice(0, this.buildings.length, ...save.buildings.map((building) => ({
        ...building,
        level: building.level ?? 1,
        queuedUpgrades: building.queuedUpgrades ?? 0,
        capitalPopulationGrantedOwner: building.capitalPopulationGrantedOwner ?? (building.type === "capital" && building.state === "completed" ? building.owner : undefined),
      })));
      this.attackFrontierSets.clear();
      this.attacks.splice(0, this.attacks.length, ...save.attacks.map((attack) => ({
        ...attack,
        frontCell: attack.frontCell ?? attack.targetCell,
        troops: attack.troops ?? Math.max(1, Math.floor((save.nations[attack.attacker - 1]?.population ?? 1) * attack.commitment)),
        initialTroops: attack.initialTroops ?? attack.troops,
        retreating: attack.retreating ?? false,
        capturedCells: attack.capturedCells ?? 0,
        sweep: attack.sweep ?? false,
        defendingTroops: attack.defendingTroops ?? 0,
        countered: attack.countered ?? false,
        lastCaptureTick: attack.lastCaptureTick ?? save.tick,
      })));
      this.navalExpeditions.splice(0, this.navalExpeditions.length, ...(save.navalExpeditions ?? []).map((fleet) => ({
        ...fleet, retreating: fleet.retreating ?? false, retreatStartTick: fleet.retreatStartTick ?? 0,
        retreatArrivalTick: fleet.retreatArrivalTick ?? 0, retreatStartProgress: fleet.retreatStartProgress ?? 0,
        routeKind: fleet.routeKind ?? "ocean",
      })));
      this.tradeShips.splice(0, this.tradeShips.length, ...(save.tradeShips ?? []));
      this.warships.splice(0, this.warships.length, ...(save.warships ?? []).map((ship) => ({ ...ship })));
      this.hydrateLegacyShipRoutes();
      this.missiles.splice(0, this.missiles.length, ...save.missiles.map((missile) => ({ ...missile })));
      this.mode = save.mode;
      this.winner = save.winner;
      this.random = new SeededRandom(save.randomState ?? (this.config.seed + this.tick));
      this.nextAttackId = save.nextAttackId ?? (Math.max(0, ...this.attacks.map((item) => item.id)) + 1);
      this.nextNavalId = save.nextNavalId ?? (Math.max(0, ...this.navalExpeditions.map((item) => item.id)) + 1);
      this.nextTradeShipId = save.nextTradeShipId ?? (Math.max(0, ...this.tradeShips.map((item) => item.id)) + 1);
      this.nextWarshipId = save.nextWarshipId ?? (Math.max(0, ...this.warships.map((item) => item.id)) + 1);
      this.nextBuildingId = save.nextBuildingId ?? (Math.max(0, ...this.buildings.map((item) => item.id)) + 1);
      this.nextMissileId = save.nextMissileId ?? (Math.max(0, ...this.missiles.map((item) => item.id)) + 1);
      this.nextEventId = save.nextEventId ?? (Math.max(0, ...this.events.map((item) => item.id)) + 1);
      this.autosaveTick = this.tick + 60 * TICKS_PER_SECOND;
      this.autosavePending = false;
      this.recalculateAllNations();
      this.markEncirclementDirty();
      this.recalculateEncirclements();
      this.addEvent("good", "Saved match restored.");
      return true;
    } catch {
      return false;
    }
  }
}
