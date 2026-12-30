// annotation-tools task 8.8: the PinRenderer with the `markup` input (Req 7.2, 7.5, 15.8, 16.8,
// 16.9, 19.5).
//
// jsdom has no layout, so element boxes and the viewport are supplied by the test. The
// PinRenderer, AreaHighlightRenderer, MarkupResolver, PositionLoop and FeedbackStore are the real
// code. Animation frames are queued and run by the test.
import {
  parseAreaValue,
  parseGroupValue,
  type Anchor,
  type AreaV1,
  type FeedbackDTO,
} from "@pinpoint/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { createFeedbackStore, type FeedbackStore } from "../src/feedback-store";
import {
  AREA_PIN_MARGIN_PX,
  areaPinPosition,
  createPinRenderer,
  markupPinPosition,
  pagePinLabels,
  PIN_CHECK_GLYPH,
  PIN_MOVED_GLYPH,
  pinItemLabel,
  pinItemLabels,
  pinLabel,
  type PinRenderer,
  type PinRendererEnv,
} from "../src/pin-renderer";
import {
  areaHighlightEntries,
  createAreaHighlightRenderer,
  type AreaHighlightRenderer,
} from "../src/render/area-highlight";
import type { ClipStyle } from "../src/render/markup-resolver";
import {
  AREA_EMPHASIS_CLASS,
  BASE_STYLES,
  PIN_ACTIVE_CLASS,
  PIN_CLASS,
  PIN_EMPHASIS_CLASS,
  PIN_MOVED_CLASS,
} from "../src/styles";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const URL_ = "https://example.test/";
const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;

let ui: UiRoot;
let boxes: Map<Element, Rect>;
let viewport: { width: number; height: number };
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let store: FeedbackStore<Element>;
let areas: AreaHighlightRenderer;
let pins: PinRenderer;
let opened: string[];

const env: PinRendererEnv = {
  rectOf: (node) => boxes.get(node) ?? { left: 0, top: 0, width: 0, height: 0 },
  styleOf: (): ClipStyle => ({ overflowX: "visible", overflowY: "visible", position: "static" }),
  viewport: () => viewport,
};

function flush(): void {
  // Two rounds: a measure may schedule nothing new, but render calls can queue a second frame.
  for (let i = 0; i < 2; i++) {
    const pending = [...frames.values()];
    frames.clear();
    for (const cb of pending) cb(0);
  }
}

function div(id: string, rect: Rect | null): HTMLDivElement {
  const node = document.body.appendChild(document.createElement("div"));
  node.id = id;
  if (rect !== null) boxes.set(node, rect);
  return node;
}

function anchor(id: string, relativeX = 0.5, relativeY = 0.5): Anchor {
  return {
    version: 1,
    tagName: "div",
    selector: `#${id}`,
    stableAttributes: { id },
    ariaLabel: null,
    textExcerpt: null,
    relativeX,
    relativeY,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

/** A square in the middle of the Reference box. */
const AREA: AreaV1 = {
  version: 1,
  box: [0.25, 0.25, 0.5, 0.5],
  shape: [[0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]],
  arrows: [],
};

function feedback(
  id: string,
  createdAt: string,
  extra: Partial<FeedbackDTO> & { anchor?: unknown } = {},
): FeedbackDTO {
  return {
    id,
    projectId: "p",
    pageId: "page",
    canonicalUrl: URL_,
    authorId: "u",
    authorName: "U",
    title: `Title ${id}`,
    body: "Body",
    category: "Other",
    status: "Open",
    anchor: anchor("ref"),
    createdAt,
    resolvedAt: null,
    priority: "None",
    environment: null,
    // Stored Pin number: the day of the month of `createdAt`, so creation order gives 1, 2, 3.
    pinNumber: Number(createdAt.slice(8, 10)),
    contentVersion: 1,
    editedAt: null,
    ...extra,
  } as FeedbackDTO;
}

async function load(list: FeedbackDTO[]): Promise<void> {
  store = createFeedbackStore<Element>({
    api: { listPageFeedback: () => Promise.resolve({ ok: true, data: list }) },
    resolve: (a) => document.getElementById(String(a.stableAttributes.id ?? "")),
    markup: true,
  });
  store.setPageUrl(URL_);
  await vi.waitFor(() => expect(store.loadState.kind).toBe("loaded"));
}

function renderAll(): void {
  areas.render(areaHighlightEntries(store));
  pins.render(store.items());
  flush();
}

function setup(withAreas = true): void {
  areas = createAreaHighlightRenderer({ ui, env });
  pins = createPinRenderer({
    ui,
    panel: { openThread: (id) => void opened.push(id) },
    markup: {
      itemsFor: (id) => store.itemsFor(id),
      ...(withAreas ? { areas } : {}),
      env,
    },
  });
}

function pinButtons(): HTMLButtonElement[] {
  return Array.from(ui.shadow.querySelectorAll<HTMLButtonElement>(`.${PIN_CLASS}`));
}

function pinOf(id: string, item = 0): HTMLButtonElement {
  const pin = ui.shadow.querySelector<HTMLButtonElement>(
    `.${PIN_CLASS}[data-feedback-id="${id}"][data-item="${item}"]`,
  );
  expect(pin, `${id}:${item}`).not.toBeNull();
  return pin!;
}

function centerOf(pin: HTMLElement): { x: number; y: number } {
  const m = /^translate\(([-\d.]+)px, ([-\d.]+)px\) translate\(-50%, -50%\)$/.exec(
    pin.style.transform,
  );
  expect(m, pin.style.transform).not.toBeNull();
  return { x: Number(m![1]), y: Number(m![2]) };
}

beforeEach(() => {
  frames = new Map();
  nextFrame = 0;
  window.requestAnimationFrame = (cb) => {
    frames.set(++nextFrame, cb);
    return nextFrame;
  };
  window.cancelAnimationFrame = (id) => void frames.delete(id);
  ui = createUiRoot(document);
  boxes = new Map();
  viewport = { width: 1000, height: 800 };
  opened = [];
});

afterEach(() => {
  pins?.destroy();
  areas?.destroy();
  store?.destroy();
  ui.remove();
  document.body.replaceChildren();
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
});

describe("Pin labels", () => {
  it("labels Group_Items n.k and other Feedback n (Req 16.8)", () => {
    expect(pinItemLabel(3, 0, 1)).toBe("3");
    expect(pinItemLabel(3, 1, 3)).toBe("3.2");
    expect(pinItemLabels(2, 3)).toEqual(["2.1", "2.2", "2.3"]);
    expect(pinItemLabels(5, 1)).toEqual(["5"]);
  });

  it("labels each item of a Page with its stored Pin number", () => {
    const labels = pagePinLabels([
      { id: "b", pinNumber: 2, itemCount: 2 },
      { id: "a", pinNumber: 1, itemCount: 1 },
    ]);
    expect(labels.get("a")).toEqual(["1"]);
    expect(labels.get("b")).toEqual(["2.1", "2.2"]);
  });

  it("ends the aria-label of a Moved Pin with ', may have moved' (Req 19.5)", () => {
    expect(pinLabel("3.2", "Spacing", "Open", "Low")).toBe("Pin 3.2: Spacing, Open, Priority Low");
    expect(pinLabel(4, "Spacing", "Open", "Low", true)).toBe(
      "Pin 4: Spacing, Open, Priority Low, may have moved",
    );
  });
});

describe("Area Pin position", () => {
  const vp = { width: 1000, height: 800 };

  it("sits at the top-left of the box when that point is in the viewport (Req 7.2)", () => {
    expect(areaPinPosition({ left: 100, top: 50, width: 20, height: 0 }, vp)).toEqual({
      x: 100,
      y: 50,
    });
    expect(areaPinPosition({ left: 0, top: 800, width: 10, height: 10 }, vp)).toEqual({
      x: 0,
      y: 800,
    });
  });

  it("is clamped with an 8 px margin while the box is partly visible (Req 15.8)", () => {
    expect(areaPinPosition({ left: -50, top: -200, width: 100, height: 300 }, vp)).toEqual({
      x: AREA_PIN_MARGIN_PX,
      y: AREA_PIN_MARGIN_PX,
    });
    expect(areaPinPosition({ left: 300, top: -10, width: 10, height: 20 }, vp)).toEqual({
      x: 300,
      y: AREA_PIN_MARGIN_PX,
    });
  });

  it("is hidden when no part of the box is visible", () => {
    expect(areaPinPosition({ left: -50, top: 10, width: 20, height: 20 }, vp)).toBeNull();
    expect(areaPinPosition({ left: 10, top: 900, width: 20, height: 20 }, vp)).toBeNull();
  });

  it("goes to the element for a null placement (Req 8.3)", () => {
    const rect = { left: 10, top: 20, width: 100, height: 40 };
    expect(markupPinPosition(null, rect, { relativeX: 0.5, relativeY: 0.5 }, vp)).toEqual({
      point: { x: 60, y: 40 },
      moved: false,
    });
  });
});

describe("PinRenderer with markup", () => {
  let ref: HTMLDivElement;

  beforeEach(() => {
    ref = div("ref", { left: 100, top: 100, width: 200, height: 100 });
  });

  it("fixtures are valid", () => {
    expect(parseAreaValue(AREA).ok).toBe(true);
    expect(parseGroupValue({ version: 1, items: [{ anchor: anchor("b"), area: null }] }).ok).toBe(
      true,
    );
  });

  it("renders one n.k Pin per located Group_Item, keyed by item index (Req 16.8, 16.10)", async () => {
    div("b", { left: 400, top: 100, width: 100, height: 50 });
    // Item 2 does not resolve; the others keep their labels.
    const group = {
      version: 1,
      items: [
        { anchor: anchor("b"), area: null },
        { anchor: anchor("missing"), area: null },
      ],
    };
    await load([
      feedback("first", "2024-01-01T00:00:00.000Z"),
      feedback("g", "2024-01-02T00:00:00.000Z", { group }),
    ]);
    setup();
    renderAll();

    expect(pinButtons().map((b) => b.textContent)).toEqual(["1", "2.1", "2.2"]);
    expect(pinOf("first").getAttribute("aria-label")).toBe(
      "Pin 1: Title first, Open, Priority None",
    );
    expect(pinOf("g", 0).getAttribute("aria-label")).toBe("Pin 2.1: Title g, Open, Priority None");
    expect(pinOf("g", 1).getAttribute("aria-label")).toBe("Pin 2.2: Title g, Open, Priority None");
    expect(ui.shadow.querySelector(`[data-item="2"]`)).toBeNull();
    expect(centerOf(pinOf("g", 1))).toEqual({ x: 450, y: 125 });
  });

  it("keeps the check glyph on Resolved Group Pins", async () => {
    div("b", { left: 400, top: 100, width: 100, height: 50 });
    const group = { version: 1, items: [{ anchor: anchor("b"), area: null }] };
    await load([feedback("g", "2024-01-01T00:00:00.000Z", { group, status: "Resolved" })]);
    setup();
    renderAll();
    expect(pinOf("g", 1).textContent).toBe(`1.2${PIN_CHECK_GLYPH}`);
  });

  it("places an Area Pin at the placed top-left of box, clamped and hidden by viewport (Req 7.2, 15.8)", async () => {
    await load([feedback("a", "2024-01-01T00:00:00.000Z", { area: AREA })]);
    setup();
    renderAll();
    const pin = pinOf("a");
    // box [0.25, 0.25, 0.5, 0.5] of (100, 100, 200, 100) starts at (150, 125).
    expect(centerOf(pin)).toEqual({ x: 150, y: 125 });
    expect(pin.hidden).toBe(false);

    // Scrolled so the top-left is above the viewport while the box is still visible.
    boxes.set(ref, { left: 100, top: -150, width: 200, height: 400 });
    window.dispatchEvent(new Event("scroll"));
    flush();
    expect(centerOf(pin)).toEqual({ x: 150, y: AREA_PIN_MARGIN_PX });

    boxes.set(ref, { left: 100, top: -1000, width: 200, height: 100 });
    window.dispatchEvent(new Event("scroll"));
    flush();
    expect(pin.hidden).toBe(true);
  });

  it("puts the Pin at the element when the Area lies outside it (Req 8.3)", async () => {
    const content = div("content", { left: 2000, top: 2000, width: 200, height: 100 });
    const area: AreaV1 = {
      ...AREA,
      contentAnchors: [{ anchor: anchor("content"), box: [0, 0, 1, 1] }],
    };
    expect(parseAreaValue(area).ok).toBe(true);
    await load([feedback("a", "2024-01-01T00:00:00.000Z", { area })]);
    setup();
    renderAll();
    expect(store.itemsFor("a")![0]!.contentTargets).toEqual([content]);
    expect(areas.placementOf("a", 0)).toBeNull();
    // The element Anchor point: the center of the Reference box.
    expect(centerOf(pinOf("a"))).toEqual({ x: 200, y: 150 });
  });

  it("shows the '!' badge and 'may have moved' when no Content_Anchor resolves (Req 19.5)", async () => {
    const area: AreaV1 = {
      ...AREA,
      contentAnchors: [{ anchor: anchor("content"), box: [0, 0, 1, 1] }],
    };
    await load([feedback("a", "2024-01-01T00:00:00.000Z", { area })]);
    setup();
    renderAll();
    const pin = pinOf("a");
    const badge = pin.querySelector(`.${PIN_MOVED_CLASS}`);
    expect(badge?.textContent).toBe(PIN_MOVED_GLYPH);
    expect(badge?.getAttribute("aria-hidden")).toBe("true");
    expect(pin.textContent).toBe(`1${PIN_MOVED_GLYPH}`);
    expect(pin.getAttribute("aria-label")).toBe(
      "Pin 1: Title a, Open, Priority None, may have moved",
    );
    expect(centerOf(pin)).toEqual({ x: 150, y: 125 });

    // The Content_Anchor appears where the Reference is: no longer moved.
    div("content", { left: 100, top: 100, width: 200, height: 100 });
    store.reresolve(() => false);
    renderAll();
    expect(pin.querySelector(`.${PIN_MOVED_CLASS}`)).toBeNull();
    expect(pin.getAttribute("aria-label")).toBe("Pin 1: Title a, Open, Priority None");
  });

  it("places Area Pins without an AreaHighlightRenderer", async () => {
    await load([feedback("a", "2024-01-01T00:00:00.000Z", { area: AREA })]);
    setup(false);
    pins.render(store.items());
    flush();
    expect(centerOf(pinOf("a"))).toEqual({ x: 150, y: 125 });
  });

  it("opens the thread from any Pin and marks every item active (Req 7.5, 16.9)", async () => {
    div("b", { left: 400, top: 100, width: 100, height: 50 });
    const group = { version: 1, items: [{ anchor: anchor("b"), area: AREA }] };
    await load([
      feedback("g", "2024-01-01T00:00:00.000Z", { area: AREA, group }),
      feedback("other", "2024-01-02T00:00:00.000Z"),
    ]);
    setup();
    renderAll();
    pinOf("g", 1).click();
    expect(opened).toEqual(["g"]);
    expect(pins.activeId).toBe("g");
    expect(areas.activeId).toBe("g");
    expect(pinOf("g", 0).classList.contains(PIN_ACTIVE_CLASS)).toBe(true);
    expect(pinOf("g", 1).classList.contains(PIN_ACTIVE_CLASS)).toBe(true);
    expect(pinOf("other").classList.contains(PIN_ACTIVE_CLASS)).toBe(false);
    const groups = areas.element.querySelectorAll(`g[data-feedback-id="g"]`);
    expect(groups).toHaveLength(2);
    for (const g of groups) expect(g.classList.contains(AREA_EMPHASIS_CLASS)).toBe(true);

    pins.setActive(null);
    expect(areas.activeId).toBeNull();
  });

  it("emphasizes every Pin and Area of the Feedback on hover and focus (Req 7.4, 16.9)", async () => {
    div("b", { left: 400, top: 100, width: 100, height: 50 });
    const group = { version: 1, items: [{ anchor: anchor("b"), area: AREA }] };
    await load([
      feedback("g", "2024-01-01T00:00:00.000Z", { area: AREA, group }),
      feedback("other", "2024-01-02T00:00:00.000Z"),
    ]);
    setup();
    renderAll();
    const emphasized = () =>
      pinButtons()
        .filter((b) => b.classList.contains(PIN_EMPHASIS_CLASS))
        .map((b) => b.textContent);

    pinOf("g", 1).dispatchEvent(new Event("pointerenter"));
    expect(emphasized()).toEqual(["1.1", "1.2"]);
    expect(areas.hoveredId).toBe("g");
    pinOf("g", 1).dispatchEvent(new Event("pointerleave"));
    expect(emphasized()).toEqual([]);
    expect(areas.hoveredId).toBeNull();

    pinOf("other").focus();
    expect(emphasized()).toEqual(["2"]);
    expect(areas.hoveredId).toBe("other");
    pinOf("other").blur();
    expect(areas.hoveredId).toBeNull();
    expect(BASE_STYLES).toContain(`.${PIN_CLASS}.${PIN_EMPHASIS_CLASS} {`);
  });

  it("leaves mvp Pins without item keys when the markup input is absent", async () => {
    await load([feedback("a", "2024-01-01T00:00:00.000Z", { area: AREA })]);
    const plain = createPinRenderer({ ui, panel: { openThread: () => {} } });
    try {
      plain.render(store.items());
      const button = ui.shadow.querySelector<HTMLButtonElement>(`.${PIN_CLASS}`)!;
      expect(button.hasAttribute("data-item")).toBe(false);
      expect(button.textContent).toBe("1");
    } finally {
      plain.destroy();
    }
  });
});
