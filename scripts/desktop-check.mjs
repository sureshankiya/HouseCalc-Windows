/**
 * Drives the desktop app the way a user does and fails if anything is wrong:
 * node scripts/desktop-check.mjs <HouseCalc.exe> <output folder> [extra app arguments]
 * Opens the Hillside sample, turns the 3D model, exports the material list, permit set and summary
 * report, uses the new-tool buttons, restarts and expects the project back. Screenshots and
 * exports are left in the output folder.
 */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { _electron } from "playwright";

const [exe, outArg, ...args] = process.argv.slice(2);
const out = path.resolve(outArg);
mkdirSync(out, { recursive: true });
const engine = /ENGINE_VERSION = "([^"]+)"/.exec(readFileSync("src/engine/version.ts", "utf8"))[1];
const errors = [];
let failed = 0;

async function start() {
  const app = await _electron.launch({ executablePath: exe, args, timeout: 60000 });
  const p = await app.firstWindow();
  p.setDefaultTimeout(30000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("dialog", (d) => d.accept());
  // the save dialog cannot be clicked from a script: exports go straight to the output folder
  await app.evaluate(({ session }, dir) => {
    session.defaultSession.on("will-download", (_e, item) => {
      item.setSavePath(`${dir}/${item.getFilename()}`);
      item.once("done", (_x, state) => ((globalThis.saved ??= {})[item.getFilename()] = state));
    });
  }, out);
  await p.getByRole("tab", { name: "Model", exact: true }).waitFor();
  return { app, p };
}
async function step(name, f) {
  const t = Date.now();
  try {
    const note = await f();
    console.log(`PASS  ${name}${note ? `: ${note}` : ""} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`);
    await p.screenshot({ path: `${out}/fail-${failed}.png` }).catch(() => {});
  }
}
const button = (name) => p.getByRole("button", { name, exact: true });
const ribbon = (name) => p.getByRole("tab", { name, exact: true }).first().click();
const shot = (name) => p.screenshot({ path: `${out}/${name}.png` });
/** click, wait for the file, return its name and size */
async function exported(click) {
  const before = await app.evaluate(() => Object.keys(globalThis.saved ?? {}));
  await click();
  for (let i = 0; i < 360; i++) {
    const saved = await app.evaluate(() => globalThis.saved ?? {});
    const name = Object.keys(saved).find((k) => !before.includes(k));
    if (name) {
      if (saved[name] !== "completed") throw new Error(`${name}: ${saved[name]}`);
      const size = statSync(path.join(out, name)).size;
      if (size < 1000) throw new Error(`${name}: only ${size} bytes`);
      return `${name}, ${(size / 1024).toFixed(0)} KB`;
    }
    await p.waitForTimeout(500);
  }
  throw new Error("no file after 3 minutes");
}
const text = (t) => p.getByText(t).first().waitFor();

let { app, p } = await start();
await step("starts, right version", async () => {
  await text(`Engine ${engine}`);
  await shot("1-start");
  return engine;
});
await step("Hillside sample: all members pass", async () => {
  await ribbon("Home");
  await button("Hillside").click();
  await text("196 members — 196 pass, 0 fail, 0 error");
  await p.waitForTimeout(3000);
  await shot("2-hillside");
});
await step("3D view draws and turns", async () => {
  const c = p.locator("canvas").first();
  const b = await c.boundingBox();
  const a = await c.screenshot();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await p.mouse.down();
  await p.mouse.move(b.x + b.width / 2 + 200, b.y + b.height / 2 + 40, { steps: 8 });
  await p.mouse.up();
  await p.waitForTimeout(1500);
  if (a.equals(await c.screenshot())) throw new Error("the picture did not change");
  await shot("3-turned");
});
for (const v of ["Plan", "3D", "Analytical", "Results", "Physical"])
  await step(`view: ${v}`, async () => {
    await button(v).first().click();
    await p.waitForTimeout(1500);
    await shot(`4-${v}`);
  });
await step("material list CSV", async () => {
  await button("Tables").last().click();
  await button("Materials").click();
  const r = await exported(() => button("Export CSV").click());
  await shot("5-materials");
  return r;
});
await step("drawings on screen", async () => {
  await ribbon("Drawings");
  await p.locator('[aria-label^="S-"]').first().waitFor();
  await shot("6-drawings");
});
await step("permit set PDF", () => exported(() => button("Export PDF").last().click()));
await step("permit set DXF", () => exported(() => button("Export DXF").last().click()));
await step("summary report PDF", async () => {
  await ribbon("Report");
  await button("Summary").first().click();
  await p.waitForTimeout(3000);
  await shot("7-report");
  return exported(() => button("Export PDF").first().click());
});
await step("new tools start", async () => {
  await ribbon("Model");
  for (const t of ["Stairs", "Extend / trim", "Offset", "Loads", "Select"]) await button(t).first().click();
  await shot("8-tools");
});
await step("project comes back after a restart", async () => {
  await app.close();
  ({ app, p } = await start());
  await text("196 members — 196 pass, 0 fail, 0 error");
  await shot("9-restart");
});
await step("no script errors", async () => {
  if (errors.length) throw new Error(errors.join(" | "));
});
await app.close();
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
