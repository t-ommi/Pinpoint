import { afterEach, describe, expect, it } from "vitest";
import { el } from "../src/dom";
import { OVERLAY_CLASS } from "../src/styles";
import { createUiRoot, isInsideUiRoot, type UiRoot } from "../src/ui-root";

let root: UiRoot | null = null;
afterEach(() => {
  root?.remove();
  root = null;
  document.body.replaceChildren();
});

describe("createUiRoot", () => {
  it("puts one stylesheet and a fixed pointer-events:none overlay in the shadow root", () => {
    root = createUiRoot(document);
    const styles = root.shadow.querySelectorAll("style");
    expect(styles).toHaveLength(1);
    const css = styles[0]?.textContent ?? "";
    expect(css).toMatch(/:host\s*{[^}]*position: fixed;[^}]*pointer-events: none;/);
    expect(css).toMatch(
      new RegExp(`\\.${OVERLAY_CLASS}\\s*{[^}]*position: fixed;[^}]*pointer-events: none;`),
    );
    expect(root.overlay.parentNode).toBe(root.shadow);
    expect(root.overlay.className).toBe(OVERLAY_CLASS);
  });

  it("does not change host page layout or scroll size", () => {
    const block = document.body.appendChild(document.createElement("div"));
    const before = {
      w: document.documentElement.scrollWidth,
      h: document.documentElement.scrollHeight,
      childCount: document.body.childNodes.length,
    };
    root = createUiRoot(document);
    expect(document.documentElement.scrollWidth).toBe(before.w);
    expect(document.documentElement.scrollHeight).toBe(before.h);
    expect(document.body.childNodes.length).toBe(before.childCount);
    expect(block.parentNode).toBe(document.body);
  });

  it("remove is idempotent", () => {
    root = createUiRoot(document);
    root.remove();
    root.remove();
    expect(document.querySelector("pinpoint-root")).toBeNull();
  });
});

describe("isInsideUiRoot", () => {
  it("accepts the host and nodes inside the closed shadow tree", () => {
    root = createUiRoot(document);
    const inner = root.overlay.appendChild(document.createElement("button"));
    expect(isInsideUiRoot(root, root.host)).toBe(true);
    expect(isInsideUiRoot(root, root.overlay)).toBe(true);
    expect(isInsideUiRoot(root, inner)).toBe(true);
  });

  it("rejects host page nodes and null", () => {
    root = createUiRoot(document);
    const outside = document.body.appendChild(document.createElement("p"));
    expect(isInsideUiRoot(root, outside)).toBe(false);
    expect(isInsideUiRoot(root, document.body)).toBe(false);
    expect(isInsideUiRoot(root, null)).toBe(false);
  });

  it("classifies events by their composed path", () => {
    root = createUiRoot(document);
    const ui = root;
    const inner = ui.overlay.appendChild(document.createElement("button"));
    const outside = document.body.appendChild(document.createElement("button"));
    const seen: boolean[] = [];
    document.addEventListener("click", (e) => seen.push(isInsideUiRoot(ui, e)), {
      capture: true,
    });
    inner.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    outside.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    expect(seen).toEqual([true, false]);
  });
});

describe("el()", () => {
  it("renders markup-looking text as literal characters", () => {
    const payload = "<img src=x onerror=alert(1)>";
    const node = el(document, "p", { text: payload, className: "x", attrs: { title: payload } });
    expect(node.childElementCount).toBe(0);
    expect(node.textContent).toBe(payload);
    expect(node.getAttribute("title")).toBe(payload);
    expect(node.querySelector("img")).toBeNull();
  });

  it("appends children and rejects event handler attributes", () => {
    const child = el(document, "span", { text: "a" });
    const parent = el(document, "div", {}, [child]);
    expect(parent.firstChild).toBe(child);
    expect(() => el(document, "div", { attrs: { onclick: "alert(1)" } })).toThrow();
  });
});
