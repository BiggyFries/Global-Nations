import { describe, expect, it } from "vitest";
import { buildingModel, shipModel } from "./models";
import { BUILDINGS } from "./data";
import type { BuildingType } from "./types";

describe("bounded instanced models", () => {
  it("gives every structure a finite, multi-material mesh within the detail budget", () => {
    for (const type of Object.keys(BUILDINGS) as BuildingType[]) {
      const model = buildingModel(type);
      const positions = model.getAttribute("position");
      expect(positions.count / 3, type).toBeLessThan(3000);
      expect(positions.count, type).toBeGreaterThan(100);
      expect([...positions.array].every(Number.isFinite), type).toBe(true);
      expect(model.getAttribute("color").count, type).toBe(positions.count);
      expect(model.boundingBox!.min.y, type).toBeGreaterThanOrEqual(-0.00001);
      expect(model.boundingBox!.max.x - model.boundingBox!.min.x, type).toBeLessThan(0.04);
      model.dispose();
    }
  });

  it("gives all three ship roles detailed hulls with a forward bow and bounded vertices", () => {
    for (const type of ["fleet", "trade", "warship"] as const) {
      const model = shipModel(type);
      expect(model.getAttribute("position").count / 3).toBeLessThan(2000);
      expect(model.getAttribute("color").count).toBe(model.getAttribute("position").count);
      expect(model.boundingBox!.max.z).toBeGreaterThan(Math.abs(model.boundingBox!.min.z));
      expect(model.boundingBox!.min.y).toBeGreaterThanOrEqual(-0.00001);
      model.dispose();
    }
  });
});
