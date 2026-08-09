import type { BuildingType, Era, Personality } from "./types";
import { TerrainKind } from "./types";

export const TERRAIN_INFO: Record<TerrainKind, { name: string; color: string; attackLoss: number; capacity: number }> = {
  [TerrainKind.Ocean]: { name: "Ocean", color: "#052d4a", attackLoss: 1, capacity: 0 },
  [TerrainKind.Open]: { name: "Grassland", color: "#82a95b", attackLoss: 1, capacity: 10 },
  [TerrainKind.Desert]: { name: "Desert", color: "#d8bb56", attackLoss: 1.5, capacity: 5 },
  // Reserved values keep old saves readable. New worlds normalize these legacy
  // classes to Grassland and Snow and never expose them as active terrain.
  [TerrainKind.Forest]: { name: "Grassland", color: "#82a95b", attackLoss: 1, capacity: 10 },
  [TerrainKind.Tundra]: { name: "Snow / Ice", color: "#e7f1f2", attackLoss: 5, capacity: 1 },
  [TerrainKind.Mountain]: { name: "Mountain", color: "#756a50", attackLoss: 2.5, capacity: 3 },
  [TerrainKind.Snow]: { name: "Snow / Ice", color: "#e7f1f2", attackLoss: 5, capacity: 1 },
};

export const ERA_ORDER: Era[] = ["Ancient", "Medieval", "Industrial", "Modern", "Space"];
export const ERA_UPGRADE_COST = [0, 150, 300, 650, 900];
export const ERA_UPGRADE_SECONDS = [0, 60, 70, 85, 100];

export interface TechDefinition {
  id: string;
  name: string;
  era: Era;
  cost: number;
  description: string;
}

const eraTechs: Record<Era, Array<[string, string]>> = {
  Ancient: [
    ["Agriculture", "+12% population capacity"],
    ["Writing", "+15% research generation"],
    ["Bronze Drill", "+10% attack strength"],
    ["Roads", "Faster territorial expansion"],
    ["Coinage", "+12% tax income"],
    ["Navigation", "Prepares coastal trade"],
  ],
  Medieval: [
    ["Feudal Levies", "+15% defensive population"],
    ["Stoneworks", "Unlocks stronger Fortresses"],
    ["Deep Keels", "Improves Port trade"],
    ["Guilds", "+15% Market income"],
    ["Universities", "Unlocks Universities"],
    ["Logistics", "Reduces difficult terrain losses"],
  ],
  Industrial: [
    ["Steam Power", "Faster construction"],
    ["Mass Production", "Cheaper ordinary buildings"],
    ["Public Health", "+18% population growth"],
    ["Telegraphy", "Faster AI and diplomacy response"],
    ["Modern Finance", "+20% trade income"],
    ["General Staff", "+20% general XP"],
  ],
  Modern: [
    ["Strategic Rocketry", "Unlocks Missile Silos and atomic weapons"],
    ["Integrated Air Defense", "Unlocks SAM Batteries"],
    ["Combined Arms", "+18% combat strength"],
    ["Computing", "+22% research generation"],
    ["Global Markets", "+22% income"],
    ["Cold Weather Gear", "Halves snow penalty improvement"],
  ],
  Space: [
    ["Advanced Ballistics", "Global-range Strategic Silos"],
    ["Thermonuclear Engineering", "Unlocks hydrogen weapons"],
    ["Multiple Reentry Systems", "Unlocks MIRVs"],
    ["Planetary Defense Network", "Upgrades SAM defense"],
    ["Orbital Science", "+30% research generation"],
    ["Mars Habitation", "Unlocks the Mars Base victory project"],
  ],
};

export const TECHS: TechDefinition[] = ERA_ORDER.flatMap((era, eraIndex) =>
  eraTechs[era].map(([name, description], index) => ({
    id: `${era.toLowerCase()}-${index}`,
    name,
    era,
    // Combined with Era-transition costs and normal research growth, three
    // discoveries plus the transition land near a five-minute cadence.
    cost: [130, 220, 400, 550, 760][eraIndex] + index * 10,
    description,
  })),
);

export interface BuildingDefinition {
  type: BuildingType;
  name: string;
  icon: string;
  cost: number;
  buildSeconds: number;
  era: Era;
  limit: number;
  wonder?: boolean;
  coastal?: boolean;
  description: string;
}

export const BUILDINGS: Record<BuildingType, BuildingDefinition> = {
  capital: { type: "capital", name: "Capital", icon: "♜", cost: 0, buildSeconds: 0, era: "Ancient", limit: 1, description: "The physical heart and founding point of a nation." },
  city: { type: "city", name: "City", icon: "◆", cost: 650, buildSeconds: 45, era: "Ancient", limit: 5, description: "Raises population capacity and growth." },
  fortress: { type: "fortress", name: "Fortress", icon: "⬟", cost: 900, buildSeconds: 60, era: "Medieval", limit: 5, description: "Adds strong local defense." },
  port: { type: "port", name: "Port", icon: "⚓", cost: 800, buildSeconds: 60, era: "Medieval", limit: 5, coastal: true, description: "Creates trade from coasts or navigable rivers." },
  university: { type: "university", name: "University", icon: "▥", cost: 1200, buildSeconds: 75, era: "Industrial", limit: 5, description: "Increases research output." },
  market: { type: "market", name: "Market", icon: "◇", cost: 700, buildSeconds: 40, era: "Industrial", limit: 5, description: "Improves tax and trade income." },
  silo: { type: "silo", name: "Missile Silo", icon: "▲", cost: 4200, buildSeconds: 120, era: "Modern", limit: 5, description: "Launches expensive strategic missiles." },
  sam: { type: "sam", name: "SAM Battery", icon: "⌁", cost: 2600, buildSeconds: 90, era: "Modern", limit: 5, description: "Automatically intercepts incoming missiles." },
  archive: { type: "archive", name: "Archive of Ages", icon: "▤", cost: 5000, buildSeconds: 180, era: "Medieval", limit: 1, wonder: true, description: "+20% national research." },
  exchange: { type: "exchange", name: "Grand Exchange", icon: "◈", cost: 5500, buildSeconds: 180, era: "Industrial", limit: 1, wonder: true, description: "+20% national income." },
  command: { type: "command", name: "Hall of Command", icon: "✦", cost: 6000, buildSeconds: 180, era: "Modern", limit: 1, wonder: true, description: "+20% general XP and defense." },
  gardens: { type: "gardens", name: "Gardens of Humanity", icon: "✿", cost: 5000, buildSeconds: 180, era: "Medieval", limit: 1, wonder: true, description: "+15% population capacity and growth." },
  mars: { type: "mars", name: "Mars Base Project", icon: "◉", cost: 18000, buildSeconds: 300, era: "Space", limit: 1, description: "Complete to win through science." },
};

export const MAX_BUILDING_LEVEL = 100;

export function buildingUpgradeCost(type: BuildingType, _currentLevel: number): number {
  return BUILDINGS[type].cost;
}

export function buildingUpgradeSeconds(type: BuildingType, _currentLevel: number): number {
  return Math.max(8, Math.round(BUILDINGS[type].buildSeconds * 0.35));
}

export const NATION_COLORS = [
  "#48a8ff", "#ff596d", "#f9c74f", "#43d17a", "#af75ff", "#ff8c42", "#24d6d1", "#f15bb5",
  "#90be6d", "#577590", "#e76f51", "#00b4d8", "#b8de6f", "#d45d79", "#8ecae6", "#ffd166",
  "#06d6a0", "#ef476f", "#a8dadc", "#c77dff", "#f4a261", "#2a9d8f", "#e9c46a", "#7bdff2",
];

// Flags are visual identities rather than claims about a nation's real-world
// location. The player chooses one; deterministic AI assignment keeps every
// full nation recognizable even when several colors are close together.
export const NATION_FLAGS = [
  "🇺🇸", "🇨🇦", "🇲🇽", "🇧🇷", "🇦🇷", "🇨🇱", "🇬🇧", "🇫🇷", "🇩🇪", "🇮🇹",
  "🇪🇸", "🇵🇹", "🇳🇴", "🇸🇪", "🇫🇮", "🇵🇱", "🇺🇦", "🇬🇷", "🇹🇷", "🇪🇬",
  "🇳🇬", "🇰🇪", "🇿🇦", "🇪🇹", "🇲🇦", "🇮🇳", "🇵🇰", "🇨🇳", "🇯🇵", "🇰🇷",
  "🇮🇩", "🇵🇭", "🇻🇳", "🇹🇭", "🇦🇺", "🇳🇿", "🇸🇦", "🇮🇷", "🇮🇶", "🇰🇿",
  "🇲🇳", "🇸🇬", "🇲🇾", "🇵🇪", "🇨🇴", "🇻🇪", "🇨🇺", "🇮🇸", "🇨🇭", "🇦🇹",
  "🇧🇪", "🇳🇱", "🇮🇪", "🇨🇿", "🇷🇴", "🇧🇬", "🇭🇺", "🇭🇷", "🇷🇸", "🇬🇪",
  "🇦🇲", "🇦🇿", "🇮🇱", "🇯🇴", "🇦🇪", "🇶🇦", "🇧🇩", "🇳🇵", "🇱🇰", "🇲🇲",
  "🇰🇭", "🇱🇦", "🇹🇼", "🇭🇰", "🇺🇿", "🇹🇲", "🇬🇭", "🇸🇳", "🇹🇿", "🇺🇬",
  "🇨🇩", "🇦🇴", "🇿🇲", "🇿🇼", "🇲🇿", "🇲🇬", "🇩🇿", "🇹🇳", "🇸🇩", "🇸🇸",
  "🇺🇾", "🇵🇾", "🇧🇴", "🇪🇨", "🇬🇹", "🇨🇷", "🇵🇦", "🇩🇴", "🇯🇲", "🇧🇸",
];

export const NATION_NAMES = [
  "Aurelia", "Boreal Union", "Caspian Republic", "Dawn Coast", "Emerald Compact", "Free Meridian",
  "Golden Steppe", "Highland Accord", "Indigo League", "Juniper State", "Kestrel Republic", "Lumen Pact",
  "Mariner Union", "Northstar", "Orchid Federation", "Prairie Council", "Quartz Dominion", "River Crown",
  "Solace", "Tide Confederacy", "Umber Realm", "Verdant Assembly", "Westreach", "Zenith Coalition",
  "Ardent Isles", "Blue Mesa", "Copper Vale", "Delta Republic", "Everfrost", "Frontier League",
  "Granite Union", "Harbor Commonwealth", "Ironwood", "Jade Peninsula", "Keystone", "Longwater",
];

export const TRIBE_NAMES = [
  "Ash Clan", "Birch Tribe", "Cedar Folk", "Dune Clan", "Elk Tribe", "Fen People", "Grove Clan",
  "Hill Tribe", "Ibis Folk", "Juniper Clan", "Kite Tribe", "Lake People", "Moss Clan", "Nomad Tribe",
  "Oak Folk", "Pine Clan", "Reed Tribe", "Stone People", "Thorn Clan", "Vale Tribe", "Willow Folk",
];

export const EMBLEMS = ["✦", "◆", "◈", "▲", "⬟", "☀", "✧", "◉", "♜", "⚑", "❖", "✿"];
export const PERSONALITIES: Personality[] = ["expansionist", "defensive", "trader", "technologist", "diplomat", "militarist"];
