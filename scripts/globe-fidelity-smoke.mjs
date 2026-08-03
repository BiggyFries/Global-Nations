import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const baseURL = process.env.GAME_URL ?? "http://127.0.0.1:5173";
const output = process.env.FIDELITY_OUTPUT ?? "output/globe-fidelity";
await mkdir(output, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
page.on("pageerror", (error) => errors.push(error.message));

await page.goto(baseURL, { waitUntil: "networkidle" });
await page.evaluate(() => { document.querySelector("#dev-mode").checked = true; });
await page.locator("#start-game").click();
await page.locator('[data-action="confirm-spawn"]').click();
await page.waitForFunction(() => {
  const globe = window.__globalNations?.globe;
  const image = globe?.satelliteTexture?.image;
  return image?.naturalWidth === 8192
    && image?.naturalHeight === 4096
    && (globe.renderer.capabilities.maxTextureSize < 16384 || globe.performanceProfile().highDetailTexture.startsWith("16384x8192"));
}, undefined, { timeout: 20_000 });

const profile = await page.evaluate(() => {
  const { globe } = window.__globalNations;
  const gl = globe.renderer.getContext();
  return {
    ...globe.performanceProfile(),
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    canvas: `${globe.renderer.domElement.width}x${globe.renderer.domElement.height}`,
  };
});
if (!profile.satelliteTexture.startsWith("8192x4096")) throw new Error(`8K surface atlas missing: ${JSON.stringify(profile)}`);
if (profile.maxTextureSize >= 16384 && !profile.highDetailTexture.startsWith("16384x8192")) throw new Error(`16K compressed detail texture missing: ${JSON.stringify(profile)}`);
if (!profile["globeSegments"].startsWith("768x") && !profile["globeSegments"].startsWith("1024x")) throw new Error(`Close-relief tessellation missing: ${JSON.stringify(profile)}`);
if (profile.maxTextureSize < 8192) throw new Error(`Browser cannot display the 8K atlas: ${JSON.stringify(profile)}`);
if (profile.pixelRatio < 1.5) throw new Error(`Canvas density is below the fidelity floor: ${JSON.stringify(profile)}`);
if (profile.shadowMapsEnabled !== false || profile.viewDependentSurfaceLighting !== false || profile.atmosphereShell !== false) {
  throw new Error(`Globe must remain fully unlit with no atmosphere rim: ${JSON.stringify(profile)}`);
}

const allRegions = [
  ["mediterranean", 16, 40],
  ["himalaya", 85, 31],
  ["japan-indonesia", 138, 36],
  ["caribbean", -73, 18],
  ["andes-rockies", -72, -18],
  ["polar-coast", -42, 69],
];
const fast = process.env.FIDELITY_FAST === "1";
const regions = fast ? allRegions.slice(1, 2) : allRegions;
const distances = fast ? [Number(process.env.FIDELITY_DISTANCE ?? 3.38)] : [7.75, 4.6, 3.38];

for (const [name, lon, lat] of regions) {
  for (const distance of distances) {
    const suffix = distance === 7.75 ? "far" : distance === 4.6 ? "medium" : "close";
    await page.evaluate(({ lon, lat, distance }) => {
      const { simulation, globe } = window.__globalNations;
      const x = Math.max(0, Math.min(simulation.world.width - 1, Math.floor(((lon + 180) / 360) * simulation.world.width)));
      const y = Math.max(0, Math.min(simulation.world.height - 1, Math.floor(((90 - lat) / 180) * simulation.world.height)));
      globe.setOwnershipVisible(true);
      globe.focusCell(y * simulation.world.width + x, distance);
      window.advanceTime(100);
    }, { lon, lat, distance });
    if (distance < 3.9) {
      await page.waitForFunction(() => window.__globalNations.globe.performanceProfile().streamedCloseState === "ready", undefined, { timeout: 25_000 });
    }
    await page.waitForTimeout(180);
    await page.screenshot({ path: `${output}/${suffix}-${name}-satellite.png` });
    await page.evaluate(() => {
      window.__globalNations.globe.setOwnershipVisible(false);
      window.advanceTime(100);
    });
    await page.waitForTimeout(120);
    await page.screenshot({ path: `${output}/${suffix}-${name}-strategic.png` });
  }
}

if (errors.length) throw new Error(`Browser console errors:\n${errors.join("\n")}`);
console.log(JSON.stringify({ profile, screenshots: regions.length * distances.length * 2, errors }, null, 2));
await browser.close();
