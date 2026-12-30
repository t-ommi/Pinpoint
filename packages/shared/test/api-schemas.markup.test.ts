// Markup fields on the Feedback request bodies (annotation-tools Req 6.3, 6.4, 20.5).
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  type Anchor,
  type AreaV1,
  CreateFeedbackInput,
  fieldErrors,
  type GroupV1,
  PatchFeedbackInput,
} from "../src/index";

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "main > button:nth-of-type(1)",
  stableAttributes: { id: "cta" },
  ariaLabel: null,
  textExcerpt: "Get started",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 720,
};

const area: AreaV1 = {
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [],
  arrows: [[0.15, 0.45, 0.4, 0.25]],
};

const group: GroupV1 = {
  version: 1,
  items: [
    { anchor, area },
    { anchor, area: null },
  ],
};

const feedback = {
  pageUrl: "https://example.test/a?b=1",
  title: "Button overlaps",
  body: "It covers the footer.",
  category: "Bug",
  priority: "Medium",
  anchor,
};

/** Names reported by `fieldErrors`, sorted so the check does not depend on issue order. */
function errorFields(schema: z.ZodType, input: unknown): string[] {
  const result = schema.safeParse(input);
  if (result.success) throw new Error(`expected validation to fail for ${JSON.stringify(input)}`);
  return fieldErrors(result.error).sort();
}

describe("PatchFeedbackInput mvp bodies", () => {
  it("parses status, anchor and both to the same output as before", () => {
    for (const body of [{ status: "Resolved" }, { anchor }, { status: "Open", anchor }]) {
      expect(PatchFeedbackInput.parse(body)).toStrictEqual(body);
    }
  });
  it("still names status, priority and anchor for an empty body", () => {
    expect(errorFields(PatchFeedbackInput, {})).toEqual(["anchor", "priority", "status"]);
  });
});

describe("PatchFeedbackInput Markup bodies", () => {
  it("accepts area and group with anchor and expectedMarkupVersion", () => {
    for (const body of [
      { anchor, area, expectedMarkupVersion: 1 },
      { anchor, area: null, expectedMarkupVersion: 2 },
      { anchor, group, expectedMarkupVersion: 3 },
      { anchor, area: null, group: null, expectedMarkupVersion: 4 },
      { anchor, area, group, expectedMarkupVersion: 5, status: "In progress" },
    ]) {
      expect(PatchFeedbackInput.parse(body)).toStrictEqual(body);
    }
  });
  it("accepts expectedMarkupVersion on an anchor-only body", () => {
    const body = { anchor, expectedMarkupVersion: 7 };
    expect(PatchFeedbackInput.parse(body)).toStrictEqual(body);
  });

  it("reports area or group sent without anchor, even when null", () => {
    const cases: [Record<string, unknown>, string[]][] = [
      [{ status: "Open", area, expectedMarkupVersion: 1 }, ["area"]],
      [{ status: "Open", area: null, expectedMarkupVersion: 1 }, ["area"]],
      [{ status: "Open", group, expectedMarkupVersion: 1 }, ["group"]],
      [{ status: "Open", group: null, expectedMarkupVersion: 1 }, ["group"]],
      [{ status: "Open", area, group: null, expectedMarkupVersion: 1 }, ["area", "group"]],
    ];
    for (const [body, fields] of cases) {
      expect(errorFields(PatchFeedbackInput, body)).toEqual(fields);
    }
  });

  it("reports expectedMarkupVersion missing when area or group is present", () => {
    for (const body of [
      { anchor, area },
      { anchor, area: null },
      { anchor, group },
      { anchor, group: null },
      { anchor, area: null, group: null },
    ]) {
      expect(errorFields(PatchFeedbackInput, body)).toEqual(["expectedMarkupVersion"]);
    }
  });

  it("reports every missing field together", () => {
    expect(errorFields(PatchFeedbackInput, { status: "Open", area })).toEqual([
      "area",
      "expectedMarkupVersion",
    ]);
    expect(errorFields(PatchFeedbackInput, { area: null, group: null })).toEqual([
      "anchor",
      "area",
      "expectedMarkupVersion",
      "group",
      "priority",
      "status",
    ]);
  });

  it("rejects an expectedMarkupVersion that is not an integer of at least 1", () => {
    for (const expectedMarkupVersion of [0, -1, 1.5, "1", null, Number.NaN]) {
      expect(errorFields(PatchFeedbackInput, { anchor, area, expectedMarkupVersion })).toEqual([
        "expectedMarkupVersion",
      ]);
    }
  });

  it("names an invalid area or group value", () => {
    expect(
      errorFields(PatchFeedbackInput, { anchor, area: { version: 2 }, expectedMarkupVersion: 1 }),
    ).toEqual(["area"]);
    expect(
      errorFields(PatchFeedbackInput, {
        anchor,
        group: { version: 1, items: [] },
        expectedMarkupVersion: 1,
      }),
    ).toEqual(["group"]);
  });

  it("rejects Markup fields combined with a content edit", () => {
    const contentEdit = { title: "T", body: "B", category: "Bug", expectedVersion: 1 };
    expect(
      errorFields(PatchFeedbackInput, { ...contentEdit, area, expectedMarkupVersion: 1 }),
    ).toEqual(["area", "body", "category", "expectedMarkupVersion", "expectedVersion", "title"]);
  });

  it("names unknown keys next to the Markup fields", () => {
    expect(
      errorFields(PatchFeedbackInput, { anchor, area, expectedMarkupVersion: 1, markup: {} }),
    ).toEqual(["markup"]);
  });
});

describe("CreateFeedbackInput Markup fields", () => {
  it("parses a body without area or group to the same output as before", () => {
    expect(CreateFeedbackInput.parse(feedback)).toStrictEqual(feedback);
  });
  it("accepts area and group", () => {
    const body = { ...feedback, area, group };
    expect(CreateFeedbackInput.parse(body)).toStrictEqual(body);
  });
  it("names an invalid area or group value", () => {
    expect(errorFields(CreateFeedbackInput, { ...feedback, area: { version: 2 } })).toEqual([
      "area",
    ]);
    expect(errorFields(CreateFeedbackInput, { ...feedback, group: "x" })).toEqual(["group"]);
  });
});
