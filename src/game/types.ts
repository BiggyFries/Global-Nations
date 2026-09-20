export const TICKS_PER_SECOND = 10;
// Combat still advances at 10 Hz for responsive fronts. Expensive strategic
// work and future server broadcasts are grouped into one-second heartbeats.
export const NETWORK_BROADCAST_TICKS = TICKS_PER_SECOND;
export const WORLD_WIDTH = 960;
export const WORLD_HEIGHT = 480;
export const EARTH_RADIUS_KM = 6371;

export enum TerrainKind {
  Ocean = 0,
  Open = 1,
  Desert = 2,
  Forest = 3,
  Tundra = 4,
  Mountain = 5,
  Snow = 6,
}

export type OwnerKind = "neutral" | "human" | "ai" | "tribe";
export type Difficulty = "beginner" | "standard" | "hard" | "expert" | "stress";
export type Personality =
  | "expansionist"
  | "defensive"
  | "trader"
  | "technologist"
  | "diplomat"
  | "militarist";
export type Era = "Ancient" | "Medieval" | "Industrial" | "Modern" | "Space";
export type BuildingState = "constructing" | "completed" | "damaged" | "repairing" | "upgrading";
export type BuildingType =
  | "capital"
  | "city"
  | "fortress"
  | "port"
  | "university"
  | "market"
  | "silo"
  | "sam"
  | "archive"
  | "exchange"
  | "command"
  | "gardens"
  | "mars";
export type MissileKind = "atomic" | "hydrogen" | "mirv" | "warhead" | "interceptor";
export type EncirclementState = "candidate" | "active";

export interface RiverRoute {
  id: number;
  name: string;
  rank: number;
  cells: number[];
}

export interface WorldData {
  width: number;
  height: number;
  terrain: Uint8Array;
  elevation: Uint8Array;
  landCells: number[];
  riverMask?: Uint8Array;
  rivers?: RiverRoute[];
  visualWidth?: number;
  visualHeight?: number;
  visualTerrain?: Uint8Array;
  visualElevation?: Uint8Array;
  visualRiverMask?: Uint8Array;
}

export interface Nation {
  id: number;
  name: string;
  kind: OwnerKind;
  color: string;
  emblem: string;
  capital: number;
  population: number;
  maxPopulation: number;
  money: number;
  research: number;
  totalResearch: number;
  era: Era;
  techs: string[];
  generalXp: number;
  generalLevel: number;
  personality: Personality;
  difficulty: Difficulty;
  land: number;
  alive: boolean;
  disconnected: boolean;
  aiNextTick: number;
  attackCooldown: number;
  allies: number[];
  tradePartners: number[];
  marsProgress: number;
  eraUpgradeTarget?: Era;
  eraUpgradeStartedTick?: number;
  eraUpgradeCompleteTick?: number;
  stats: NationStats;
}

export interface NationStats {
  landCaptured: number;
  peakLand: number;
  moneyEarned: number;
  piracyStolen: number;
  researchGenerated: number;
  warshipsBuilt: number;
  tradeVoyages: number;
  nukesLaunched: number;
  missilesIntercepted: number;
  capitalsCaptured: number;
  buildingsCompleted: number;
}

export interface AttackFront {
  id: number;
  attacker: number;
  defender: number;
  targetCell: number;
  frontCell: number;
  commitment: number;
  initialTroops: number;
  troops: number;
  startedTick: number;
  /** Tick of the last captured cell, also used for visual feedback. */
  lastCaptureTick?: number;
  /** Ordered, local edge frontier. Persisted so saves resume the same wave. */
  frontierCells?: number[];
  frontierHead?: number;
  lastTickFraction?: number;
  active: boolean;
  retreating: boolean;
  capturedCells: number;
  sweep?: boolean;
  defendingTroops?: number;
  countered?: boolean;
}

export interface NavalExpedition {
  id: number;
  owner: number;
  sourceCell: number;
  targetCell: number;
  commitment: number;
  committedPopulation: number;
  launchTick: number;
  arrivalTick: number;
  active: boolean;
  resolved: boolean;
  retreating: boolean;
  retreatStartTick: number;
  retreatArrivalTick: number;
  retreatStartProgress: number;
  routeKind?: "ocean" | "river";
  routeCells?: number[];
  riverName?: string;
}

export interface TradeShip {
  id: number;
  owner: number;
  partner: number;
  sourcePort: number;
  targetPort: number;
  sourceCell: number;
  targetCell: number;
  launchTick: number;
  arrivalTick: number;
  cargo: number;
  active: boolean;
  piratedBy?: number;
  routeCells?: number[];
}

export interface Warship {
  id: number;
  owner: number;
  portId: number;
  cell: number;
  health: number;
  maxHealth: number;
  state: "patrol" | "moving" | "engaging" | "repairing";
  targetType?: "transport" | "warship" | "trade";
  targetId?: number;
  lastFireTick: number;
  active: boolean;
  sourceCell?: number;
  targetCell?: number;
  moveStartTick?: number;
  moveArrivalTick?: number;
  routeCells?: number[];
}

export interface Building {
  id: number;
  type: BuildingType;
  owner: number;
  cell: number;
  state: BuildingState;
  progress: number;
  buildTicks: number;
  integrity: number;
  level: number;
  wonder: boolean;
  cooldownUntil: number;
  queuedUpgrades?: number;
  capitalPopulationGrantedOwner?: number;
}

export interface Missile {
  id: number;
  kind: MissileKind;
  owner: number;
  sourceBuilding: number;
  sourceCell: number;
  targetCell: number;
  launchTick: number;
  impactTick: number;
  splitTick: number;
  intercepted: boolean;
  resolved: boolean;
  targetMissile?: number;
  interceptedTick?: number;
  airburstUntilTick?: number;
}

export interface EncirclementStatus {
  key: string;
  owner: number;
  surrounder: number;
  cells: number[];
  representativeCell: number;
  state: EncirclementState;
  candidateSinceTick: number;
  activationTick: number;
  suppliedByPort: boolean;
  defenseMultiplier: number;
}

export interface GameEvent {
  id: number;
  tick: number;
  tone: "info" | "good" | "warn" | "danger";
  message: string;
  feed?: "combat" | "alliance" | "chat" | "strategic";
  cell?: number;
}

export interface NetworkFrame {
  tick: number;
  mapRevision: number;
  ownerDeltas: Array<[cell: number, owner: number]>;
  nations: Array<[
    id: number,
    population: number,
    money: number,
    research: number,
    totalResearch: number,
    land: number,
    eraIndex: number,
  ]>;
  attacks: Array<[id: number, attacker: number, defender: number, frontCell: number, troops: number, defendingTroops: number]>;
  naval: Array<[id: number, owner: number, sourceCell: number, targetCell: number, population: number, arrivalTick: number, routeKind: 0 | 1]>;
  missiles: Array<[id: number, kind: MissileKind, owner: number, targetCell: number, launchTick: number, impactTick: number]>;
}

export interface GameConfig {
  seed: number;
  aiCount: number;
  tribeCount: number;
  difficulty: Difficulty;
  tutorial: boolean;
  playerName: string;
  playerColor: string;
  playerFlag?: string;
  devMode: boolean;
}

export type GameCommand =
  | { type: "reserve_spawn"; cell: number }
  | { type: "confirm_spawn" }
  | { type: "attack"; cell: number; commitment: number }
  | { type: "attack_all"; cell: number; commitment: number }
  | { type: "naval_attack"; cell: number; commitment: number }
  | { type: "stop_attacks" }
  | { type: "retreat_attack"; attackId: number }
  | { type: "defend_attack"; attackId: number; commitment: number }
  | { type: "retreat_fleet"; expeditionId: number }
  | { type: "build_warship"; portId: number }
  | { type: "move_warship"; warshipId: number; cell: number }
  | { type: "build"; cell: number; building: BuildingType }
  | { type: "upgrade_building"; buildingId: number }
  | { type: "repair"; buildingId: number }
  | { type: "research"; techId: string }
  | { type: "upgrade_era" }
  | { type: "launch"; cell: number; missile: Exclude<MissileKind, "interceptor" | "warhead"> }
  | { type: "diplomacy"; nationId: number; action: "alliance" | "trade" | "betray" | "stop_trade" | "break" }
  | { type: "start_mars"; cell: number }
  | { type: "dev_resources" }
  | { type: "dev_era" };

export interface GameSummary {
  mode: "menu" | "spawn" | "playing" | "victory" | "defeat";
  tick: number;
  speed: number;
  paused: boolean;
  playerId: number;
  selectedCell: number;
  selectedNation: number;
  player?: Nation;
  nations: Nation[];
  buildings: Building[];
  attacks: AttackFront[];
  navalExpeditions: NavalExpedition[];
  tradeShips: TradeShip[];
  warships: Warship[];
  missiles: Missile[];
  encirclements: EncirclementStatus[];
  events: GameEvent[];
  falloutCells: number[];
  winner?: number;
  spawnSeconds?: number;
}

export interface SaveGame {
  version: 2 | 3;
  config: GameConfig;
  tick: number;
  worldCellCount?: number;
  owner?: number[];
  ownerRle?: number[];
  falloutUntil?: number[];
  fallout?: Array<[cell: number, remainingTicks: number]>;
  nations: Nation[];
  buildings: Building[];
  attacks: AttackFront[];
  navalExpeditions?: NavalExpedition[];
  tradeShips?: TradeShip[];
  warships?: Warship[];
  missiles: Missile[];
  mode: GameSummary["mode"];
  winner?: number;
  randomState?: number;
  nextAttackId?: number;
  nextNavalId?: number;
  nextTradeShipId?: number;
  nextWarshipId?: number;
  nextBuildingId?: number;
  nextMissileId?: number;
  nextEventId?: number;
}
