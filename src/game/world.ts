import { feature } from "topojson-client";
import atlas from "world-atlas/land-50m.json";
import { TerrainKind, WORLD_HEIGHT, WORLD_WIDTH, type RiverRoute, type WorldData } from "./types";

// A 2K procedural surface is sufficient for terrain classes and displacement;
// the visible satellite color remains a separate cloud-free 4K texture. This
// avoids recomputing nearly five million climate pixels at every startup.
const VISUAL_WIDTH = 2048;
const VISUAL_HEIGHT = 1024;
type Geometry = { type: "Polygon" | "MultiPolygon"; coordinates: number[][][] | number[][][][] };
type RiverDefinition = { name: string; rank: number; points: Array<[lon: number, lat: number]> };
type LakeDefinition = { name: string; lon: number; lat: number; lonRadius: number; latRadius: number };
const atlasData = atlas as unknown as { objects: { land: never } };
const LAND_FEATURES = (feature(atlas as never, atlasData.objects.land) as unknown as { features: Array<{ geometry: Geometry }> }).features;

// Large inland bodies remain water in both gameplay and presentation. The
// ellipses are deliberately conservative so nearby coastlines remain intact.
export const MAJOR_LAKES: LakeDefinition[] = [
  { name: "Caspian Sea", lon: 50.5, lat: 42.1, lonRadius: 3.2, latRadius: 5.3 },
  { name: "Lake Superior", lon: -87.5, lat: 47.7, lonRadius: 3.2, latRadius: 1.45 },
  { name: "Lake Michigan", lon: -87, lat: 44.1, lonRadius: 1.25, latRadius: 2.7 },
  { name: "Lake Huron", lon: -82.8, lat: 45.2, lonRadius: 1.8, latRadius: 1.8 },
  { name: "Lake Erie", lon: -81.2, lat: 42.2, lonRadius: 2.1, latRadius: 0.65 },
  { name: "Lake Ontario", lon: -77.8, lat: 43.7, lonRadius: 1.4, latRadius: 0.55 },
  { name: "Great Bear Lake", lon: -121.3, lat: 66.1, lonRadius: 2.6, latRadius: 1.4 },
  { name: "Great Slave Lake", lon: -113.5, lat: 61.8, lonRadius: 2.8, latRadius: 1.15 },
  { name: "Lake Baikal", lon: 108, lat: 53.5, lonRadius: 0.85, latRadius: 3.0 },
  { name: "Lake Victoria", lon: 33, lat: -1.1, lonRadius: 1.7, latRadius: 1.45 },
  { name: "Lake Tanganyika", lon: 29.6, lat: -6.2, lonRadius: 0.55, latRadius: 2.9 },
  { name: "Lake Malawi", lon: 34.5, lat: -12.2, lonRadius: 0.45, latRadius: 2.0 },
  { name: "Lake Titicaca", lon: -69.35, lat: -15.8, lonRadius: 0.65, latRadius: 0.48 },
];

// Deliberately limited to major navigable systems. The hand-tuned centerlines
// follow the real drainage corridors at the game's world scale, while the
// renderer smooths them at the higher visual resolution.
export const MAJOR_RIVERS: RiverDefinition[] = [
  { name: "Amazon", rank: 1, points: [[-75, -4], [-70, -5], [-64, -4.2], [-58, -3.2], [-53, -2], [-49.4, -1.3]] },
  { name: "Nile", rank: 1, points: [[30.7, -1.5], [31.3, 4], [31.5, 10], [32.5, 17], [31.5, 23], [31.2, 30.4]] },
  { name: "Mississippi–Missouri", rank: 1, points: [[-112, 45], [-105, 47], [-98, 42], [-92, 38], [-90.5, 33], [-89.2, 29.2]] },
  { name: "Yangtze", rank: 1, points: [[91, 33], [98, 31], [104, 29.8], [110, 30.2], [116, 30.6], [121.5, 31.2]] },
  { name: "Yellow", rank: 2, points: [[96, 35], [102, 36], [108, 37], [111, 35], [116, 36.5], [119.2, 37.7]] },
  { name: "Congo", rank: 1, points: [[27, -11], [25, -6], [22, -2], [18, -4], [14, -5.8], [12.3, -6.1]] },
  { name: "Mekong", rank: 2, points: [[96, 33], [99, 27], [101, 22], [103, 18], [104.5, 13], [106, 10]] },
  { name: "Ganges–Brahmaputra", rank: 1, points: [[77.5, 30.5], [82, 28], [86, 26], [90, 25], [90.5, 22]] },
  { name: "Indus", rank: 2, points: [[75, 35], [73, 32], [71, 28], [69, 24], [67.5, 23.5]] },
  { name: "Danube", rank: 2, points: [[9, 48], [14, 48], [19, 47], [23, 45.5], [27, 45], [29.6, 45.2]] },
  { name: "Volga", rank: 2, points: [[37, 57], [42, 55], [45, 51], [48, 48], [47.5, 45.8]] },
  { name: "Rhine", rank: 3, points: [[8.2, 47], [7.5, 49], [7, 51], [4.2, 52]] },
  { name: "Niger", rank: 2, points: [[-10.5, 11], [-6, 13], [-2, 14], [2, 12], [5, 8], [6, 4.5]] },
  { name: "Zambezi", rank: 2, points: [[24, -11], [27, -15], [30, -17], [34, -17.5], [36.5, -18.5]] },
  { name: "Paraná", rank: 1, points: [[-54, -19], [-56, -24], [-58, -29], [-59, -33], [-58.2, -35]] },
  { name: "Orinoco", rank: 2, points: [[-72, 3], [-68, 5], [-64, 7], [-60, 8], [-61.5, 9.5]] },
  { name: "Ob–Irtysh", rank: 1, points: [[84, 48], [79, 54], [74, 60], [70, 66], [68, 72]] },
  { name: "Yenisei", rank: 1, points: [[98, 51], [94, 57], [90, 63], [86, 69], [82, 73]] },
  { name: "Lena", rank: 1, points: [[108, 53], [113, 59], [119, 64], [124, 69], [126, 73]] },
  { name: "Mackenzie", rank: 2, points: [[-115, 57], [-119, 61], [-124, 65], [-130, 68], [-135, 69]] },
  { name: "Saint Lawrence", rank: 2, points: [[-84, 46], [-78, 44], [-73, 46], [-66, 49], [-61, 49]] },
  { name: "Murray–Darling", rank: 2, points: [[149, -33], [146, -35], [142, -35], [138, -35], [135, -34.5]] },
  { name: "Tigris–Euphrates", rank: 3, points: [[39, 38], [42, 35], [44, 32], [47.5, 30]] },
  // North America
  { name: "Colorado", rank: 2, points: [[-105.8, 40.5], [-109, 37], [-112, 35.5], [-114, 32], [-114.7, 31.8]] },
  { name: "Columbia", rank: 2, points: [[-116.5, 51.2], [-118, 48.5], [-121, 46.2], [-124.1, 46.2]] },
  { name: "Rio Grande", rank: 2, points: [[-106, 37], [-106.5, 32], [-104, 29.5], [-99, 26], [-97.2, 25.9]] },
  // South America
  { name: "São Francisco", rank: 2, points: [[-46.5, -20.2], [-44.5, -16], [-42.5, -11], [-39.2, -10.5], [-36.4, -10.5]] },
  { name: "Tocantins–Araguaia", rank: 2, points: [[-49.5, -17.5], [-50, -12], [-48.5, -7], [-49, -3.5], [-48.3, -1.7]] },
  { name: "Magdalena", rank: 3, points: [[-76, 1.8], [-75.3, 5], [-74.8, 8], [-74.9, 10.8]] },
  // Europe
  { name: "Dnieper", rank: 2, points: [[33, 55], [31, 52], [30.5, 49], [33, 46.5]] },
  { name: "Don", rank: 3, points: [[38, 54], [40, 51], [41, 48], [39.5, 47]] },
  { name: "Elbe", rank: 3, points: [[15.5, 50.7], [13.5, 52], [11.5, 53], [8.7, 53.8]] },
  // Africa
  { name: "Orange", rank: 2, points: [[28.5, -29], [24, -29], [19, -28.5], [16.5, -28.6]] },
  { name: "Limpopo", rank: 3, points: [[28, -25], [31, -23], [33, -24], [35, -25.2]] },
  { name: "Senegal", rank: 3, points: [[-11, 11.5], [-12.5, 14], [-15, 16], [-16.5, 16]] },
  // Asia
  { name: "Amur", rank: 1, points: [[109, 49], [119, 50], [128, 48], [136, 50], [140.5, 53]] },
  { name: "Pearl", rank: 3, points: [[103, 25], [108, 23.5], [112, 23], [113.8, 22.5]] },
  { name: "Irrawaddy", rank: 2, points: [[97, 28], [96, 23], [96, 19], [95.5, 17], [95, 15.8]] },
  { name: "Salween", rank: 3, points: [[92, 32], [97, 27], [98, 21], [98, 16], [97.5, 13.5]] },
  // Australia and Oceania. Antarctica has no permanent continent-scale river
  // system, so none is invented there.
  { name: "Fitzroy (Queensland)", rank: 3, points: [[147, -23], [149, -23.5], [150.8, -23.3]] },
  { name: "Burdekin", rank: 3, points: [[145, -18], [146, -20], [147.5, -21]] },
  { name: "Waikato", rank: 3, points: [[175.8, -38.8], [175.4, -37.8], [174.8, -37.3]] },
];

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
  // Biomes should form broad geographic regions. Fine visual variation belongs
  // in the surface material, not in the authoritative terrain classification.
  const a = valueNoise(x, y, 58, seed);
  const b = valueNoise(x, y, 190, seed + 11);
  const c = valueNoise(x, y, 620, seed + 23);
  return a * 0.42 + b * 0.37 + c * 0.21;
}

function softBand(value: number, minimum: number, maximum: number, feather: number): number {
  return Math.max(0, Math.min(1, Math.min((value - minimum) / feather, (maximum - value) / feather)));
}

function regionalElevation(lon: number, lat: number): number {
  const bell = (value: number, center: number, spread: number): number => Math.exp(-Math.pow((value - center) / spread, 2));
  const andesCenter = -73 + Math.max(-2, Math.min(2, lat * 0.035));
  const andes = softBand(lat, -57, 13, 9) * bell(lon, andesCenter, 3.2);
  const rockies = softBand(lat, 25, 69, 10) * bell(lon, -114 + (lat - 45) * -0.13, 5);
  const himalaya = bell(lon, 85, 24) * bell(lat, 31.5, 5.2);
  const centralAsia = bell(lon, 66, 31) * bell(lat, 42, 8.5) * 0.78;
  const alps = bell(lon, 13, 13) * bell(lat, 45, 3.8) * 0.7;
  const caucasus = bell(lon, 44, 12) * bell(lat, 42, 3.4) * 0.76;
  const zagros = bell(lon, 49, 14) * bell(lat, 31, 7.5) * 0.66;
  const atlas = bell(lon, -5, 13) * bell(lat, 32, 5.2) * 0.58;
  const eastAfrica = bell(lon, 35, 5.2) * bell(lat, 1, 16) * 0.55;
  const ethiopian = bell(lon, 39, 7) * bell(lat, 10, 8) * 0.58;
  const drakensberg = bell(lon, 29, 8) * bell(lat, -29, 8) * 0.5;
  const alaska = bell(lon, -148, 15) * bell(lat, 62, 9) * 0.67;
  const sierraMadre = bell(lon, -104, 8) * bell(lat, 24, 15) * 0.58;
  const appalachians = bell(lon, -81, 5.5) * bell(lat, 38, 15) * 0.42;
  const urals = bell(lon, 59, 8) * bell(lat, 58, 18) * 0.46;
  const australia = bell(lon, 147, 7) * bell(lat, -27, 15) * 0.36;
  const scandinavia = bell(lon, 17, 12) * bell(lat, 65, 7) * 0.58;
  const japan = bell(lon, 138, 5) * bell(lat, 37, 8) * 0.58;
  const indonesia = bell(lon, 119, 26) * bell(lat, -4, 8) * 0.48;
  const newGuinea = bell(lon, 143, 10) * bell(lat, -5, 5.5) * 0.7;
  const newZealand = bell(lon, 170, 7) * bell(lat, -43, 8) * 0.65;
  return Math.max(
    andes, rockies, himalaya, centralAsia, alps, caucasus, zagros, atlas,
    eastAfrica, ethiopian, drakensberg, alaska, sierraMadre, appalachians,
    urals, australia, scandinavia, japan, indonesia, newGuinea, newZealand,
  );
}

function geographicDryness(lon: number, lat: number, noise: number): number {
  const bell = (value: number, center: number, spread: number): number => Math.exp(-Math.pow((value - center) / spread, 2));
  let dry = bell(Math.abs(lat), 27, 14) * 0.26;
  dry += bell(lon, 8, 39) * bell(lat, 24, 13) * 0.78;
  dry += bell(lon, 49, 18) * bell(lat, 23, 11) * 0.7;
  dry += bell(lon, 130, 27) * bell(lat, -27, 14) * 0.72;
  dry += bell(lon, 79, 34) * bell(lat, 42, 10) * 0.5;
  dry += bell(lon, -114, 15) * bell(lat, 31, 10) * 0.46;
  dry += bell(lon, -72, 5) * bell(lat, -24, 13) * 0.56;
  dry += bell(lon, 21, 15) * bell(lat, -24, 12) * 0.48;
  return Math.max(0, Math.min(1, dry + noise * 0.22));
}

function classifyTerrain(lon: number, lat: number, noise: number, moisture: number, elevation: number): TerrainKind {
  const absLat = Math.abs(lat);
  if (absLat > 63 || (absLat > 58 && moisture < 0.48)) return TerrainKind.Snow;
  if (elevation > 0.91) return TerrainKind.Snow;
  if (elevation > 0.44) return TerrainKind.Mountain;
  const dry = geographicDryness(lon, lat, 1 - moisture);
  if (dry > 0.66 && elevation < 0.58) return TerrainKind.Desert;
  // Vegetation remains visible in the satellite art, but Forest is no longer a
  // separate rules class. Its former regions use the closest active type.
  void noise;
  return TerrainKind.Open;
}

function drawLakes(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.save();
  ctx.fillStyle = "#000";
  for (const lake of MAJOR_LAKES) {
    const x = ((lake.lon + 180) / 360) * width;
    const y = ((90 - lake.lat) / 180) * height;
    const radiusX = (lake.lonRadius / 360) * width;
    const radiusY = (lake.latRadius / 180) * height;
    for (const offset of [-width, 0, width]) {
      ctx.beginPath();
      ctx.ellipse(x + offset, y, Math.max(1, radiusX), Math.max(1, radiusY), 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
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
    ctx.stroke();
  }
}

function drawRiverPath(ctx: CanvasRenderingContext2D, river: RiverDefinition, width: number, height: number): void {
  for (const offset of [-width, 0, width]) {
    ctx.beginPath();
    let previousX = ((river.points[0][0] + 180) / 360) * width;
    ctx.moveTo(previousX + offset, ((90 - river.points[0][1]) / 180) * height);
    for (let index = 1; index < river.points.length; index += 1) {
      let x = ((river.points[index][0] + 180) / 360) * width;
      while (x - previousX > width / 2) x -= width;
      while (x - previousX < -width / 2) x += width;
      ctx.lineTo(x + offset, ((90 - river.points[index][1]) / 180) * height);
      previousX = x;
    }
    // Keep waterways legible without turning real rivers into ocean-scale
    // trenches. Gameplay collision still uses the denser simulation mask.
    ctx.lineWidth = river.rank === 1 ? 1.45 : river.rank === 2 ? 1.05 : 0.75;
    ctx.stroke();
  }
}

function rasterizeRiverCells(river: RiverDefinition, width: number, height: number, terrain: Uint8Array): number[] {
  const cells: number[] = [];
  const seen = new Set<number>();
  for (let segment = 1; segment < river.points.length; segment += 1) {
    const [lonA, latA] = river.points[segment - 1];
    const [lonB, latB] = river.points[segment];
    let xA = ((lonA + 180) / 360) * width;
    let xB = ((lonB + 180) / 360) * width;
    while (xB - xA > width / 2) xB -= width;
    while (xB - xA < -width / 2) xB += width;
    const yA = ((90 - latA) / 180) * height;
    const yB = ((90 - latB) / 180) * height;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(xB - xA), Math.abs(yB - yA)) * 2));
    for (let step = 0; step <= steps; step += 1) {
      const amount = step / steps;
      const rawX = Math.floor(xA + (xB - xA) * amount);
      const x = ((rawX % width) + width) % width;
      const y = Math.max(0, Math.min(height - 1, Math.floor(yA + (yB - yA) * amount)));
      const cell = y * width + x;
      if (terrain[cell] === TerrainKind.Ocean || seen.has(cell)) continue;
      seen.add(cell);
      cells.push(cell);
    }
  }
  return cells;
}

function extendRiverToWater(cells: number[], width: number, height: number, terrain: Uint8Array): number[] {
  if (!cells.length) return cells;
  const world = { width, height };
  const endpoint = cells[cells.length - 1];
  if (neighbors(endpoint, world).some((cell) => terrain[cell] === TerrainKind.Ocean)) return cells;
  const queue = [endpoint];
  const parent = new Int32Array(width * height);
  parent.fill(-2);
  parent[endpoint] = -1;
  let found = -1;
  for (let head = 0; head < queue.length && head < 30_000; head += 1) {
    const cell = queue[head];
    if (cell !== endpoint && neighbors(cell, world).some((next) => terrain[next] === TerrainKind.Ocean)) {
      found = cell;
      break;
    }
    for (const next of neighbors(cell, world)) {
      if (terrain[next] === TerrainKind.Ocean || parent[next] !== -2) continue;
      parent[next] = cell;
      queue.push(next);
    }
  }
  if (found < 0) return cells;
  const extension: number[] = [];
  for (let current = found; current !== endpoint && current >= 0; current = parent[current]) extension.push(current);
  extension.reverse();
  return [...cells, ...extension];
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
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2.2;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const item of LAND_FEATURES) {
    const geometry = item.geometry;
    if (geometry.type === "Polygon") drawPolygon(ctx, geometry.coordinates as number[][][], VISUAL_WIDTH, VISUAL_HEIGHT);
    else for (const polygon of geometry.coordinates as number[][][][]) drawPolygon(ctx, polygon, VISUAL_WIDTH, VISUAL_HEIGHT);
  }
  drawLakes(ctx, VISUAL_WIDTH, VISUAL_HEIGHT);
  const pixels = ctx.getImageData(0, 0, VISUAL_WIDTH, VISUAL_HEIGHT).data;
  const riverCanvas = document.createElement("canvas");
  riverCanvas.width = VISUAL_WIDTH;
  riverCanvas.height = VISUAL_HEIGHT;
  const riverContext = riverCanvas.getContext("2d", { willReadFrequently: true });
  if (!riverContext) throw new Error("Canvas 2D is required to generate rivers");
  riverContext.clearRect(0, 0, VISUAL_WIDTH, VISUAL_HEIGHT);
  riverContext.strokeStyle = "#fff";
  riverContext.lineJoin = "round";
  riverContext.lineCap = "round";
  for (const river of MAJOR_RIVERS) drawRiverPath(riverContext, river, VISUAL_WIDTH, VISUAL_HEIGHT);
  const riverPixels = riverContext.getImageData(0, 0, VISUAL_WIDTH, VISUAL_HEIGHT).data;
  const visualTerrain = new Uint8Array(VISUAL_WIDTH * VISUAL_HEIGHT);
  const visualElevation = new Uint8Array(VISUAL_WIDTH * VISUAL_HEIGHT);
  const visualRiverMask = new Uint8Array(VISUAL_WIDTH * VISUAL_HEIGHT);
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
      const reliefNoise = valueNoise(x, y, 42, seed + 43) * 0.62 + valueNoise(x, y, 150, seed + 67) * 0.38;
      const continentalRelief = valueNoise(x, y, 78, seed + 83) * 0.62 + valueNoise(x, y, 250, seed + 101) * 0.38;
      const elevation = Math.max(0.035, Math.min(1, 0.038 + continentalRelief * 0.095 + ridge * (0.72 + reliefNoise * 0.28)));
      visualElevation[index] = Math.round(elevation * 255);
      visualTerrain[index] = classifyTerrain(lon, lat, noise, moisture, elevation);
      if (riverPixels[index * 4 + 3] > 8) visualRiverMask[index] = riverPixels[index * 4 + 3];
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
  const riverMask = new Uint8Array(WORLD_WIDTH * WORLD_HEIGHT);
  const rivers: RiverRoute[] = MAJOR_RIVERS.map((river, index) => {
    const route: RiverRoute = {
      id: index + 1,
      name: river.name,
      rank: river.rank,
      cells: extendRiverToWater(rasterizeRiverCells(river, WORLD_WIDTH, WORLD_HEIGHT, terrain), WORLD_WIDTH, WORLD_HEIGHT, terrain),
    };
    for (const cell of route.cells) if (riverMask[cell] === 0) riverMask[cell] = route.id;
    return route;
  });
  const playableLandCells = landCells.filter((cell) => riverMask[cell] === 0);
  return {
    width: WORLD_WIDTH, height: WORLD_HEIGHT, terrain, elevation, landCells: playableLandCells,
    riverMask, rivers,
    visualWidth: VISUAL_WIDTH, visualHeight: VISUAL_HEIGHT, visualTerrain, visualElevation, visualRiverMask,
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

export function isPlayableLand(cell: number, world: Pick<WorldData, "terrain" | "riverMask">): boolean {
  return cell >= 0 && cell < world.terrain.length
    && world.terrain[cell] !== TerrainKind.Ocean
    && (world.riverMask?.[cell] ?? 0) === 0;
}

export function adjacentRiverIds(cell: number, world: WorldData): number[] {
  const ids = new Set<number>();
  for (const next of neighbors(cell, world)) {
    const id = world.riverMask?.[next] ?? 0;
    if (id > 0) ids.add(id);
  }
  return [...ids];
}

export function riverNameAt(cell: number, world: WorldData): string | undefined {
  const id = world.riverMask?.[cell] ?? 0;
  return id > 0 ? world.rivers?.find((river) => river.id === id)?.name : undefined;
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
