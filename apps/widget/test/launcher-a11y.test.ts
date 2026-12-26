// The launcher button is keyboard accessible (Req 29.4, 29.5): it matches a :focus-visible rule
// with the 2 px focus ring tokens and has a descriptive name in every state.
import { tokens } from "@pinpoint/shared";
import { afterEach, describe, expect, it } from "vitest";
import { LAUNCHER_LABELS, LAUNCHER_STYLES, createLauncher, type Launcher } from "../src/launcher";

let launcher: Launcher | null = null;
afterEach(() => {
  launcher?.destroy();
  launcher = null;
});

describe("launcher accessibility", () => {
  it("draws the focus ring with the 2 px focus tokens", () => {
    launcher = createLauncher({ doc: document, onSignIn: () => {}, onToggleReview: () => {} });
    expect(tokens.focusRing.width).toBe("2px");
    const rules = [...LAUNCHER_STYLES.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) =>
      m[1]!.includes(":focus-visible"),
    );
    const covering = rules.filter((m) =>
      m[1]!
        .split(",")
        .some((s) => launcher!.button.matches(s.trim().replace(":focus-visible", ""))),
    );
    expect(covering.length).toBeGreaterThan(0);
    for (const rule of covering) {
      expect(rule[2]).toContain("outline: var(--pp-focus-ring-width) solid var(--pp-color-focus);");
      expect(rule[2]).toContain("outline-offset: var(--pp-focus-ring-offset);");
    }
  });

  it("names the button after its action in every state", () => {
    launcher = createLauncher({ doc: document, onSignIn: () => {}, onToggleReview: () => {} });
    const name = () => (launcher!.button.textContent ?? "").trim();
    expect(name()).toBe(LAUNCHER_LABELS["signed-out"]);
    launcher.setSignedIn(true);
    expect(name()).toBe(LAUNCHER_LABELS.ready);
    launcher.setReviewMode(true);
    expect(name()).toBe(LAUNCHER_LABELS.reviewing);
  });
});
