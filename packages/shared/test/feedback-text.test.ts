// Feature: pinpoint-mvp, Property 49: Splitting Feedback text keeps every character and fits the title limit
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ELLIPSIS, LIMITS, joinFeedbackText, splitFeedbackText } from "../src/index";

const MAX = LIMITS.feedbackTitle.max;
const length = (s: string) => Array.from(s).length;

describe("splitFeedbackText", () => {
  it("uses the first line as the title and the rest as the body", () => {
    expect(splitFeedbackText("Logo is blurry\nFine on my laptop.\nFuzzy on the iMac.")).toEqual({
      title: "Logo is blurry",
      body: "Fine on my laptop.\nFuzzy on the iMac.",
    });
  });

  it("gives an empty body for one line", () => {
    expect(splitFeedbackText("  Logo is blurry  ")).toEqual({ title: "Logo is blurry", body: "" });
  });

  it("skips leading blank lines and trims around the body", () => {
    expect(splitFeedbackText("\n \n  Header overlaps\n\n  the menu  \n")).toEqual({
      title: "Header overlaps",
      body: "the menu",
    });
  });

  it("handles Windows and old Mac line endings", () => {
    expect(splitFeedbackText("Title\r\nBody")).toEqual({ title: "Title", body: "Body" });
    expect(splitFeedbackText("Title\rBody")).toEqual({ title: "Title", body: "Body" });
  });

  it("gives an empty title for whitespace-only text", () => {
    expect(splitFeedbackText(" \n\t ")).toEqual({ title: "", body: "" });
  });

  it("keeps a first line of exactly the limit as is", () => {
    const line = "a".repeat(MAX);
    expect(splitFeedbackText(line)).toEqual({ title: line, body: "" });
  });

  it("cuts a long first line at a word and moves the full line into the body", () => {
    const line = `${"word ".repeat(30)}end`; // 153 characters
    const { title, body } = splitFeedbackText(`${line}\nTested on Safari.`);
    expect(length(title)).toBeLessThanOrEqual(MAX);
    expect(title.endsWith(` word${ELLIPSIS}`)).toBe(true);
    expect(body).toBe(`${line}\nTested on Safari.`);
  });

  it("keeps the last word when the cut falls just before a space", () => {
    const line = `${"a".repeat(MAX - 1)} rest`;
    expect(splitFeedbackText(line).title).toBe(`${"a".repeat(MAX - 1)}${ELLIPSIS}`);
  });

  it("cuts mid-word when there is no space to cut at", () => {
    const line = "x".repeat(200);
    expect(splitFeedbackText(line)).toEqual({
      title: `${"x".repeat(MAX - 1)}${ELLIPSIS}`,
      body: line,
    });
  });

  it("counts code points, so emoji are not split", () => {
    const line = "😀".repeat(MAX + 5);
    const { title } = splitFeedbackText(line);
    expect(length(title)).toBe(MAX);
    expect(title).toBe(`${"😀".repeat(MAX - 1)}${ELLIPSIS}`);
  });

  it("always gives a title within the limit and loses no text", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (text) => {
        const { title, body } = splitFeedbackText(text);
        expect(length(title)).toBeLessThanOrEqual(MAX);
        expect(title).toBe(title.trim());
        expect(body).toBe(body.trim());
        const normalized = text.replace(/\r\n?/g, "\n");
        const cutTitle = title.endsWith(ELLIPSIS) && !normalized.includes(title);
        // Every non-space character survives in the stored text, in order.
        const stored = (cutTitle ? body : `${title}\n${body}`).replace(/\s+/g, "");
        expect(stored).toBe(normalized.replace(/\s+/g, ""));
      }),
    );
  });
});

describe("joinFeedbackText", () => {
  const roundTrip = (text: string) => {
    const { title, body } = splitFeedbackText(text);
    expect(splitFeedbackText(joinFeedbackText(title, body))).toEqual({ title, body });
  };

  it("gives the title alone when the body is empty", () => {
    expect(joinFeedbackText("Logo is blurry", "")).toBe("Logo is blurry");
  });

  it("puts a blank line between the title and the body", () => {
    expect(joinFeedbackText("Logo is blurry", "Fine on my laptop.\nFuzzy on the iMac.")).toBe(
      "Logo is blurry\n\nFine on my laptop.\nFuzzy on the iMac.",
    );
  });

  it("gives the body alone when the title was cut from its first line", () => {
    const line = `${"word ".repeat(30)}end`;
    const { title, body } = splitFeedbackText(`${line}\nTested on Safari.`);
    expect(joinFeedbackText(title, body)).toBe(`${line}\nTested on Safari.`);
    const single = splitFeedbackText(line);
    expect(joinFeedbackText(single.title, single.body)).toBe(line);
  });

  it("keeps a title that ends in an ellipsis but was not cut", () => {
    expect(joinFeedbackText(`Wait${ELLIPSIS}`, "Then it loads.")).toBe(
      `Wait${ELLIPSIS}\n\nThen it loads.`,
    );
  });

  it("round-trips through splitFeedbackText", () => {
    roundTrip("Logo is blurry");
    roundTrip("Logo is blurry\nFine on my laptop.\n\nFuzzy on the iMac.");
    roundTrip(`${"word ".repeat(30)}end\nTested on Safari.`);
    roundTrip("x".repeat(200));
    roundTrip("??".repeat(MAX + 5));
    roundTrip(" \n\t ");
  });
});
