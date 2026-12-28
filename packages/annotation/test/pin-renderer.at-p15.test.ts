// Feature: annotation-tools, Property 15: Group Pin labels
// **Validates: Requirements 16.8**
//
// For any Page Feedback set mixing element, Area and Group_Feedback with random timestamps and
// located states:
//
// - Pin numbers equal `assignPinNumbers` of the set;
// - Group_Feedback number n with k items gets labels `n.1` to `n.k`, all distinct;
// - labels do not depend on which items resolved.
//
// The independent model numbers the Page by ascending (parsed createdAt, id by UTF-16 code
// units) from 1, and labels item i of a Feedback with k stored items `n.(i+1)` when k >= 2 and
// `n` otherwise. Timestamps come from a small pool written in two ISO forms, so ties and equal
// instants with different strings occur often. The pure functions are checked against the model
// for any input order. The real PinRenderer with `markup: { itemsFor }` is then rendered twice on
// the same instance with two random resolution assignments: each render must show exactly one
// Pin per resolved item, none for an unresolved item, and every Pin's visible text and
// `aria-label` must carry the model label.
import type { Anchor, AreaV1, FeedbackDTO, Status } from "@pinpoint/shared";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Rect } from "../src/anchor-generator";
import { assignPinNumbers, type FeedbackStoreItem } from "../src/feedback-store";
import {
  createPinRenderer,
  pagePinLabels,
  pinItemLabel,
  pinItemLabels,
  type PinMarkupItem,
  type PinRendererEnv,
} from "../src/pin-renderer";
import type { ClipStyle } from "../src/render/markup-resolver";
import { PIN_CLASS } from "../src/styles";
import { createUiRoot } from "../src/ui-root";

const RUNS = 150;
const BASE = Date.UTC(2024, 0, 1);

type Kind = "element" | "area" | "group";

interface Case {
  readonly id: string;
  readonly createdAt: string;
  readonly kind: Kind;
  readonly status: Status;
  /** One choice per stored item for the first render and the second render. */
  readonly first: readonly boolean[];
  readonly second: readonly boolean[];
}

const createdAtArb = fc.tuple(fc.integer({ min: 0, max: 4 }), fc.boolean()).map(([s, millis]) => {
  const iso = new Date(BASE + s * 1000).toISOString();
  // Same instant, different string: the order must follow the parsed time.
  return millis ? iso : iso.replace(".000Z", "Z");
});

const kindArb = fc.constantFrom<Kind>("element", "area", "group");

function caseArb(id: string): fc.Arbitrary<Case> {
  return fc
    .tuple(
      createdAtArb,
      kindArb,
      fc.integer({ min: 2, max: 6 }),
      fc.constantFrom<Status>("Open", "Resolved"),
    )
    .chain(([createdAt, kind, groupCount, status]) => {
      const count = kind === "group" ? groupCount : 1;
      const flags = fc.array(fc.boolean(), { minLength: count, maxLength: count });
      return fc
        .tuple(flags, flags)
        .map(([first, second]) => ({ id, createdAt, kind, status, first, second }));
    });
}

const pageArb: fc.Arbitrary<Case[]> = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 8 })
  .chain((ids) => fc.tuple(...ids.map(caseArb)))
  .map((cases) => [...cases]);

// ----- Independent model -----

function codeUnitCompare(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a.charCodeAt(i) - b.charCodeAt(i);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function modelNumbers(cases: readonly Case[]): Map<string, number> {
  const sorted = [...cases].sort((a, b) => {
    const d = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return d !== 0 ? d : codeUnitCompare(a.id, b.id);
  });
  return new Map(sorted.map((c, i) => [c.id, i + 1]));
}

function modelLabel(n: number, index: number, count: number): string {
  return count >= 2 ? `${n}.${index + 1}` : `${n}`;
}

const countOf = (c: Case): number => c.first.length;

// ----- Pure functions -----

describe("Property 15: Group Pin labels (pure)", () => {
  it("pagePinLabels numbers with assignPinNumbers and labels n.1..n.k in any input order", () => {
    fc.assert(
      fc.property(
        pageArb.chain((cases) =>
          fc.tuple(
            fc.constant(cases),
            fc.shuffledSubarray(cases, {
              minLength: cases.length,
              maxLength: cases.length,
            }),
          ),
        ),
        ([cases, shuffled]) => {
          const numbers = modelNumbers(cases);
          const input = shuffled.map((c) => ({
            id: c.id,
            createdAt: c.createdAt,
            itemCount: countOf(c),
          }));
          // Pin numbers equal assignPinNumbers of the set, and both equal the model.
          const assigned = assignPinNumbers(input);
          expect(assigned).toEqual(numbers);
          const labels = pagePinLabels(input);
          expect([...labels.keys()].sort()).toEqual(cases.map((c) => c.id).sort());
          for (const c of cases) {
            const n = numbers.get(c.id)!;
            const k = countOf(c);
            const expected = Array.from({ length: k }, (_, i) => modelLabel(n, i, k));
            expect(labels.get(c.id)).toEqual(expected);
            expect(pinItemLabels(n, k)).toEqual(expected);
            expected.forEach((label, i) => expect(pinItemLabel(n, i, k)).toBe(label));
            if (c.kind === "group") {
              expect(new Set(expected).size).toBe(k);
              expect(expected[0]).toBe(`${n}.1`);
              expect(expected[k - 1]).toBe(`${n}.${k}`);
            }
          }
          // Labels of different Feedback never collide on a Page.
          const all = [...labels.values()].flat();
          expect(new Set(all).size).toBe(all.length);
        },
      ),
      { numRuns: RUNS },
    );
  });
});

// ----- Integrated PinRenderer -----

const AREA: AreaV1 = {
  version: 1,
  box: [0.25, 0.25, 0.5, 0.5],
  shape: [[0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]],
  arrows: [],
};

const BOX: Rect = { left: 100, top: 100, width: 200, height: 100 };

const env: PinRendererEnv = {
  rectOf: () => BOX,
  styleOf: (): ClipStyle => ({ overflowX: "visible", overflowY: "visible", position: "static" }),
  viewport: () => ({ width: 1000, height: 800 }),
};

function anchorFor(key: string): Anchor {
  return {
    version: 1,
    tagName: "div",
    selector: `#t${key}`,
    stableAttributes: {},
    ariaLabel: null,
    textExcerpt: null,
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1280,
    viewportHeight: 800,
  };
}

function feedbackOf(c: Case): FeedbackDTO {
  return {
    id: c.id,
    projectId: "p",
    pageId: "page",
    canonicalUrl: "https://example.test/",
    authorId: "u",
    authorName: "U",
    title: `Title ${c.id}`,
    body: "Body",
    category: "Other",
    status: c.status,
    anchor: anchorFor(`${c.id}-0`),
    createdAt: c.createdAt,
    resolvedAt: null,
  } as FeedbackDTO;
}

const originalRaf = window.requestAnimationFrame;
const originalCaf = window.cancelAnimationFrame;
let frames: Map<number, FrameRequestCallback>;

beforeEach(() => {
  frames = new Map();
  let next = 0;
  window.requestAnimationFrame = (cb) => {
    frames.set(++next, cb);
    return next;
  };
  window.cancelAnimationFrame = (id) => void frames.delete(id);
});

afterEach(() => {
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCaf;
  document.body.replaceChildren();
});

function flush(): void {
  for (let i = 0; i < 2; i++) {
    const pending = [...frames.values()];
    frames.clear();
    for (const cb of pending) cb(0);
  }
}

describe("Property 15: Group Pin labels (PinRenderer with markup)", () => {
  it("renders a Pin per resolved item with its stored-position label, none for unresolved", () => {
    fc.assert(
      fc.property(pageArb, (cases) => {
        const ui = createUiRoot(document);
        // One element per stored item; the Area Pins need it connected to be shown.
        const targets = new Map<string, Element>();
        for (const c of cases) {
          for (let i = 0; i < countOf(c); i++) {
            targets.set(`${c.id}:${i}`, document.body.appendChild(document.createElement("div")));
          }
        }
        let resolution: "first" | "second" = "first";
        const itemsOf = (c: Case): PinMarkupItem[] =>
          c[resolution].map((resolved, index) => ({
            index,
            anchor: anchorFor(`${c.id}-${index}`),
            area: c.kind === "element" ? null : AREA,
            target: resolved ? targets.get(`${c.id}:${index}`)! : null,
            contentTargets: [],
          }));
        const byId = new Map(cases.map((c) => [c.id, c]));
        const pins = createPinRenderer({
          ui,
          panel: { openThread: () => undefined },
          markup: {
            itemsFor: (id) => {
              const c = byId.get(id);
              return c === undefined ? null : itemsOf(c);
            },
            env,
          },
        });
        const numbers = assignPinNumbers(cases);
        const storeItems = (): FeedbackStoreItem<Element>[] =>
          cases.map((c) => {
            const items = itemsOf(c);
            const located = items.find((it) => it.target !== null);
            return {
              feedback: feedbackOf(c),
              anchor: items[0]!.anchor,
              pinNumber: numbers.get(c.id)!,
              target: located?.target ?? null,
            };
          });
        try {
          for (const round of ["first", "second"] as const) {
            resolution = round;
            pins.render(storeItems());
            flush();
            const expected = new Map<string, string>();
            const model = modelNumbers(cases);
            for (const c of cases) {
              const k = countOf(c);
              c[round].forEach((resolved, i) => {
                if (resolved) expected.set(`${c.id}:${i}`, modelLabel(model.get(c.id)!, i, k));
              });
            }
            const buttons = Array.from(
              ui.shadow.querySelectorAll<HTMLButtonElement>(`.${PIN_CLASS}`),
            );
            const actual = new Map<string, string>();
            for (const b of buttons) {
              const key = `${b.getAttribute("data-feedback-id")}:${b.getAttribute("data-item")}`;
              expect(actual.has(key), `duplicate Pin ${key}`).toBe(false);
              const label = b.firstElementChild?.textContent ?? "";
              actual.set(key, label);
              expect(b.getAttribute("aria-label")?.startsWith(`Pin ${label}: `)).toBe(true);
            }
            expect(actual).toEqual(expected);
          }
        } finally {
          pins.destroy();
          ui.remove();
          document.body.replaceChildren();
        }
      }),
      { numRuns: RUNS },
    );
  });
});
