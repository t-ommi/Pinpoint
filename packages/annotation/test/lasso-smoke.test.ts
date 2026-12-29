// lasso-area-tool task 6.2: smoke tests (Req 1.6, 5.1, 5.2, 5.3, 6.3). The brush controls are gone,
// the Area_Tool is labelled "Lasso", and no Prisma, API, Bridge or Host_Interface file changed.
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMarkupDraft, type MarkupDraft } from "../src/paint/markup-draft";
import { BASE_STYLES } from "../src/styles";
import { createToolController, type ToolController } from "../src/tools/tool-controller";
import { shortcutAction } from "../src/tools/tool-model";
import { createUiRoot, type UiRoot } from "../src/ui-root";

let ui: UiRoot;
let draft: MarkupDraft;
let tools: ToolController;

beforeEach(() => {
  ui = createUiRoot(document);
  draft = createMarkupDraft((el) => el.getBoundingClientRect());
  tools = createToolController({ ui, draft });
  tools.setMode({ kind: "select" });
});

afterEach(() => {
  tools.destroy();
  ui.remove();
  document.body.replaceChildren();
});

function key(k: string): KeyboardEvent {
  return new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
}

describe("lasso smoke: no brush controls (Req 5.1, 5.2, 1.6)", () => {
  it("labels the Area_Tool Lasso and offers no brush group or size preview", () => {
    const labels = [...tools.switcher.element.querySelectorAll("button")].map(
      (b) => b.getAttribute("aria-label") ?? b.textContent ?? "",
    );
    expect(labels).toContain("Lasso");
    expect(labels.join(" ")).not.toMatch(/brush|size/i);

    const lasso = [...tools.switcher.element.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === "Lasso",
    )!;
    lasso.click();
    expect(tools.state.tool).toBe("area");

    const root = tools.switcher.element;
    expect(root.querySelector('[role="radiogroup"], input[type="radio"]')).toBeNull();
    expect(root.querySelector('[class*="brush" i], [class*="preview" i]')).toBeNull();
    expect(root.innerHTML).not.toMatch(/brush/i);
    expect(ui.shadow.innerHTML).not.toMatch(/brush/i);
  });

  it("has no brush CSS and shows a crosshair cursor on the paint surface", () => {
    expect(BASE_STYLES).not.toMatch(/brush/i);
    expect(BASE_STYLES).toMatch(/cursor:\s*crosshair/);
  });

  it("announces the tool as Lasso", () => {
    const live = () => ui.shadow.querySelector("[aria-live]")?.textContent ?? "";
    tools.setTool("area");
    expect(live()).toContain("Lasso");
    expect(live()).not.toMatch(/brush/i);
  });
});

describe("lasso smoke: former brush shortcuts do nothing (Req 5.1, 5.3)", () => {
  it("maps [ and ] to no shortcut action", () => {
    for (const k of ["[", "]"]) {
      expect(
        shortcutAction({
          key: k,
          ctrlKey: false,
          altKey: false,
          metaKey: false,
          shiftKey: false,
          isComposing: false,
        }),
      ).toBeNull();
    }
  });

  it("leaves the tool state and draft unchanged when [ or ] is pressed", () => {
    tools.setTool("area");
    const before = JSON.stringify(tools.state);
    for (const k of ["[", "]"]) {
      const event = key(k);
      expect(tools.onKeydown(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(JSON.stringify(tools.state)).toBe(before);
    expect(draft.strokes()).toHaveLength(0);
    expect(draft.arrows()).toHaveLength(0);
  });
});

describe("lasso smoke: contracts untouched (Req 6.3)", () => {
  // The commit before the lasso work began, and its last commit. The range is fixed so later
  // features that change these contracts on purpose (feedback-improvements) do not fail it.
  const BASE = "42e0c54";
  const END = "a603fb5";
  const PROTECTED = [
    /^prisma\//,
    /^apps\/web\/app\/api\//,
    /^packages\/shared\/src\//,
    /^packages\/annotation\/src\/hosts\.ts$/,
    /bridge/i,
  ];

  function changedFiles(): string[] | null {
    try {
      const out = execFileSync("git", ["diff", "--name-only", BASE, END], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return out.split(/\r?\n/).filter(Boolean);
    } catch {
      return null; // No git history (shallow clone or no repository).
    }
  }

  it("changes no Prisma, API, Bridge or Host_Interface file", () => {
    const files = changedFiles();
    if (files === null) return;
    const touched = files.filter((f) => PROTECTED.some((p) => p.test(f)));
    expect(touched).toEqual([]);
  });
});
