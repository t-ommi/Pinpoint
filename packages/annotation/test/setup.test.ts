import { describe, expect, it } from "vitest";

describe("test environment", () => {
  it("runs under jsdom", () => {
    const div = document.createElement("div");
    div.textContent = "<b>x</b>";
    expect(div.childElementCount).toBe(0);
    expect(div.textContent).toBe("<b>x</b>");
  });
});
