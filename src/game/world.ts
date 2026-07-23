import { feature } from "topojson-client";
import atlas from "world-atlas/land-50m.json";
import { TerrainKind, WORLD_HEIGHT, WORLD_WIDTH, type WorldData } from "./types";

const VISUAL_WIDTH = 1920;
const VISUAL_HEIGHT = 960;
// Forest climate data remains available in TerrainKind/TERRAIN_INFO for a future
// biome pass. The current prototype intentionally renders those regions as open land.
const FORESTS_ENABLED = false;

type Geometry = { type: "Polygon" | "MultiPolygon"; coordinates: number[][][] | number[][][][] };

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x + seed * 101, 374761393) ^ Math.imul(y + seed * 37, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x: number, y: number, scale: number, seed: number): number {
  const sx = x / scale;
  const sy = y / scale;
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const tx = (sx - x0) ** 2 * (3 - 2 * (sx - x0));
  const ty = (sy - y0) ** 2 * (3 - 2 * (sy - y0));
  const top = hash2(x0, y0, seed) * (1 - tx) + hash2(x0 + 1, y0, seed) * tx;
  const bottom = hash2(x0, y0 + 1, seed) * (1 - tx) + hash2(x0 + 1, y0 + 1, seed) * tx;
  return top * (1 - ty) + bottom * ty;
}

function smoothNoise(x: number, y: number, seed: number): number {
  const a = valueNoise(x, y, 7, seed);
  const b = valueNoise(x, y, 29, seed + 11);
  const c = valueNoise(x, y, 91, seed + 23);
  return a * 0.46 + b * 0.34 + c * 0.2;
}

function softBand(value: number, minimum: number, maximum: number, feather: number): number {
  return Math.max(0, Math.min(1, Math.min((value - minimum) / feather, (maximum - value) / feather)));
}

function regionalElevation(lon: number, lat: number): number {
  const andesCenter = -73 + Math.max(-2, Math.min(2, lat * 0.035));
  const andes = softBand(lat, -57, 13, 8) * Math.max(0, 1 - Math.abs(lon - andesCenter) / 7);
  const rockies = softBand(lat, 25, 69, 9) * Math.max(0, 1 - Math.abs(lon - (-114 + (lat - 45) * -0.13)) / 12);
  const himalaya = softBand(lon, 63, 108, 10) * softBand(lat, 23, 41, 6);
  const centralAsia = softBand(lon, 38, 92, 12) * softBand(lat, 33, 52, 7) * 0.72;
  const alps = softBand(lon, -5, 30, 8) * softBand(lat, 38, 50, 5) * 0.62;
  const eastAfrica = softBand(lon, 25, 44, 6) * softBand(lat, -18, 18, 7) * 0.58;
  const australia = softBand(lon, 138, 154, 6) * softBand(lat, -43, -12, 8) * 0.22;
  const scandinavia = softBand(lon, 3, 31, 8) * softBand(lat, 57, 72, 6) * 0.5;
  const japan = softBand(lon, 128, 147, 5) * softBand(lat, 28, 47, 6) * 0.46;
  return Math.max(andes, rockies, himalaya, centralAsia, alps, eastAfrica, australia, scandinavia, japan);
}

function geographicDryness(lon: number, lat: number, noise: number): number {
  let dry = softBand(Math.abs(lat), 12, 42, 10) * 0.3;
  dry += softBand(lon, -27, 43, 15) * softBand(lat, 8, 39, 10) * 0.72;
  dry += softBand(lon, 28, 69, 11) * softBand(lat, 7, 38, 10) * 0.64;
  dry += softBand(lon, 104, 155, 13) * softBand(lat, -41, -12, 10) * 0.68;
  dry += softBand(lon, 41, 119, 17) * softBand(lat, 29, 55, 9) * 0.45;
  dry += softBand(lon, -131, -96, 10) * softBand(lat, 19, 44, 9) * 0.4;
  dry += softBand(lon, -84, -63, 6) * softBand(lat, -36, -12, 8) * 0.5;
  dry += softBand(lon, 6, 37, 9) * softBand(lat, -36, -12, 8) * 0.42;
  return Math.max(0, Math.min(1, dry + noise * 0.22));
}

function classifyTerrain(lon: number, lat: number, noise: number, moisture: number, elevation: number): TerrainKind {
  const absLat = Math.abs(lat);
  if (absLat > 76 || (absLat > 67 && elevation > 0.42)) return TerrainKind.Snow;
  if (elevation > 0.64) return TerrainKind.Mountain;
  if (absLat > 59) return TerrainKind.Tundra;
  const dry = geographicDryness(lon, lat, 1 - moisture);
  if (dry > 0.66 && elevation < 0.58) return TerrainKind.Desert;
  const tropicalWet = Math.max(0, 1 - absLat / 25) * moisture;
  const amazon = softBand(lon, -86, -37, 12) * softBand(lat, -26, 13, 10);
  const congo = softBand(lon, 4, 38, 10) * softBand(lat, -17, 13, 8);
  const southeastAsia = softBand(lon, 84, 157, 16) * softBand(lat, -18, 31, 12);
  const rainforestBias = Math.max(amazon, congo, southeastAsia, tropicalWet);
  if (FORESTS_ENABLED && (rainforestBias > 0.28 || (absLat < 58 && moisture + noise > 0.92))) return TerrainKind.Forest;
  return TerrainKind.Open;
}

function drawRing(ctx: CanvasRenderingContext2D, ring: number[][], width: number, height: number, offset: number): void {
  if (ring.length === 0) return;
  let previousX = ((ring[0][0] + 180) / 360) * width;
  ctx.moveTo(previousX + offset, ((90 - ring[0][1]) / 180) * height);
  for (let i = 1; i < ring.length; i += 1) {
    let x = ((ring[i][0] + 180) / 360) * width;
    while (x - previousX > width / 2) x -= width;
    while (x - previousX < -width / 2) x += width;
    ctx.lineTo(x + offset, ((90 - ring[i][1]) / 180) * height);
    previousX = x;
  }
  ctx.closePath();
}

function drawPolygon(ctx: CanvasRenderingContext2D, polygon: number[][][], width: number, height: number): void {
  for (const offset of [-width, 0, width]) {
    ctx.beginPath();
    for (const ring of polygon) drawRing(ctx, ring, width, height, offset);
    ctx.fill("evenodd");
  }
}

export function createWorld(seed = 42): WorldData {
  const canvas = document.createElement("canvas");
  canvas.width = VISUAL_WIDTH;
  canvas.height = VISUAL_HEIGHT;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D is required to generate the world");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, VISUAL_WIDTH, VISUAL_HEIGHT);
  ctx.fillStyle = "#fff";
  const atlasData = atlas as unknown as { objects: { land: never } };
  const collection = feature(atlas as never, atlasData.objects.land) as unknown as { features: Array<{ geometry: Geometry }> };
  for (const item of collection.features) {
    const geometry = item.geometry;
    if (geometry.type === "Polygon") drawPolygon(ctx, geometry.coordinates as number[][][], VISUAL_WIDTH, VISUAL_HEIGHT);
    else for (const polygon of geometry.coordinates as number[][][][]) drawPolygon(ctx, polygon, VISUAL_WIDTH, VISUAL_HEIGHT);
  }
  const pixels = ctx.getImageData(0, 0, VISUAL_WIDTH, VISUAL_HEIGHT).data;
  const visualTerrain = new Uint8Array(VISUAL_WIDTH * VISUAL_HEIGHT);
  const visualElevation = new Uint8Array(VISUAL_WIDTH * VISUAL_HEIGHT);
  for (let y = 0; y < VISUAL_HEIGHT; y += 1) {
    const lat = 90 - ((y + 0.5) / VISUAL_HEIGHT) * 180;
    for (let x = 0; x < VISUAL_WIDTH; x += 1) {
      const index = y * VISUAL_WIDTH + x;
      if (pixels[index * 4] < 128) {
        visualTerrain[index] = TerrainKind.Ocean;
        visualElevation[index] = 0;
        continue;
      }
      const lon = ((x + 0.5) / VISUAL_WIDTH) * 360 - 180;
      const noise = smoothNoise(x, y, seed);
      const moisture = smoothNoise(x + 317, y + 97, seed + 17);
      const ridge = regionalElevation(lon, lat);
      const elevation = Math.max(0.045, Math.min(1, 0.06 + noise * 0.27 + ridge * (0.48 + noise * 0.32)));
      visualElevation[index] = Math.round(elevation * 255);
      visualTerrain[index] = classifyTerrain(lon, lat, noise, moisture, elevation);
    }
  }

  const terrain = new Uint8Array(WORLD_WIDTH * WORLD_HEIGHT);
  const elevation = new Uint8Array(WORLD_WIDTH * WORLD_HEIGHT);
  const landCells: number[] = [];
  const scaleX = VISUAL_WIDTH / WORLD_WIDTH;
  const scaleY = VISUAL_HEIGHT / WORLD_HEIGHT;
  for (let y = 0; y < WORLD_HEIGHT; y += 1) {
    for (let x = 0; x < WORLD_WIDTH; x += 1) {
      const index = y * WORLD_WIDTH + x;
      const counts = new Uint16Array(7);
      let landSamples = 0;
      let elevationTotal = 0;
      const startX = Math.floor(x * scaleX);
      const endX = Math.max(startX + 1, Math.floor((x + 1) * scaleX));
      const startY = Math.floor(y * scaleY);
      const endY = Math.max(startY + 1, Math.floor((y + 1) * scaleY));
      for (let sampleY = startY; sampleY < endY; sampleY += 1) {
        for (let sampleX = startX; sampleX < endX; sampleX += 1) {
          const visualIndex = sampleY * VISUAL_WIDTH + sampleX;
          const kind = visualTerrain[visualIndex] as TerrainKind;
          if (kind === TerrainKind.Ocean) continue;
          counts[kind] += 1;
          landSamples += 1;
          elevationTotal += visualElevation[visualIndex];
        }
      }
      if (!landSamples) continue;
      let kind = TerrainKind.Open;
      for (let candidate = TerrainKind.Open; candidate <= TerrainKind.Snow; candidate += 1) {
        if (counts[candidate] > counts[kind]) kind = candidate;
      }
      terrain[index] = kind;
      elevation[index] = Math.round(elevationTotal / landSamples);
      landCells.push(index);
    }
  }
  return {
    width: WORLD_WIDTH, height: WORLD_HEIGHT, terrain, elevation, landCells,
    visualWidth: VISUAL_WIDTH, visualHeight: VISUAL_HEIGHT, visualTerrain, visualElevation,
  };
}

export function cellToLonLat(cell: number, world: Pick<WorldData, "width" | "height">): { lon: number; lat: number } {
  const x = cell % world.width;
  const y = Math.floor(cell / world.width);
  return { lon: ((x + 0.5) / world.width) * 360 - 180, lat: 90 - ((y + 0.5) / world.height) * 180 };
}

export function lonLatToCell(lon: number, lat: number, world: Pick<WorldData, "width" | "height">): number {
  const x = Math.max(0, Math.min(world.width - 1, Math.floor(((lon + 180) / 360) * world.width)));
  const y = Math.max(0, Math.min(world.height - 1, Math.floor(((90 - lat) / 180) * world.height)));
  return y * world.width + x;
}

export function neighbors(cell: number, world: Pick<WorldData, "width" | "height">): number[] {
  const x = cell % world.width;
  const y = Math.floor(cell / world.width);
  const out = [y * world.width + ((x - 1 + world.width) % world.width), y * world.width + ((x + 1) % world.width)];
  if (y > 0) out.push((y - 1) * world.width + x);
  if (y < world.height - 1) out.push((y + 1) * world.width + x);
  return out;
}

export function haversineKm(a: number, b: number, world: Pick<WorldData, "width" | "height">): number {
  const p1 = cellToLonLat(a, world);
  const p2 = cellToLonLat(b, world);
  const toRad = Math.PI / 180;
  const dLat = (p2.lat - p1.lat) * toRad;
  const dLon = (p2.lon - p1.lon) * toRad;
  const v = Math.sin(dLat / 2) ** 2 + Math.cos(p1.lat * toRad) * Math.cos(p2.lat * toRad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(v), Math.sqrt(1 - v));
}
