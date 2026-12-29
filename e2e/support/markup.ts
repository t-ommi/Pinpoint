// Helpers for the annotation-tools acceptance specs: the tool bar, pointer gestures for drawing
// Lassos and Arrows, and in-page measurement of Area_Highlights and Pins.
//
// The Widget renders into closed shadow roots; specs call `prepareDemo` (fixtures.ts), which
// opens them in tests only, so the CSS locators and `shadowRoot` reads below can reach them.
// Class names are copied from packages/annotation/src/styles.ts.
import { parseAreaValue, parseGroupValue, type AreaV1, type GroupV1 } from "@pinpoint/shared";
import type { Locator, Page } from "@playwright/test";

/** `AREA_HIGHLIGHT_CLASS`, `AREA_SHAPE_CLASS`, `AREA_ARROWS_CLASS` and `PIN_CLASS`. */
const AREA_CLASS = "pp-area";
const AREA_SHAPE_CLASS = "pp-area-shape";
const AREA_ARROWS_CLASS = "pp-area-arrows";
const PIN_CLASS = "pp-pin";

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const pinpointRoot = (page: Page) => page.locator("pinpoint-root");
export const launcherButton = (page: Page) => page.locator("pinpoint-launcher").getByRole("button");
export const composerDialog = (page: Page) =>
  pinpointRoot(page).getByRole("dialog", { name: "New feedback" });
export const feedbackPanel = (page: Page) =>
  pinpointRoot(page).getByRole("region", { name: "Pinpoint feedback" });
export const annotationTools = (page: Page) =>
  pinpointRoot(page).getByRole("group", { name: "Annotation tools" });

/** A tool bar button by its visible text, such as "Lasso", "Group" or "Done". */
export const toolButton = (page: Page, name: string) =>
  annotationTools(page).getByRole("button", { name, exact: true });

/** The Pin whose label is `pin` (such as `1` or `1.2`) for the Feedback titled `title`. */
export const pinFor = (page: Page, pin: string, title: string) =>
  pinpointRoot(page).getByRole("button", {
    // The Priority ends the label (feedback-improvements Req 6.9).
    name: new RegExp(`^Pin ${escapeRegExp(pin)}: ${escapeRegExp(title)}, Open, Priority \\w+$`),
  });

export async function rect(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Element has no bounding box.");
  return box;
}

export const centerOf = (box: Box): Point => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

export const contains = (box: Box, p: Point) =>
  p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;

/**
 * One Lasso with the primary button through `points`, in viewport CSS px. The Widget closes the
 * path with a straight line to its first point, so `points` need not repeat it. The loop must
 * span at least 8 by 8 px and enclose an area, or the Widget treats it as a click or discards it.
 */
export async function drawLasso(page: Page, points: readonly Point[]): Promise<void> {
  const [first, ...rest] = points;
  if (first === undefined) throw new Error("A Lasso needs at least one point.");
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const p of rest) await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.mouse.up();
}

/** One Arrow dragged from `from` to `to`, in viewport CSS px. */
export async function drawArrow(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

/** The bounding box of a Lasso path. The Lasso region has no brush margin. */
export function lassoBox(points: readonly Point[]): Box {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function parseArea(value: unknown): AreaV1 {
  const parsed = parseAreaValue(value);
  if (!parsed.ok) throw new Error(`The stored Area is invalid: ${JSON.stringify(parsed.error)}`);
  return parsed.value;
}

export function parseGroup(value: unknown): GroupV1 {
  const parsed = parseGroupValue(value);
  if (!parsed.ok) throw new Error(`The stored Group is invalid: ${JSON.stringify(parsed.error)}`);
  return parsed.value;
}

/** Maps a point stored relative to a Reference box (fractions) to viewport px. */
export const mapPoint = (ref: Box, x: number, y: number): Point => ({
  x: ref.x + x * ref.width,
  y: ref.y + y * ref.height,
});

/** What `measureMarkup` reads in one synchronous pass. */
export type MarkupMeasure = {
  /** The Reference element's box. */
  ref: Box;
  /** The drawn shape and Arrows of the Feedback's Area_Highlight; null when absent or hidden. */
  shape: Box | null;
  arrows: Box | null;
  /** The center of the Pin whose `aria-label` starts with `Pin <pin>:`; null when absent. */
  pin: Point | null;
};

export type MeasureOptions = {
  feedbackId: string;
  /** CSS selector of the Reference element. */
  refSelector: string;
  /** Visible Pin label, such as `1`. */
  pin: string;
  /** Scrolls the window by this many px first, then waits two animation frames. */
  scrollBy?: number;
};

/**
 * Measures the Reference element, the Area_Highlight and the Pin in one pass inside the page, so
 * all values come from the same frame. With `scrollBy`, the scroll is made in the page and the
 * values are read two animation frames later (Req 7.3 allows one frame of lag).
 */
export function measureMarkup(page: Page, options: MeasureOptions): Promise<MarkupMeasure> {
  return page.evaluate(
    async ({ feedbackId, refSelector, pin, scrollBy, classes }) => {
      if (scrollBy !== undefined) {
        window.scrollBy({ top: scrollBy, behavior: "instant" });
        for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
      }
      const box = (r: DOMRect) => ({ x: r.left, y: r.top, width: r.width, height: r.height });
      const ref = document.querySelector(refSelector);
      if (ref === null) throw new Error(`No element matches ${refSelector}.`);
      const root = document.querySelector("pinpoint-root")?.shadowRoot;
      if (!root) throw new Error("The Pinpoint_UI_Root is missing or closed.");
      const g = [...root.querySelectorAll(`.${classes.area}`)].find(
        (n) => n.getAttribute("data-feedback-id") === feedbackId,
      );
      const visible = g !== undefined && !g.closest("[hidden]");
      const part = (cls: string) => {
        const node = g !== undefined && visible ? g.querySelector(`.${cls}`) : null;
        if (node === null || !node.getAttribute("d")) return null;
        return box(node.getBoundingClientRect());
      };
      const pinButton = [...root.querySelectorAll(`button.${classes.pin}`)].find((b) =>
        (b.getAttribute("aria-label") ?? "").startsWith(`Pin ${pin}:`),
      );
      const pinRect = pinButton?.getBoundingClientRect();
      return {
        ref: box(ref.getBoundingClientRect()),
        shape: part(classes.shape),
        arrows: part(classes.arrows),
        pin:
          pinRect === undefined
            ? null
            : { x: pinRect.left + pinRect.width / 2, y: pinRect.top + pinRect.height / 2 },
      };
    },
    {
      ...options,
      classes: {
        area: AREA_CLASS,
        shape: AREA_SHAPE_CLASS,
        arrows: AREA_ARROWS_CLASS,
        pin: PIN_CLASS,
      },
    },
  );
}

/** The largest distance between matching edges of two boxes, in px. */
export const boxDistance = (a: Box, b: Box) =>
  Math.max(
    Math.abs(a.x - b.x),
    Math.abs(a.y - b.y),
    Math.abs(a.x + a.width - (b.x + b.width)),
    Math.abs(a.y + a.height - (b.y + b.height)),
  );

export const pointDistance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** `box`, given relative to `from`, mapped onto `to` (the Area scales with its element, Req 8.4). */
export function remapBox(box: Box, from: Box, to: Box): Box {
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  return {
    x: to.x + (box.x - from.x) * sx,
    y: to.y + (box.y - from.y) * sy,
    width: box.width * sx,
    height: box.height * sy,
  };
}
