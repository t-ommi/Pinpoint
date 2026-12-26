// Feature: pinpoint-mvp, Property 27: Generate then resolve returns the original element
// **Validates: Requirements 15.1, 15.6, 15.7**
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { generateAnchor, type IsExcluded } from "../src/anchor-generator";
import { isUnlocated, resolveAnchor } from "../src/anchor-resolver";
import { createUiRoot, isInsideUiRoot, type UiRoot } from "../src/ui-root";
import { domTreeArb, mountDomTree } from "./arbitraries/dom";

let root: UiRoot | null = null;

afterEach(() => {
  root?.remove();
  root = null;
  document.body.replaceChildren();
});

/** Where a copy goes: the host's light DOM (visible to document queries) or the shadow overlay. */
const copyArb = fc.record({ pick: fc.nat(), intoLightDom: fc.boolean() });

describe("Property 27: Generate then resolve returns the original element", () => {
  it("resolves to the original element, before and after copies are inserted in the UiRoot", () => {
    fc.assert(
      fc.property(
        domTreeArb,
        fc.nat(),
        fc.array(copyArb, { minLength: 1, maxLength: 8 }),
        (tree, pick, copies) => {
          root?.remove();
          const elements = mountDomTree(document, tree);
          const ui = createUiRoot(document);
          root = ui;
          const isExcluded: IsExcluded = (e) => isInsideUiRoot(ui, e);
          const node = elements[pick % elements.length]!;

          const generated = generateAnchor(node, 0, 0, { isExcluded });
          // The property only covers elements for which an Anchor is produced.
          if (!generated.ok) return;
          const anchor = generated.value;

          // Req 15.7: unchanged document.
          const before = resolveAnchor(anchor, document, isExcluded);
          expect(isUnlocated(before)).toBe(false);
          expect(before).toBe(node);

          // Req 15.6: deep copies of any host elements (including the target) inside the UiRoot.
          for (const copy of [{ pick, intoLightDom: true }, ...copies]) {
            const source = elements[copy.pick % elements.length]!;
            const clone = source.cloneNode(true);
            if (copy.intoLightDom) ui.host.appendChild(clone);
            else ui.overlay.appendChild(clone);
          }
          const after = resolveAnchor(anchor, document, isExcluded);
          expect(isUnlocated(after)).toBe(false);
          expect(after).toBe(node);
        },
      ),
      { numRuns: 200 },
    );
  });
});
