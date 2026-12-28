// annotation-tools task 5.5: the ToolSwitcher and MarkupPanel controls (Req 1.1, 1.5, 2.4, 15.5,
// 16.1). Every control is native, named, has the design-token focus ring and exposes its state.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMarkupDraft, FLOW, type MarkupDraft } from "../src/paint/markup-draft";
import { BASE_STYLES } from "../src/styles";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { createUiRoot, type UiRoot } from "../src/ui-root";

const FOCUS_OUTLINE = "outline: var(--pp-focus-ring-width) solid var(--pp-color-focus);";

let ui: UiRoot;
let draft: MarkupDraft;
let tools: ToolController;
let host: HTMLElement;

function visibleButtons(): HTMLButtonElement[] {
  // Hidden ancestors hide their buttons too.
  return [...tools.switcher.element.querySelectorAll("button")].filter(
    (b) => b.closest("[hidden]") === null,
  );
}

function names(): string[] {
  return visibleButtons().map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "");
}

function byName(name: string): HTMLButtonElement {
  const found = visibleButtons().find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
  );
  if (found === undefined) throw new Error(`no visible button "${name}"`);
  return found;
}

beforeEach(() => {
  ui = createUiRoot(document);
  host = document.createElement("div");
  document.body.appendChild(host);
  draft = createMarkupDraft((el) => el.getBoundingClientRect());
  tools = createToolController({ ui, draft });
  tools.setMode({ kind: "select" });
});

afterEach(() => {
  tools.destroy();
  ui.remove();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("tool buttons", () => {
  it("shows one pressed-state button per Selection_Tool and the Group toggle", () => {
    expect(names()).toEqual(["Select element", "Paint area", "Draw arrow", "Group"]);
    for (const b of visibleButtons()) expect(b.type).toBe("button");
    expect(byName("Select element").getAttribute("aria-pressed")).toBe("true");
    expect(byName("Paint area").getAttribute("aria-pressed")).toBe("false");
    expect(byName("Group").getAttribute("aria-pressed")).toBe("false");

    byName("Draw arrow").click();
    expect(tools.state.tool).toBe("arrow");
    expect(byName("Draw arrow").getAttribute("aria-pressed")).toBe("true");
    expect(byName("Select element").getAttribute("aria-pressed")).toBe("false");
    byName("Group").click();
    expect(byName("Group").getAttribute("aria-pressed")).toBe("true");
  });

  it("shows Brush_Size only for the Area_Tool and Undo, Clear, Hide areas and Done for painting", () => {
    const radiogroup = tools.switcher.element.querySelector('[role="radiogroup"]') as HTMLElement;
    expect(radiogroup.getAttribute("aria-label")).toBe("Brush size");
    expect(radiogroup.hidden).toBe(true);
    byName("Paint area").click();
    expect(radiogroup.hidden).toBe(false);
    expect(names()).toEqual([
      "Select element",
      "Paint area",
      "Draw arrow",
      "Group",
      "Undo",
      "Clear",
      "Hide areas",
      "Done",
    ]);
    const radios = [...radiogroup.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => [r.value, r.checked])).toEqual([
      ["8", false],
      ["24", true],
      ["48", false],
    ]);
    radios[2]!.click();
    expect(tools.state.brush).toBe(48);
    byName("Draw arrow").click();
    expect(radiogroup.hidden).toBe(true);
    expect(names()).toContain("Done");
  });

  it("enables Undo and Clear only with something to undo or clear", () => {
    byName("Paint area").click();
    expect(byName("Undo").disabled).toBe(true);
    expect(byName("Clear").disabled).toBe(true);
    draft.addStroke({ host, points: [0, 0, 30, 30], brush: 24, layers: [FLOW] });
    tools.markupChanged();
    expect(byName("Undo").disabled).toBe(false);
    byName("Clear").click();
    expect(draft.isEmpty()).toBe(true);
    expect(byName("Clear").disabled).toBe(true);
    byName("Undo").click();
    expect(draft.strokes()).toHaveLength(1);
  });

  it("toggles Hide areas with aria-pressed", () => {
    byName("Paint area").click();
    byName("Hide areas").click();
    expect(byName("Hide areas").getAttribute("aria-pressed")).toBe("true");
    expect(tools.switcher.liveRegion.textContent).toBe("Areas hidden.");
  });
});

describe("Arrow list", () => {
  it("lists each Arrow with a Delete button and selects one for the Delete key", () => {
    byName("Draw arrow").click();
    for (const ex of [40, 60]) draft.addArrow({ host, sx: 0, sy: 0, ex, ey: 0, layers: [FLOW] });
    tools.markupChanged();
    expect(names()).toContain("Arrow 1");
    expect(names()).toContain("Delete arrow 2");
    byName("Arrow 2").click();
    expect(tools.selectedArrow).toBe(1);
    expect(byName("Arrow 2").getAttribute("aria-pressed")).toBe("true");
    byName("Delete arrow 1").click();
    expect(draft.arrows().map((a) => a.ex)).toEqual([60]);
    expect(names()).not.toContain("Arrow 2");
    expect(tools.switcher.liveRegion.textContent).toBe("Arrow 1 deleted. 0 strokes, 1 arrow.");
  });

  it("keeps focus in the list after deleting the focused Arrow", () => {
    byName("Draw arrow").click();
    for (const ex of [40, 60]) draft.addArrow({ host, sx: 0, sy: 0, ex, ey: 0, layers: [FLOW] });
    tools.markupChanged();
    const del = byName("Delete arrow 2");
    del.focus();
    del.click();
    expect(ui.shadow.activeElement?.getAttribute("aria-label")).toBe("Delete arrow 1");
  });
});

describe("accessibility", () => {
  it("gives every focusable control a design-token focus ring and a name (Req 1.5)", () => {
    tools.setTool("area");
    draft.addArrow({ host, sx: 0, sy: 0, ex: 40, ey: 0, layers: [FLOW] });
    tools.markupChanged();
    const rules = [...BASE_STYLES.matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter((m) => m[1]!.includes(":focus-visible"))
      .map((m) => ({
        selectors: m[1]!.split(",").map((s) =>
          s
            .trim()
            .replace(/\s:focus-visible$/, " *")
            .replace(/:focus-visible/g, ""),
        ),
        body: m[2]!,
      }));
    const controls = [
      ...tools.switcher.element.querySelectorAll<HTMLElement>("button, input"),
    ].filter((c) => c.closest("[hidden]") === null);
    expect(controls.length).toBeGreaterThan(8);
    for (const control of controls) {
      const covering = rules.filter((r) => r.selectors.some((s) => control.matches(s)));
      expect(covering.length, control.outerHTML).toBeGreaterThan(0);
      for (const rule of covering) expect(rule.body).toContain(FOCUS_OUTLINE);
      const name =
        control.getAttribute("aria-label") ??
        (control.id
          ? ui.shadow.querySelector(`label[for="${control.id}"]`)?.textContent
          : control.textContent);
      expect((name ?? "").trim(), control.outerHTML).not.toBe("");
    }
  });

  it("hides the switcher while Review_Mode is off", () => {
    tools.setMode({ kind: "off" });
    expect(tools.switcher.element.hidden).toBe(true);
    expect(tools.switcher.element.getAttribute("role")).toBe("group");
  });

  it("announces the same text twice by changing the live region", () => {
    tools.setTool("area");
    const first = tools.switcher.liveRegion.textContent;
    tools.setTool("area");
    expect(tools.switcher.liveRegion.textContent).not.toBe(first);
    expect(tools.switcher.liveRegion.textContent?.trim()).toBe(first);
  });
});
