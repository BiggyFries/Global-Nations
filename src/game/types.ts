export const TICKS_PER_SECOND = 10;
export const WORLD_WIDTH = 480;
export const WORLD_HEIGHT = 240;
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
export type BuildingState = "constructing" | "completed" | "damaged" | "repairing";
export type BuildingType =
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

export interface WorldData {
  width: number;
  height: number;
  terrain: Uint8Array;
  elevation: Uint8Array;
  landCells: number[];
  visualWidth?: number;
  visualHeight?: number;
  visualTerrain?: Uint8Array;
  visualElevation?: Uint8Array;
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
}

export interface AttackFront {
  id: number;
  attacker: number;
  defender: number;
  targetCell: number;
  frontCell: number;
  commitment: number;
  troops: number;
  startedTick: number;
  active: boolean;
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
}

export interface GameConfig {
  seed: number;
  aiCount: number;
  tribeCount: number;
  difficulty: Difficulty;
  tutorial: boolean;
  playerName: string;
  playerColor: string;
  devMode: boolean;
}

export type GameCommand =
  | { type: "reserve_spawn"; cell: number }
  | { type: "confirm_spawn" }
  | { type: "attack"; cell: number; commitment: number }
  | { type: "naval_attack"; cell: number; commitment: number }
  | { type: "stop_attacks" }
  | { type: "build"; cell: number; building: BuildingType }
  | { type: "repair"; buildingId: number }
  | { type: "research"; techId: string }
  | { type: "launch"; cell: number; missile: Exclude<MissileKind, "interceptor" | "warhead"> }
  | { type: "diplomacy"; nationId: number; action: "alliance" | "trade" | "break" }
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
  missiles: Missile[];
  encirclements: EncirclementStatus[];
  events: GameEvent[];
  falloutCells: number[];
  winner?: number;
  spawnSeconds?: number;
}

export interface SaveGame {
  version: 1;
  config: GameConfig;
  tick: number;
  owner: number[];
  falloutUntil: number[];
  nations: Nation[];
  buildings: Building[];
  attacks: AttackFront[];
  navalExpeditions?: NavalExpedition[];
  missiles: Missile[];
  mode: GameSummary["mode"];
  winner?: number;
  randomState?: number;
  nextAttackId?: number;
  nextNavalId?: number;
  nextBuildingId?: number;
  nextMissileId?: number;
  nextEventId?: number;
}
