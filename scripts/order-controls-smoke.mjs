import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const out = "output/order-controls";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(45000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
const check = (value, message) => { if (!value) throw new Error(message); };
const state = () => page.evaluate(() => JSON.parse(window.render_game_to_text()));
try {
  await page.goto(process.env.GAME_URL ?? "http://127.0.0.1:5173", { waitUntil: "networkidle" });
  await page.waitForFunction(() => Boolean(window.__globalNations));
  await page.locator("#start-game").click();
  await page.locator('[data-action="confirm-spawn"]').click();
  const setup = await page.evaluate(() => {
    const { simulation: sim, globe } = window.__globalNations;
    sim.paused = true;
    sim.attacks.length = 0; sim.buildings.length = 0;
    for (const nation of sim.nations) { nation.aiNextTick = 1e9; nation.capital = -1; }
    const w = sim.world.width;
    const center = Math.floor((90 - 24) / 180 * sim.world.height) * w + Math.floor(193 / 360 * w);
    for (let y = -12; y <= 12; y++) for (let x = -18; x <= 18; x++) {
      const c = center + y * w + x;
      sim.world.terrain[c] = 2; // Desert fixture in the Sahara.
      if (sim.world.riverMask) sim.world.riverMask[c] = 0;
      sim.owner[c] = x < 0 ? 1 : 2;
    }
    sim.nations[0].population = 200000; sim.nations[1].population = 200000;
    sim.nations[0].kind = sim.nations[1].kind = "human";
    sim.nations[0].money = 1e6;
    sim.recalculateAllNations(); sim.ownershipRevision++; sim.mapRevision++;
    globe.focusCell(center, 3.8);
    window.advanceTime(0);
    return { center, w, target: center + 3, own: center - 5 };
  });
  const point = await page.evaluate((cell) => window.__globalNations.globe.screenPositionForCell(cell), setup.target);
  await page.mouse.click(point.x, point.y);
  check((await state()).player.activeFronts === 0, "Left inspect committed troops");
  await page.mouse.click(point.x, point.y, { button: "right" });
  check(await page.locator("#radial-menu").isVisible(), "Right-click did not open commands");
  check((await state()).player.activeFronts === 0, "Unarmed right-click issued a surprise order");
  await page.keyboard.press("Escape");
  check(!(await page.locator("#radial-menu").isVisible()), "Escape did not close commands");
  await page.locator('[data-action="attack"]').click();
  check((await state()).activeShortcut === "1-attack", "Attack button differs from key 1");
  await page.mouse.click(point.x, point.y);
  check((await state()).player.activeFronts === 1, "Attack button + left click failed");
  check((await state()).activeShortcut === null, "Successful order remained armed");
  await page.keyboard.press("1");
  await page.keyboard.press("Escape");
  await page.mouse.click(point.x, point.y);
  check((await state()).player.activeFronts === 1, "Cancelled attack was issued");
  await page.keyboard.press("1");
  await page.mouse.click(point.x, point.y, { button: "right" });
  check((await state()).player.activeFronts === 2, "Armed right click did not create exactly one front");
  for (const button of ["left", "right"]) {
    await page.keyboard.press("1");
    await page.mouse.move(point.x, point.y); await page.mouse.down({ button });
    await page.mouse.move(point.x + 90, point.y + 30, { steps: 5 });
    await page.mouse.move(point.x, point.y, { steps: 5 }); await page.mouse.up({ button });
    check((await state()).player.activeFronts === 2, `${button} out-and-back drag attacked`);
    check((await state()).activeShortcut === "1-attack", "Drag consumed armed order");
    await page.keyboard.press("Escape");
  }
  const timing = await page.evaluate(() => {
    const sim = window.__globalNations.simulation;
    const before = sim.tick;
    window.advanceTime(20); const partial = sim.tick;
    window.advanceTime(80); const complete = sim.tick;
    window.advanceTime(0);
    return { before, partial, complete, zero: sim.tick };
  });
  check(timing.partial === timing.before && timing.complete === timing.before + 1 && timing.zero === timing.complete, "Fractional manual time is not deterministic");
  await page.evaluate((setup) => {
    const { simulation: sim, globe } = window.__globalNations;
    globe.focusCell(setup.center, 3.75);
    window.advanceTime(600);
  }, setup);
  await page.waitForTimeout(250);
  const advances = await state();
  check(advances.attackFronts.some((front) => front.capturedCells > 0), "Fronts did not expand");
  check(advances.performance.advanceMarkers > 0, "Advance visuals missing");
  await page.screenshot({ path: `${out}/advancing-fronts.png` });
  await page.keyboard.press("Space");
  await page.waitForTimeout(150);
  check((await state()).performance.advanceMarkers === 0, "Strategic Review retained battle clutter");
  await page.keyboard.press("Space");
  await page.keyboard.press("6");
  check((await state()).player.activeFronts === 0, "Retreat all failed");
  await page.waitForTimeout(200);
  check((await state()).performance.advanceMarkers === 0, "Paused retreat left stale markers");
  const picking = await page.evaluate((setup) => {
    const { globe, simulation: sim } = window.__globalNations;
    const samples = [setup.center, setup.center - 6, setup.center + 5, setup.center + sim.world.width * 4];
    globe.focusCell(setup.center, 3.8);
    const start = performance.now();
    for (const cell of samples) {
      const pt = globe.screenPositionForCell(cell);
      const picked = globe.cellAtPointer(pt.x, pt.y);
      if (picked !== cell) throw new Error(`Globe pick mismatch ${cell} -> ${picked}`);
    }
    return { samples: samples.length, milliseconds: performance.now() - start };
  }, setup);
  check(errors.length === 0, `Browser errors: ${errors.join("; ")}`);
  writeFileSync(`${out}/results.json`, JSON.stringify({ timing, picking, advances, errors }, null, 2));
  console.log(JSON.stringify({ timing, picking, fronts: advances.attackFronts.length, markers: advances.performance.advanceMarkers, errors }));
} finally { await browser.close(); }
