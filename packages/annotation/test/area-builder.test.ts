// AreaBuilder `build` (design "AreaBuilder" steps 1 to 8; Req 3.1, 3.2, 3.6, 4.1 to 4.3, 15.7,
// 15.8, 18.2, 18.3, 19.1, 19.3, gap 4).
import { parseAreaValue } from "@pinpoint/shared";
import { afterEach, describe, expect, it } from "vitest";
import { build, type BuildResult } from "../src/area/area-builder";
import type { SliceScheduler } from "../src/area/compute-area";
import {
  createMarkupDraft,
  FLOW,
  type LayerKey,
  type MarkupDraft,
} from "../src/paint/markup-draft";

type Box = { left: number; top: number; width: number; height: number };

const boxes = new Map<Element, Box>();

/** Gives `el` a fixed viewport box, read by `getBoundingClientRect` and the Anchor_Generator. */
function place(el: Element, left: number, top: number, width: number, height: number): void {
  boxes.set(el, { left, top, width, height });
  el.getBoundingClientRect = () => {
    const b = boxes.get(el)!;
    return {
      ...b,
      x: b.left,
      y: b.top,
      right: b.left + b.width,
      bottom: b.top + b.height,
      toJSON: () => b,
    } as DOMRect;
  };
}

/** Moves every placed box by `(dx, dy)`, as a page scroll does. */
function scrollBoxes(dx: number, dy: number): void {
  for (const [el, b] of boxes) boxes.set(el, { ...b, left: b.left - dx, top: b.top - dy });
}

/**
 * body (0, 0, 1000, 3000)
 *   header#top, fixed (0, 0, 1000, 60)
 *   section#features (0, 100, 1000, 600) > div#card-a (50, 150, 300, 200), div#card-b (400, 150, 300, 200)
 *   section#pricing (0, 800, 1000, 600)
 */
function page() {
  document.body.innerHTML = `
    <header id="top" style="position: fixed"><span id="logo">Logo</span></header>
    <section id="features">
      <div id="card-a">Fast</div>
      <div id="card-b">Safe</div>
    </section>
    <section id="pricing">Plans</section>`;
  const $ = (id: string) => document.getElementById(id)!;
  place(document.documentElement, 0, 0, 1000, 3000);
  place(document.body, 0, 0, 1000, 3000);
  place($("top"), 0, 0, 1000, 60);
  place($("logo"), 10, 10, 100, 40);
  place($("features"), 0, 100, 1000, 600);
  place($("card-a"), 50, 150, 300, 200);
  place($("card-b"), 400, 150, 300, 200);
  place($("pricing"), 0, 800, 1000, 600);
  const draft = createMarkupDraft((el) => el.getBoundingClientRect());
  return { $, draft };
}

afterEach(() => {
  boxes.clear();
  document.body.innerHTML = "";
});

function stroke(
  draft: MarkupDraft,
  host: Element,
  points: number[],
  brush = 24,
  layers: LayerKey[] = [FLOW],
): void {
  expect(draft.addStroke({ host, points, brush, layers })).toBe("added");
}

function expectOk(result: BuildResult) {
  if (!result.ok) throw new Error(`build failed: ${result.reason}`);
  return result;
}

describe("AreaBuilder build", () => {
  it("refuses an empty draft (Req 3.2)", async () => {
    const { draft } = page();
    expect(await build(draft.snapshot())).toEqual({ ok: false, reason: "empty" });
  });

  it("anchors one Stroke to the deepest containing element at the center of B (Req 3.1, 4.1 to 4.3)", async () => {
    const { $, draft } = page();
    // Host-relative (20, 20) to (120, 20) on card-a: viewport (70, 170) to (170, 170).
    stroke(draft, $("card-a"), [20, 20, 120, 20]);
    const result = expectOk(await build(draft.snapshot()));

    expect(result.reference).toBe($("card-a"));
    expect(result.broad).toBe(false);
    // B includes the 12 px brush radius.
    expect(result.rect).toEqual({ left: 58, top: 158, width: 124, height: 24 });
    expect(result.anchor.selector).toBe("div#card-a");
    // Center of B (120, 170) in card-a (50, 150, 300, 200).
    expect(result.anchor.relativeX).toBe(0.2333);
    expect(result.anchor.relativeY).toBe(0.1);
    expect(parseAreaValue(result.area).ok).toBe(true);
    expect(result.area.shape.length).toBeGreaterThan(0);
    expect(result.area.contentAnchors).toBeUndefined();
  });

  it("uses the current host boxes, so Markup painted before a scroll stays on its content", async () => {
    const { $, draft } = page();
    stroke(draft, $("card-a"), [20, 20, 120, 20]);
    const before = expectOk(await build(draft.snapshot()));
    scrollBoxes(0, 100);
    const after = expectOk(await build(draft.snapshot()));
    expect(after.rect).toEqual({ ...before.rect, top: before.rect.top - 100 });
    expect(after.anchor).toEqual(before.anchor);
    expect(after.area).toEqual(before.area);
  });

  it("stores Arrow-only Markup with an empty shape (Req 15.7, 15.8)", async () => {
    const { $, draft } = page();
    expect(
      draft.addArrow({ host: $("card-b"), sx: 20, sy: 20, ex: 200, ey: 120, layers: [FLOW] }).kind,
    ).toBe("added");
    const result = expectOk(await build(draft.snapshot()));
    expect(result.reference).toBe($("card-b"));
    expect(result.area.shape).toEqual([]);
    expect(result.area.arrows).toHaveLength(1);
    // (420, 170) to (600, 270) in card-b (400, 150, 300, 200).
    expect(result.area.arrows[0]).toEqual([0.0667, 0.1, 0.6667, 0.6]);
  });

  it("refuses Markup over fixed and scrolling content (Req 18.3)", async () => {
    const { $, draft } = page();
    stroke(draft, $("card-a"), [20, 20, 120, 20]);
    draft.addArrow({ host: $("top"), sx: 10, sy: 10, ex: 200, ey: 30, layers: [$("top")] });
    expect(await build(draft.snapshot())).toEqual({ ok: false, reason: "mixed_layers" });
  });

  it("keeps Markup over a fixed header on the header, not on the page under it (Req 18.2)", async () => {
    const { $, draft } = page();
    // Wider than the header: the walk stops at the Fixed_Container.
    stroke(draft, $("logo"), [-10, 20, 990, 20], 8, [$("top")]);
    const result = expectOk(await build(draft.snapshot()));
    expect(result.reference).toBe($("top"));
    expect(result.anchor.selector).toBe("header#top");
    expect(result.broad).toBe(false);
    // B is intersected with the header box.
    expect(result.rect.left).toBeGreaterThanOrEqual(0);
    expect(result.rect.left + result.rect.width).toBeLessThanOrEqual(1000);
  });

  it("adds Content_Anchors and reports broad for a region across sections (Req 19.1, 19.3)", async () => {
    const { $, draft } = page();
    stroke(draft, $("card-a"), [20, 20, 200, 20], 48);
    stroke(draft, $("pricing"), [70, 20, 250, 20], 48);
    const result = expectOk(await build(draft.snapshot()));
    expect(result.reference).toBe(document.body);
    expect(result.broad).toBe(true);
    const selectors = (result.area.contentAnchors ?? []).map((c) => c.anchor.selector);
    expect(selectors.length).toBeGreaterThan(0);
    expect(selectors.length).toBeLessThanOrEqual(3);
    expect(selectors).toContain("section#pricing");
    expect(parseAreaValue(result.area).ok).toBe(true);
  });

  it("reports anchor_failed when the Anchor_Generator refuses the Reference element (Req 3.6)", async () => {
    const { $, draft } = page();
    stroke(draft, $("card-a"), [20, 20, 120, 20]);
    const result = await build(draft.snapshot(), {
      anchorOf: () => ({ ok: false, error: "no unique selector" }),
    });
    expect(result).toEqual({ ok: false, reason: "anchor_failed" });
  });

  it("reports too_complex when no valid Area can be computed (gap 4)", async () => {
    const { $, draft } = page();
    stroke(draft, $("card-a"), [20, 20, Number.NaN, 20]);
    expect(await build(draft.snapshot())).toEqual({ ok: false, reason: "too_complex" });
  });

  it("gives the same Area in time slices, following a scroll during the work (Req 12.1)", async () => {
    const { $, draft } = page();
    draft.addStroke({
      host: $("card-a"),
      shape: "rect",
      points: [10, 10, 290, 190],
      brush: 24,
      layers: [FLOW],
    });
    const sync = expectOk(await build(draft.snapshot()));

    let clock = 0;
    let defers = 0;
    const scheduler: SliceScheduler = {
      now: () => (clock += 10),
      defer: () => {
        if (defers++ === 0) scrollBoxes(0, 100);
        return Promise.resolve();
      },
    };
    const sliced = expectOk(await build(draft.snapshot(), { scheduler }));
    expect(defers).toBeGreaterThan(0);
    expect(sliced.area).toEqual(sync.area);
    expect(sliced.anchor).toEqual(sync.anchor);
    expect(sliced.rect).toEqual({ ...sync.rect, top: sync.rect.top - 100 });
  });
});
