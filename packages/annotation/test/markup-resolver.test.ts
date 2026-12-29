// MarkupResolver placement (design "MarkupResolver"; Req 7.3, 8.3, 8.4, 15.9, 19.4, 19.5, 19.6).
import type { Anchor, AreaBox, AreaV1 } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import type { Point, Rect } from "../src/anchor-generator";
import {
  MOVED_THRESHOLD_PX,
  placeArea,
  placeAreaOn,
  resolveContentAnchors,
  visibleBoxOf,
  type ClipStyle,
} from "../src/render/markup-resolver";

function rect(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height };
}

function expectPoint(actual: Point, x: number, y: number): void {
  expect(actual.x).toBeCloseTo(x, 6);
  expect(actual.y).toBeCloseTo(y, 6);
}

function expectRect(actual: Rect, expected: Rect): void {
  expect(actual.left).toBeCloseTo(expected.left, 6);
  expect(actual.top).toBeCloseTo(expected.top, 6);
  expect(actual.width).toBeCloseTo(expected.width, 6);
  expect(actual.height).toBeCloseTo(expected.height, 6);
}

function anchor(id: string): Anchor {
  return {
    version: 1,
    tagName: "div",
    selector: `#${id}`,
    stableAttributes: { id },
    ariaLabel: null,
    textExcerpt: null,
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

const BOX: AreaBox = [0.1, 0.2, 0.5, 0.25];

function area(contentBoxes: AreaBox[] = [], box: AreaBox = BOX): AreaV1 {
  const [x, y, w, h] = box;
  return {
    version: 1,
    box,
    shape: [[x, y, x + w, y, x + w, y + h]],
    arrows: [[x, y, x + w, y + h]],
    ...(contentBoxes.length > 0
      ? { contentAnchors: contentBoxes.map((b, i) => ({ anchor: anchor(`c${i}`), box: b })) }
      : {}),
  };
}

describe("placeArea without Content_Anchors", () => {
  it("maps fractions onto the Reference box", () => {
    const p = placeArea(area(), rect(100, 50, 400, 200), []);
    expect(p).not.toBeNull();
    expectPoint(p!.toPx(0, 0), 100, 50);
    expectPoint(p!.toPx(0.5, 0.25), 300, 100);
    expectRect(p!.box, rect(140, 90, 200, 50));
    expect(p!.moved).toBe(false);
    expect(p!.contentIndex).toBeNull();
  });

  it("scales with the Reference element, not the viewport (Req 8.4)", () => {
    const a = area();
    const small = placeArea(a, rect(0, 0, 200, 100), [])!;
    const large = placeArea(a, rect(0, 0, 800, 400), [])!;
    expect(large.box.width).toBeCloseTo(small.box.width * 4, 6);
    expectPoint(large.toPx(0.6, 0.45), 480, 180);
  });
});

describe("placeArea with Content_Anchors", () => {
  // Stored boxes: c0 at [0, 0, 0.5, 0.5] and c1 at [0.5, 0, 0.5, 0.5] of the Reference.
  const stored: AreaBox[] = [
    [0, 0, 0.5, 0.5],
    [0.5, 0, 0.5, 0.5],
  ];
  const ref = rect(0, 0, 1000, 1000);

  it("uses the affine map of the first resolved Content_Anchor (Req 19.4)", () => {
    const p = placeArea(area(stored), ref, [rect(0, 300, 1000, 1000), null])!;
    // (0.1, 0.2) is (0.2, 0.4) of c0's stored box; c0 now spans 1000 by 1000 from (0, 300).
    expectPoint(p.toPx(0.1, 0.2), 200, 700);
    expect(p.contentIndex).toBe(0);
    expect(p.moved).toBe(false);
  });

  it("skips unresolved and zero-size entries in stored order", () => {
    const p = placeArea(area(stored), ref, [rect(10, 10, 0, 500), rect(500, 100, 500, 500)])!;
    expect(p.contentIndex).toBe(1);
    // (0.1, 0.2) relative to c1's stored box is (-0.8, 0.4).
    expectPoint(p.toPx(0.1, 0.2), 100, 300);
    expect(p.moved).toBe(false);
  });

  it("uses the reference mapping and reports Moved when none resolves (Req 19.5)", () => {
    const p = placeArea(area(stored), ref, [null])!;
    expect(p.contentIndex).toBeNull();
    expectPoint(p.toPx(0.1, 0.2), 100, 200);
    expect(p.moved).toBe(true);
  });

  it("reports Moved only when resolved maps disagree by more than 32 px (Req 19.6)", () => {
    // Binary-exact fractions, so the top-left distances are exactly 32 and 33 px.
    const a = area(stored, [0.25, 0.25, 0.5, 0.5]);
    const agree = placeArea(a, ref, [
      rect(0, 0, 500, 500),
      rect(500, MOVED_THRESHOLD_PX, 500, 500),
    ])!;
    expect(agree.moved).toBe(false);
    const disagree = placeArea(a, ref, [
      rect(0, 0, 500, 500),
      rect(500, MOVED_THRESHOLD_PX + 1, 500, 500),
    ])!;
    expect(disagree.moved).toBe(true);
    expect(disagree.contentIndex).toBe(0);
    expectPoint(disagree.toPx(0.25, 0.25), 250, 250);
  });
});

describe("placeArea outside the visible box (Req 8.3)", () => {
  // area() spans y 40 to 90 on this Reference.
  const ref = rect(0, 0, 400, 200);

  it("returns null when the placed box misses the visible box", () => {
    expect(placeArea(area(), ref, [], { visibleRect: rect(0, 0, 400, 30) })).toBeNull();
    expect(placeArea(area(), ref, [], { visibleRect: null })).toBeNull();
    expect(placeArea(area(), ref, [], { visibleRect: rect(0, 0, 400, 50) })).not.toBeNull();
  });

  it("returns null when a Content_Anchor moved the Area off the Reference element", () => {
    const p = placeArea(area([[0, 0, 0.5, 0.5]]), rect(0, 0, 100, 100), [rect(500, 500, 50, 50)]);
    expect(p).toBeNull();
  });

  it("returns null for a zero-size Reference element", () => {
    expect(placeArea(area(), rect(10, 10, 0, 0), [])).toBeNull();
  });
});

describe("resolveContentAnchors", () => {
  it("resolves in stored order with null for misses", () => {
    const a = area([
      [0, 0, 0.5, 0.5],
      [0.5, 0, 0.5, 0.5],
    ]);
    const seen: string[] = [];
    const out = resolveContentAnchors(a, (an) => {
      seen.push(an.selector);
      return an.selector === "#c1" ? "found" : null;
    });
    expect(seen).toEqual(["#c0", "#c1"]);
    expect(out).toEqual([null, "found"]);
    expect(resolveContentAnchors(area(), () => "x")).toEqual([]);
  });
});

describe("DOM defaults", () => {
  // body > scroller (overflow-y: hidden, 100 px tall) > container > ref > content
  function tree() {
    document.body.replaceChildren();
    const scroller = document.createElement("div");
    const container = document.createElement("div");
    const ref = document.createElement("div");
    const content = document.createElement("div");
    scroller.append(container);
    container.append(ref);
    ref.append(content);
    document.body.append(scroller);
    const rects = new Map<Element, Rect>([
      [scroller, rect(0, 0, 300, 100)],
      [container, rect(0, 0, 1000, 1000)],
      [ref, rect(0, 0, 400, 200)],
      [content, rect(0, 0, 200, 100)],
    ]);
    const styles = new Map<Element, ClipStyle>([
      [scroller, { overflowX: "visible", overflowY: "hidden", position: "static" }],
    ]);
    const env = {
      rectOf: (el: Element) => rects.get(el) ?? rect(0, 0, 0, 0),
      styleOf: (el: Element) =>
        styles.get(el) ?? { overflowX: "visible", overflowY: "visible", position: "static" },
    };
    return { container, ref, content, styles, env };
  }

  it("visibleBoxOf clips per axis by overflowing ancestors", () => {
    const { ref, env } = tree();
    expect(visibleBoxOf(ref, env)).toEqual(rect(0, 0, 400, 100));
  });

  it("visibleBoxOf stops above a fixed element", () => {
    const { ref, container, styles, env } = tree();
    styles.set(container, { overflowX: "visible", overflowY: "visible", position: "fixed" });
    expect(visibleBoxOf(ref, env)).toEqual(rect(0, 0, 400, 200));
  });

  it("placeAreaOn reads live boxes and ignores disconnected targets", () => {
    const { ref, content, env } = tree();
    const a = area([[0, 0, 0.5, 0.5]]);
    const live = placeAreaOn(a, ref, [content], env)!;
    expect(live.contentIndex).toBe(0);
    expect(live.moved).toBe(false);
    content.remove();
    const detached = placeAreaOn(a, ref, [content], env)!;
    expect(detached.contentIndex).toBeNull();
    expect(detached.moved).toBe(true);
    // The scroller clips y to 100 px; the box spans y 40 to 90, so it stays visible.
    expectRect(detached.box, rect(40, 40, 200, 50));
  });
});
