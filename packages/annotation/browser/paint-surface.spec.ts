// Verifies in real browsers the platform behavior the PaintSurface depends on (annotation-tools
// design, "Research notes"; Req 2.1, 2.6, 15.1, 18.1):
// - `ShadowRoot.elementFromPoint` called through the closed root reference returns
//   shadow-internal nodes, so surface events can be told from toolbar events;
// - surface events never reach host page listeners;
// - wheel over the surface scrolls a nested scroll container under it, and the root still
//   scrolls by default when the listener does not call `preventDefault()`;
// - edge auto-scroll keeps adding points while the pointer is still.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type * as Esbuild from "esbuild";
import type { PpCheck } from "./paint-surface.entry";

const here = fileURLToPath(new URL(".", import.meta.url));
let bundle = "";

test.beforeAll(async () => {
  // esbuild is a dependency of apps/widget, which bundles this package for production.
  const require = createRequire(new URL("../../../apps/widget/package.json", import.meta.url));
  const esbuild = require("esbuild") as typeof Esbuild;
  const result = await esbuild.build({
    entryPoints: [`${here}paint-surface.entry.ts`],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2020",
    write: false,
  });
  bundle = result.outputFiles[0]!.text;
});

// 1280 x 720 viewport. A fixed header, a nested scroll container, plain content and a 3000 px
// tall page so the root can scroll.
const PAGE = `<!doctype html>
<html><head><style>
  body { margin: 0; height: 3000px; font: 16px sans-serif; }
  #header { position: fixed; top: 0; left: 0; right: 0; height: 60px; background: #eee; }
  #list { position: absolute; top: 200px; left: 0; width: 300px; height: 200px; overflow-y: auto; }
  #item { height: 1000px; }
  #content { position: absolute; top: 200px; left: 400px; width: 400px; height: 2000px; }
</style></head>
<body><div id="header"></div><div id="list"><div id="item"></div></div><div id="content"></div></body></html>`;

declare global {
  var ppCheck: PpCheck;
}

async function open(page: Page): Promise<void> {
  await page.setContent(PAGE);
  await page.addScriptTag({ content: bundle });
}

const state = (page: Page) => page.evaluate(() => globalThis.ppCheck.state());
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);
const listTop = (page: Page) => page.evaluate(() => document.getElementById("list")!.scrollTop);

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("closed shadow root: elementFromPoint through the root reference returns internal nodes", async ({
  page,
}) => {
  expect(await page.evaluate(() => globalThis.ppCheck.hostShadowRoot())).toBeNull();
  expect(await page.evaluate(() => globalThis.ppCheck.shadowHit(600, 400))).toBe("surface");
  expect(await page.evaluate(() => globalThis.ppCheck.shadowHit(1220, 600))).toBe("toolbar");
  expect(await page.evaluate(() => globalThis.ppCheck.documentHit(600, 400))).toBe("pinpoint-root");
  expect(await page.evaluate(() => globalThis.ppCheck.hostAt(600, 400))).toBe("content");
  expect(await page.evaluate(() => globalThis.ppCheck.hostAt(600, 30))).toBe("header");
});

test("a mouse drag draws a Lasso and host page listeners see none of its events", async ({
  page,
}) => {
  await page.mouse.move(500, 300);
  await page.mouse.down();
  await page.mouse.move(620, 300, { steps: 5 });
  await page.mouse.move(620, 380, { steps: 5 });
  await page.mouse.move(500, 380, { steps: 5 });
  await page.mouse.up();
  const s = await state(page);
  expect(s.strokes).toHaveLength(1);
  expect(s.strokes[0]!.host).toBe("content");
  expect(s.strokes[0]!.points).toBeGreaterThan(3);
  expect(s.hostEvents).toEqual([]);
  expect(s.selected).toEqual([]);
});

test("a Stroke from the fixed header into the page flow records both layers", async ({ page }) => {
  await page.mouse.move(500, 30);
  await page.mouse.down();
  await page.mouse.move(500, 300, { steps: 20 });
  await page.mouse.move(620, 300, { steps: 5 });
  await page.mouse.up();
  const s = await state(page);
  expect(s.strokes[0]!.host).toBe("header");
  expect(s.strokes[0]!.layers).toEqual(["header", "flow"]);
});

test("an Arrow drag adds an Arrow without host page events", async ({ page }) => {
  await page.evaluate(() => globalThis.ppCheck.setTool("arrow"));
  await page.mouse.move(500, 300);
  await page.mouse.down();
  await page.mouse.move(650, 350, { steps: 5 });
  await page.mouse.up();
  const s = await state(page);
  expect(s.arrows).toHaveLength(1);
  expect(s.hostEvents).toEqual([]);
});

test("secondary and middle buttons do not paint", async ({ page }) => {
  await page.mouse.move(500, 300);
  for (const button of ["right", "middle"] as const) {
    await page.mouse.down({ button });
    await page.mouse.move(600, 380, { steps: 5 });
    await page.mouse.up({ button });
    await page.mouse.move(500, 300);
  }
  const s = await state(page);
  expect(s.strokes).toEqual([]);
  expect(s.hostEvents).toEqual([]);
});

test("toolbar clicks pass through to the toolbar", async ({ page }) => {
  await page.mouse.click(1220, 600);
  const s = await state(page);
  expect(s.toolbarClicks).toBe(1);
  expect(s.strokes).toEqual([]);
});

test("wheel over a nested scroll container scrolls the container, not the root", async ({
  page,
}) => {
  await page.mouse.move(150, 300);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => listTop(page)).toBeGreaterThan(0);
  expect(await scrollY(page)).toBe(0);
});

test("control: without forwarding, a fixed overlay keeps the nested container from scrolling", async ({
  page,
}) => {
  // No Pinpoint code: a plain fixed overlay over the same page.
  await page.setContent(PAGE);
  await page.evaluate(() => {
    const overlay = document.createElement("div");
    overlay.style.cssText = "position: fixed; inset: 0; z-index: 10;";
    document.body.appendChild(overlay);
  });
  await page.mouse.move(150, 300);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0);
  expect(await listTop(page)).toBe(0);
});

test("wheel over plain content scrolls the root by default", async ({ page }) => {
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0);
  expect(await listTop(page)).toBe(0);
});

test("wheel over the fixed header scrolls the root by default", async ({ page }) => {
  await page.mouse.move(600, 30);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => scrollY(page)).toBeGreaterThan(0);
});

test("edge auto-scroll scrolls the root and adds points while the pointer is still", async ({
  page,
}) => {
  await page.mouse.move(600, 400);
  await page.mouse.down();
  await page.mouse.move(600, 710, { steps: 5 });
  const before = (await state(page)).activePoints;
  await expect.poll(() => scrollY(page)).toBeGreaterThan(50);
  expect((await state(page)).activePoints).toBeGreaterThan(before + 5);
  await page.mouse.move(600, 400);
  await page.mouse.move(720, 400, { steps: 3 });
  await page.mouse.up();
  const stopped = await scrollY(page);
  await page.waitForTimeout(200);
  expect(await scrollY(page)).toBe(stopped);
  const s = await state(page);
  expect(s.strokes).toHaveLength(1);
  expect(s.hostEvents).toEqual([]);
});
