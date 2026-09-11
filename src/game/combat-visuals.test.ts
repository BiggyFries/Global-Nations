import { describe, expect, it } from "vitest";
import { mutualBattleZones } from "./combat-visuals";
import { type AttackFront, TerrainKind, type WorldData } from "./types";

function fixture() {
  const world: WorldData = { width: 16, height: 8, terrain: new Uint8Array(128).fill(TerrainKind.Open), elevation: new Uint8Array(128), landCells: Array.from({ length: 128 }, (_, i) => i) };
  const owner = new Int16Array(128);
  for (let cell = 0; cell < 128; cell++) owner[cell] = cell % 16 < 8 ? 1 : 2;
  const front = (id: number, attacker: number, defender: number, cell: number): AttackFront => ({ id, attacker, defender, targetCell: cell, frontCell: cell, commitment: 0.2, initialTroops: 2000, troops: 2000, startedTick: 0, active: true, retreating: false, capturedCells: 0 });
  const attacks = [front(1, 1, 2, 56), front(2, 2, 1, 55)];
  return { world, owner, attacks };
}

describe("reciprocal attack presentation", () => {
  it("mixes only local shared-border cells and preserves actual ownership", () => {
    const { world, owner, attacks } = fixture();
    const before = owner.slice();
    expect(mutualBattleZones([attacks[0]], owner, world)).toEqual([]);
    const [zone] = mutualBattleZones(attacks, owner, world);
    expect(zone.nations).toEqual([1, 2]);
    expect(zone.fronts).toEqual([1, 2]);
    expect(zone.cells).toContain(55);
    expect(zone.cells).toContain(56);
    expect(zone.cells).not.toContain(51);
    expect(zone.cells.length).toBeLessThan(20);
    expect(owner).toEqual(before);
    attacks[1].active = false;
    expect(mutualBattleZones(attacks, owner, world)).toEqual([]);
    attacks[1].active = true;
    attacks[1].retreating = true;
    expect(mutualBattleZones(attacks, owner, world)).toEqual([]);
  });

  it("does not paint rivers, neutral land, or unrelated nations and handles longitude seams", () => {
    const { world, owner, attacks } = fixture();
    world.terrain[56] = TerrainKind.Ocean;
    owner[40] = 0;
    owner[72] = 3;
    expect(mutualBattleZones(attacks, owner, world)[0].cells).not.toContain(56);
    expect(mutualBattleZones(attacks, owner, world)[0].cells).not.toContain(40);
    expect(mutualBattleZones(attacks, owner, world)[0].cells).not.toContain(72);
    attacks[0].frontCell = 63;
    attacks[1].frontCell = 48;
    const [zone] = mutualBattleZones(attacks, owner, world);
    expect(zone.cells).toContain(63);
    expect(zone.cells).toContain(48);
  });
});
