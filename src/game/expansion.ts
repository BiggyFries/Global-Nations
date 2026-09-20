import { TerrainKind } from "./types";

// Independently expressed rate mathematics, verified against OpenFront's
// Config.attackLogic at bb8af015b515b3b717bd4d901074c5f4c16641cb (2026-09-20).
// No upstream execution, assets, or UI are included. See docs/expansion.md.
export const EXPANSION_REFERENCE = "bb8af015b515b3b717bd4d901074c5f4c16641cb";

export interface ExpansionRateInput {
  terrain: TerrainKind;
  force: number;
  frontWidth: number;
  attackerLand: number;
  defender: { population: number; land: number; fortress?: boolean; traitor?: boolean } | null;
  falloutRatio?: number;
}

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

function territoryFactor(land: number, depth: number): number {
  const size = (Math.max(0, land) / 300_000) ** 2.5;
  return 1 - depth * size / (1 + size);
}

/** Share of one 100 ms tick consumed by a cell. A positive budget may take
 * its final cell even when that cell costs more than the remaining budget. */
export function expansionTickFraction(input: ExpansionRateInput): number {
  const terrainCost = input.terrain === TerrainKind.Mountain || input.terrain === TerrainKind.Snow
    ? 25 : input.terrain === TerrainKind.Open ? 16.5 : 20;
  const width = Math.max(1, input.frontWidth);
  const force = Math.max(1, input.force);
  const radiation = input.falloutRatio === undefined ? 1 : 5 - 2 * clamp(input.falloutRatio, 0, 1);
  const cellCost = terrainCost * radiation * (input.defender?.fortress ? 3 : 1);
  if (!input.defender) return clamp(2000 * cellCost / force, 5, 100) / (2 * width);
  const ratio = Math.max(0, input.defender.population) / force;
  const opposition = clamp(ratio, 0.82, 7.5) * clamp(ratio / 20, 1, 50);
  return cellCost * opposition / (8.55 * width)
    * territoryFactor(input.attackerLand, 0.73)
    * territoryFactor(input.defender.land, 0.3)
    * (input.defender.traitor ? 0.8 : 1);
}
