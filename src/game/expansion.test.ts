import { describe, expect, it } from "vitest";
import { expansionTickFraction } from "./expansion";
import { TerrainKind } from "./types";

describe("OpenFront expansion-rate numeric parity", () => {
  // Numeric reference observations from pinned upstream golden tests, not
  // a second implementation of our own formula masquerading as an oracle.
  it.each([
    [1000, 1000, 1, 1.92755], [1000, 1000, 100, 0.0192755],
    [1000, 100000, 10, 0.158059], [100000, 1000, 100, 0.72283],
    [100000, 100000, 1000, 0.00192755], [10000000, 1000, 1, 722.83],
    [10000000, 100000, 10, 7.2283],
  ])("matches reserve=%s force=%s width=%s", (population, force, frontWidth, expected) => {
    const actual = expansionTickFraction({ terrain: TerrainKind.Open, attackerLand: 20000,
      force, frontWidth, defender: { population, land: 20000 } });
    expect(Number(actual.toPrecision(6))).toBe(expected);
  });

  it.each([
    [100, 100, 0.5], [1000, 100, 0.165], [10000, 100, 0.025],
    [100000, 1, 2.5], [100000, 10, 0.25], [100000, 1000, 0.0025],
  ])("matches neutral force=%s width=%s", (force, frontWidth, expected) => {
    expect(expansionTickFraction({ terrain: TerrainKind.Open, attackerLand: 1000,
      force, frontWidth, defender: null })).toBeCloseTo(expected, 12);
  });

  it("applies terrain, posts, fallout and territory-size rate modifiers", () => {
    const base = { terrain: TerrainKind.Open, force: 100000, frontWidth: 100, attackerLand: 20000,
      defender: { population: 100000, land: 20000 } };
    const normal = expansionTickFraction(base);
    expect(expansionTickFraction({ ...base, terrain: TerrainKind.Desert }) / normal).toBeCloseTo(20 / 16.5, 12);
    expect(expansionTickFraction({ ...base, terrain: TerrainKind.Mountain }) / normal).toBeCloseTo(25 / 16.5, 12);
    expect(expansionTickFraction({ ...base, defender: { ...base.defender, fortress: true } }) / normal).toBeCloseTo(3, 12);
    expect(expansionTickFraction({ ...base, falloutRatio: 0.5 }) / normal).toBeCloseTo(4, 12);
    expect(expansionTickFraction({ ...base, defender: { ...base.defender, traitor: true } }) / normal).toBeCloseTo(0.8, 12);
    expect(expansionTickFraction({ ...base, attackerLand: 300000 }) / normal).toBeCloseTo(0.635 / (1 - 0.73 * (20000 / 300000) ** 2.5 / (1 + (20000 / 300000) ** 2.5)), 12);
  });
});
