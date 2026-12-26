// @vitest-environment jsdom
// <Text> renders user strings as literal text (Req 19.8, 31.6).
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MULTILINE_CLASS, Text, toText } from "./text";

afterEach(cleanup);

const XSS = "<img src=x onerror=alert(1)>";

describe("Text", () => {
  it("shows HTML markup as its characters and creates no element from it", () => {
    const { container } = render(<Text as="p" value={XSS} />);
    const p = container.querySelector("p")!;
    expect(p.textContent).toBe(XSS);
    expect(p.children).toHaveLength(0);
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders a span by default and the requested element otherwise", () => {
    const { container } = render(
      <>
        <Text value="a" />
        <Text as="h1" value="b" className="title" />
      </>,
    );
    expect(container.querySelector("span")!.textContent).toBe("a");
    const h1 = container.querySelector("h1")!;
    expect(h1.textContent).toBe("b");
    expect(h1.className).toBe("title");
  });

  it("keeps line breaks for multiline bodies", () => {
    const body = "line one\n\n  line two";
    const { container } = render(<Text as="p" multiline value={body} />);
    const p = container.querySelector("p")!;
    expect(p.textContent).toBe(body);
    for (const cls of MULTILINE_CLASS.split(" ")) expect(p.classList.contains(cls)).toBe(true);
  });

  it("renders the fallback for null and undefined", () => {
    const { container } = render(
      <>
        <Text as="p" value={null} />
        <Text as="p" value={undefined} fallback="Unknown" />
      </>,
    );
    const [first, second] = container.querySelectorAll("p");
    expect(first!.textContent).toBe("");
    expect(first!.hasAttribute("class")).toBe(false);
    expect(second!.textContent).toBe("Unknown");
  });
});

describe("toText", () => {
  it("returns strings unchanged and the fallback for anything else", () => {
    expect(toText(XSS)).toBe(XSS);
    expect(toText("")).toBe("");
    expect(toText(null, "x")).toBe("x");
    expect(toText(42)).toBe("");
  });
});
