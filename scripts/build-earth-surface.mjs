import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import sharp from "sharp";
import { feature } from "topojson-client";
import atlas from "world-atlas/land-50m.json" with { type: "json" };

const [sourcePath, outputPath, hypsometryPath] = process.argv.slice(2);
if (!sourcePath || !outputPath) {
  throw new Error("Usage: node scripts/build-earth-surface.mjs <8192x4096 source image> <output.webp> [Natural Earth HYP_HR.tif]");
}

// Start the isolated image-processing page before decoding the large
// hypsometry source in Node. On memory-constrained laptops, holding the
// resized 8K relief buffer first can prevent Chrome from starting at all.
const browser = await chromium.launch({
  headless: true,
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const page = await browser.newPage();

const source = await readFile(sourcePath);
const sourceUrl = `data:image/png;base64,${source.toString("base64")}`;
const hypsometry = hypsometryPath
  ? await sharp(hypsometryPath).resize(8192, 4096, { fit: "fill" }).webp({ lossless: true }).toBuffer()
  : undefined;
const hypsometryUrl = hypsometry ? `data:image/webp;base64,${hypsometry.toString("base64")}` : undefined;
const atlasData = atlas;
const collection = feature(atlasData, atlasData.objects.land);

const encoded = await page.evaluate(async ({ imageUrl, hypsometryUrl, landFeatures }) => {
  const WIDTH = 8192;
  const HEIGHT = 4096;
  const image = new Image();
  image.src = imageUrl;
  await image.decode();
  if (image.naturalWidth !== WIDTH || image.naturalHeight !== HEIGHT) {
    throw new Error(`Expected ${WIDTH}x${HEIGHT}; received ${image.naturalWidth}x${image.naturalHeight}`);
  }

  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d", { alpha: true, willReadFrequently: true });
  if (!context) throw new Error("Unable to create source canvas");
  context.drawImage(image, 0, 0);

  let hypsometryData;
  if (hypsometryUrl) {
    const hypsometryImage = new Image();
    hypsometryImage.src = hypsometryUrl;
    await hypsometryImage.decode();
    const hypsometryCanvas = document.createElement("canvas");
    hypsometryCanvas.width = WIDTH;
    hypsometryCanvas.height = HEIGHT;
    const hypsometryContext = hypsometryCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
    if (!hypsometryContext) throw new Error("Unable to create hypsometry canvas");
    hypsometryContext.drawImage(hypsometryImage, 0, 0, WIDTH, HEIGHT);
    hypsometryData = hypsometryContext.getImageData(0, 0, WIDTH, HEIGHT).data;
  }

  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = WIDTH;
  maskCanvas.height = HEIGHT;
  const mask = maskCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!mask) throw new Error("Unable to create land-mask canvas");
  mask.fillStyle = "#000";
  mask.fillRect(0, 0, WIDTH, HEIGHT);
  mask.fillStyle = "#fff";

  const drawRing = (ring, offset) => {
    if (!ring.length) return;
    let previousX = ((ring[0][0] + 180) / 360) * WIDTH;
    mask.moveTo(previousX + offset, ((90 - ring[0][1]) / 180) * HEIGHT);
    for (let index = 1; index < ring.length; index += 1) {
      let x = ((ring[index][0] + 180) / 360) * WIDTH;
      while (x - previousX > WIDTH / 2) x -= WIDTH;
      while (x - previousX < -WIDTH / 2) x += WIDTH;
      mask.lineTo(x + offset, ((90 - ring[index][1]) / 180) * HEIGHT);
      previousX = x;
    }
    mask.closePath();
  };
  const drawPolygon = (polygon) => {
    for (const offset of [-WIDTH, 0, WIDTH]) {
      mask.beginPath();
      for (const ring of polygon) drawRing(ring, offset);
      mask.fill("evenodd");
    }
  };
  for (const item of landFeatures) {
    const geometry = item.geometry;
    if (geometry.type === "Polygon") drawPolygon(geometry.coordinates);
    else for (const polygon of geometry.coordinates) drawPolygon(polygon);
  }

  const pixels = context.getImageData(0, 0, WIDTH, HEIGHT);
  const landMask = mask.getImageData(0, 0, WIDTH, HEIGHT).data;
  const data = pixels.data;
  const bell = (value, center, spread) => Math.exp(-Math.pow((value - center) / spread, 2));
  const softBand = (value, minimum, maximum, feather) => Math.max(0, Math.min(1, Math.min((value - minimum) / feather, (maximum - value) / feather)));
  const mountainScore = (lon, lat) => {
    const andesCenter = -73 + Math.max(-2, Math.min(2, lat * 0.035));
    const himalayaCenter = 28.15 + Math.pow((lon - 87) / 10.5, 2) * 0.95;
    const alpineCenter = 46.25 + (lon - 10) * 0.055;
    const apennineCenter = 46.5 - (lon - 7.5) * 0.62;
    const dinaricCenter = 46.2 - (lon - 14) * 0.25;
    const ranges = [
      softBand(lat, -57, 13, 9) * bell(lon, andesCenter, 1.75),
      softBand(lat, 25, 69, 10) * bell(lon, -114 + (lat - 45) * -0.13, 3.4),
      softBand(lon, 72, 101, 4.5) * bell(lat, himalayaCenter, 1.45),
      softBand(lon, 72, 84, 2.5) * bell(lat, 35.2 + (lon - 78) * -0.08, 1.35) * 0.94,
      softBand(lon, 67, 79, 2.5) * bell(lat, 38.4 + (lon - 73) * 0.05, 1.45) * 0.84,
      softBand(lon, 69, 96, 4.5) * bell(lat, 42.1 + (lon - 82) * 0.025, 1.7) * 0.76,
      softBand(lon, 77, 104, 4.5) * bell(lat, 35.9 - (lon - 90) * 0.035, 1.65) * 0.72,
      softBand(lon, 4, 18, 2.5) * bell(lat, alpineCenter, 1.05) * 0.88,
      softBand(lon, 7, 17, 2.0) * bell(lat, apennineCenter, 0.9) * 0.72,
      softBand(lon, 13, 29, 3.0) * bell(lat, dinaricCenter, 1.25) * 0.70,
      softBand(lon, -4, 4, 2.0) * bell(lat, 42.9, 0.82) * 0.70,
      softBand(lon, 17, 28, 2.4) * bell(lat, 47.8 + Math.sin((lon - 18) * 0.27) * 1.15, 1.05) * 0.68,
      softBand(lon, 36, 51, 3.0) * bell(lat, 42.1 + (lon - 43) * 0.03, 1.05) * 0.80,
      bell(lon, 49, 14) * bell(lat, 31, 7.5) * 0.66,
      bell(lon, -5, 13) * bell(lat, 32, 5.2) * 0.58,
      bell(lon, 35, 5.2) * bell(lat, 1, 16) * 0.55,
      bell(lon, 39, 7) * bell(lat, 10, 8) * 0.58,
      bell(lon, 29, 8) * bell(lat, -29, 8) * 0.50,
      bell(lon, -148, 15) * bell(lat, 62, 9) * 0.67,
      bell(lon, -104, 8) * bell(lat, 24, 15) * 0.58,
      bell(lon, -81, 5.5) * bell(lat, 38, 15) * 0.42,
      bell(lon, 59, 8) * bell(lat, 58, 18) * 0.46,
      bell(lon, 147, 7) * bell(lat, -27, 15) * 0.36,
      bell(lon, 17, 12) * bell(lat, 65, 7) * 0.58,
      bell(lon, 138, 5) * bell(lat, 37, 8) * 0.58,
      bell(lon, 119, 26) * bell(lat, -4, 8) * 0.48,
      bell(lon, 143, 10) * bell(lat, -5, 5.5) * 0.70,
      bell(lon, 170, 7) * bell(lat, -43, 8) * 0.65,
    ];
    return Math.max(...ranges);
  };
  const drynessScore = (lon, lat) => Math.min(1,
    bell(Math.abs(lat), 27, 14) * 0.26
    + bell(lon, 8, 39) * bell(lat, 24, 13) * 0.78
    + bell(lon, 49, 18) * bell(lat, 23, 11) * 0.70
    + bell(lon, 130, 27) * bell(lat, -27, 14) * 0.72
    + bell(lon, 79, 34) * bell(lat, 42, 10) * 0.50
    + bell(lon, -114, 15) * bell(lat, 31, 10) * 0.46
    + bell(lon, -72, 5) * bell(lat, -24, 13) * 0.56
    + bell(lon, 21, 15) * bell(lat, -24, 12) * 0.48
  );

  // The alpha channel stores the strategic terrain code. RGB remains the
  // untouched NASA surface, so both render modes share one exact 8K atlas.
  // 0 ocean, 42 grassland, 85 desert, 213 mountain, 255 snow.
  for (let y = 0; y < HEIGHT; y += 1) {
    const lat = 90 - ((y + 0.5) / HEIGHT) * 180;
    const absLat = Math.abs(lat);
    for (let x = 0; x < WIDTH; x += 1) {
      const pixel = (y * WIDTH + x) * 4;
      const red = data[pixel];
      const green = data[pixel + 1];
      const blue = data[pixel + 2];
      const vectorLand = landMask[pixel] > 127;
      const satelliteWater = blue > 24 && blue > red * 1.32 && blue > green * 1.08;
      if (!vectorLand || satelliteWater) {
        data[pixel + 3] = 0;
        continue;
      }
      const lon = ((x + 0.5) / WIDTH) * 360 - 180;
      const analyticMountain = mountainScore(lon, lat);
      const hypsoRed = hypsometryData?.[pixel] ?? 210;
      const hypsoGreen = hypsometryData?.[pixel + 1] ?? 200;
      const hypsoBlue = hypsometryData?.[pixel + 2] ?? 185;
      // Natural Earth's elevation tint removes the synthetic oval footprint
      // from each broad geographic range. Low valleys remain green, while
      // the true Alpine, Himalayan, Andean, and other highland pixels carry
      // the mountain category along their real ridges.
      const hypsoBrightness = (hypsoRed + hypsoGreen + hypsoBlue) / 3;
      const hypsoHighland = Math.max(0, Math.min(1, (hypsoRed - 162) / 48))
        * Math.max(0.42, Math.min(1, (hypsoBrightness - 142) / 62));
      const neutralSummit = Math.max(0, Math.min(1, (Math.min(hypsoRed, hypsoGreen, hypsoBlue) - 190) / 30));
      const brownHighland = Math.max(0, Math.min(1, (hypsoRed - hypsoGreen - 10) / 14))
        * Math.max(0, Math.min(1, (hypsoRed - hypsoBlue - 18) / 26))
        * Math.max(0, Math.min(1, (hypsoRed - 170) / 40));
      const measuredMountain = Math.max(neutralSummit, brownHighland);
      const mountain = hypsometryData
        ? Math.max(measuredMountain, analyticMountain * hypsoHighland * 0.48)
        : analyticMountain;
      const channelRange = Math.max(red, green, blue) - Math.min(red, green, blue);
      const visibleSnow = red > 168 && green > 172 && blue > 170 && channelRange < 78;
      const peakSnow = mountain > 0.78 && visibleSnow;
      // Keep real visible ice and snow instead of painting every land pixel
      // above one latitude. The former hard 66-degree cutoff produced a huge
      // circular band around the globe that could be mistaken for lighting.
      const polarSnow = absLat > 58 && visibleSnow;
      const satelliteArid = red > green * 1.03 && green > blue * 1.23 && red + green + blue > 205;
      if (polarSnow || peakSnow) data[pixel + 3] = 255;
      else if (mountain > 0.36) data[pixel + 3] = 213;
      else if (satelliteArid && drynessScore(lon, lat) > 0.31) data[pixel + 3] = 85;
      else data[pixel + 3] = 42;
    }
  }
  context.putImageData(pixels, 0, 0);
  const blob = await new Promise((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("WebP encoding failed")), "image/webp", 0.965));
  return new Uint8Array(await blob.arrayBuffer());
}, { imageUrl: sourceUrl, hypsometryUrl, landFeatures: collection.features });

await browser.close();
await writeFile(outputPath, encoded);
console.log(JSON.stringify({ outputPath, bytes: encoded.byteLength, resolution: "8192x4096", terrainChannel: "alpha", hypsometry: Boolean(hypsometryPath) }));
