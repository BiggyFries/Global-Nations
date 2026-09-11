import { type AttackFront, type WorldData } from "./types";
import { isPlayableLand, neighbors } from "./world";

export interface MutualBattleZone {
  nations: [number, number];
  fronts: number[];
  cells: number[];
}

/** Derived presentation only: never changes ownership, combat, or visibility rules. */
export function mutualBattleZones(attacks: readonly AttackFront[], owner: ArrayLike<number>, world: WorldData): MutualBattleZone[] {
  const directions = new Set<string>();
  for (const front of attacks) {
    if (front.active && !front.retreating && front.troops > 0 && front.defender > 0) directions.add(`${front.attacker}:${front.defender}`);
  }
  const pairs = new Map<string, { nations: [number, number]; fronts: number[]; cells: Set<number> }>();
  for (const front of attacks) {
    if (!front.active || front.retreating || front.troops <= 0 || !directions.has(`${front.defender}:${front.attacker}`)) continue;
    const nations: [number, number] = [Math.min(front.attacker, front.defender), Math.max(front.attacker, front.defender)];
    const key = nations.join(":");
    let zone = pairs.get(key);
    if (!zone) { zone = { nations, fronts: [], cells: new Set() }; pairs.set(key, zone); }
    zone.fronts.push(front.id);
    // A small, seam-aware patch around actual front positions, never an
    // entire nation's territory and never neutral land, rivers, or oceans.
    const near = new Set([front.frontCell, ...neighbors(front.frontCell, world)]);
    for (const cell of [...near]) for (const adjacent of neighbors(cell, world)) near.add(adjacent);
    for (const cell of near) {
      if (!nations.includes(owner[cell]) || !isPlayableLand(cell, world)) continue;
      if (neighbors(cell, world).some((adjacent) => owner[adjacent] !== owner[cell] && nations.includes(owner[adjacent]) && isPlayableLand(adjacent, world))) zone.cells.add(cell);
    }
  }
  return [...pairs.values()].filter((zone) => zone.cells.size > 0).map((zone) => ({ nations: zone.nations, fronts: zone.fronts, cells: [...zone.cells].sort((a, b) => a - b) }));
}
